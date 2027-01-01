import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type FactoryDiffInput, FactoryError } from "@t3tools/contracts/factory";
import { isMaestro, MaestroPlanId } from "@t3tools/contracts/maestro";
import {
  isMaestroPairOver,
  MaestroPairId,
  type PairReviewer,
  type PairWriter,
} from "@t3tools/contracts/maestroPair";
import type { ProjectRulesError } from "@t3tools/contracts/projectRules";
import {
  isRuleTrialOver,
  RULE_TRIAL_RULE_MAX_LENGTH,
  type RuleTrialActInput,
  type RuleTrialDecideInput,
  RuleTrialId,
  type RuleTrialOptionsInput,
  type RuleTrialOptionsResult,
  type RuleTrialRule,
  type RuleTrialTask,
} from "@t3tools/contracts/ruleTrial";
import { SecondBrainOperationError, type SecondBrainError } from "@t3tools/contracts/secondBrain";
import type { Teammate } from "@t3tools/contracts/teammate";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as GatekeeperStore from "../gatekeeper/GatekeeperStore.ts";
import * as WorkGit from "../gatekeeper/WorkGit.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectRules from "../projectRules/ProjectRules.ts";
import * as SecondBrain from "../secondBrain/SecondBrain.ts";
import { forkParked, withoutParentSpan } from "../serverActivation.ts";
import { replaceEntry } from "./factoryFile.ts";
import { cut, oneLine, trialTeam } from "./maestro.logic.ts";
import * as MaestroStore from "./MaestroStore.ts";
import * as PairService from "./PairService.ts";
import * as PairStore from "./PairStore.ts";
import type { StoredPair } from "./PairStore.ts";
import {
  isAgentFile,
  resultOf,
  ruleItems,
  saysRule,
  suggestedRule,
  withoutRule,
} from "./ruleTrial.logic.ts";
import * as RuleTrialStore from "./RuleTrialStore.ts";
import type { RuleTrialData, StoredRuleTrial } from "./RuleTrialStore.ts";
import * as TeammateStore from "./TeammateStore.ts";

const PROBLEM_MAX_CHARS = 400;
const TITLE_MAX_CHARS = 80;
const TASKS_OFFERED = 12;
const AGENT_FILES_READ = 50;
const SUGGESTED_MAX = 10;

type Blocked = NonNullable<RuleTrialOptionsResult["blocked"]>;

const refuse = (reason: FactoryError["reason"], message: string) =>
  new FactoryError({ reason, message });

const BLOCKED_TEXT: Record<Blocked["reason"], string> = {
  "no-git": "This needs a Git project with at least one commit, without submodules or Git LFS.",
  notes: "The project's rules cannot be read, so nothing was started.",
  "too-long":
    "With this rule the notes are too long to be given to an agent whole. Make them shorter first.",
  repeated: "The version without the rule would read it anyway, so there is nothing to compare.",
  "rule-gone": "This rule is no longer in the note.",
  busy: "Another rule is on trial. Wait for it or stop it.",
};
const blockedError = ({ reason, detail }: Blocked) =>
  refuse(
    reason === "busy" ? "not-allowed" : reason === "rule-gone" ? "stale" : "invalid",
    detail === null ? BLOCKED_TEXT[reason] : `${BLOCKED_TEXT[reason]} (${detail})`,
  );

/**
 * Tries one rule of a project blind: the same tasks with and without it, which two reviewers
 * compare without being told that a rule is on trial. Only a person starts one and decides, and
 * nothing of the code it makes is ever delivered.
 */
export class RuleTrialService extends Context.Service<
  RuleTrialService,
  {
    /** The first four are for people only: no agent tool reaches them. */
    readonly options: (
      input: RuleTrialOptionsInput,
    ) => Effect.Effect<RuleTrialOptionsResult, FactoryError>;
    readonly act: (input: RuleTrialActInput) => Effect.Effect<void, FactoryError>;
    readonly decide: (input: RuleTrialDecideInput) => Effect.Effect<void, FactoryError>;
    /** Fails for a suggestion that is on trial, which has to be decided there. */
    readonly assertNotOnTrial: (suggestionId: string) => Effect.Effect<void, SecondBrainError>;
    /** For a teammate's own agent. It starts nothing. */
    readonly suggest: (
      callerThreadId: ThreadId,
      input: {
        readonly rule: string;
        readonly reason: string;
        readonly suggestionId?: string | undefined;
        /** The Maestro belongs to no project, so only it names one. */
        readonly projectId?: ProjectId | undefined;
      },
    ) => Effect.Effect<void, FactoryError>;
    readonly readDiff: (
      input: Extract<FactoryDiffInput, { kind: "trial" }>,
    ) => Effect.Effect<{ readonly diff: string; readonly truncated: boolean }, FactoryError>;
  }
>()("t3/teammates/RuleTrialService") {}

const withoutOutput = (writer: PairWriter): PairWriter => ({
  ...writer,
  result: null,
  checks: writer.checks.map((check) => ({ ...check, output: "" })),
});

const taskOutcome = ({ phase, chosen }: StoredPair): NonNullable<RuleTrialTask["outcome"]> =>
  phase !== "chosen" ? "failed" : chosen === 1 ? "with" : chosen === 2 ? "without" : "tie";

const make = Effect.gen(function* () {
  const store = yield* RuleTrialStore.RuleTrialStore;
  const pairStore = yield* PairStore.PairStore;
  const pairs = yield* PairService.PairService;
  const gatekeeper = yield* GatekeeperStore.GatekeeperStore;
  const maestro = yield* MaestroStore.MaestroStore;
  const teammates = yield* TeammateStore.TeammateStore;
  const projects = yield* ProjectService.ProjectService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const rules = yield* ProjectRules.ProjectRules;
  const brain = yield* SecondBrain.SecondBrain;
  const work = yield* WorkGit.WorkGit;
  const random = yield* SecureRandom.SecureRandom;
  // Ends with this service, before what it reads, so a shutdown leaves the trial open.
  const drives = yield* FiberMap.make<RuleTrialId>();

  const now = Effect.map(DateTime.now, DateTime.formatIso);
  const broke = (cause: { readonly message: string }) =>
    new FactoryError({ reason: "work", message: cause.message, cause });

  const projectOf = Effect.fn("RuleTrialService.projectOf")(function* (projectId: ProjectId) {
    const project = yield* projects
      .getById(projectId)
      .pipe(
        Effect.mapError(
          (cause) =>
            new FactoryError({ reason: "work", message: "Could not read the project.", cause }),
        ),
      );
    if (Option.isNone(project)) return yield* refuse("not-found", "The project no longer exists.");
    return project.value;
  });

  const find = (id: RuleTrialId) =>
    Effect.flatMap(store.read, ({ ruleTrials }) => {
      const trial = ruleTrials.find((entry) => entry.id === id);
      return trial === undefined
        ? Effect.fail(refuse("not-found", "This trial is no longer here."))
        : Effect.succeed(trial);
    });

  /** Null when the trial moved on in the meantime, such as by a stop. */
  const update = (
    id: RuleTrialId,
    statuses: ReadonlyArray<StoredRuleTrial["status"]>,
    change: (trial: StoredRuleTrial, at: string) => Partial<StoredRuleTrial>,
  ) =>
    Effect.flatMap(now, (at) =>
      store.modify((data) => {
        const current = data.ruleTrials.find((trial) => trial.id === id);
        if (current === undefined || !statuses.includes(current.status)) {
          return Effect.succeed([null, data] as const);
        }
        const next = { ...current, ...change(current, at), updatedAt: at };
        return Effect.succeed([next, replaceEntry(data, "ruleTrials", current, next)] as const);
      }),
    );

  const participantOf = Effect.fn("RuleTrialService.participantOf")(function* (teammate: Teammate) {
    const shell = yield* threads.getThreadShell(teammate.mainThreadId).pipe(Effect.mapError(broke));
    return {
      teammateId: teammate.id,
      job: teammate.job,
      modelSelection: teammate.modelSelection,
      runtimeMode: shell?.runtimeMode ?? ("approval-required" as const),
    };
  });

  /** The note with and without the rule, or why that cannot be made. */
  const versionsOf = Effect.fn("RuleTrialService.versionsOf")(function* (
    projectId: ProjectId,
    rule: RuleTrialRule,
  ) {
    const note = yield* rules.principles(projectId);
    const blocked = (reason: Blocked["reason"], detail: string | null = null) => ({
      ok: false as const,
      blocked: { reason, detail },
    });
    let made: {
      readonly with: string | null;
      readonly without: string | null;
      readonly text: string;
      readonly several: boolean;
    };
    switch (rule.origin) {
      case "new": {
        const text = oneLine(rule.text);
        made = {
          with: ProjectRules.withRule(note.contents, note.title, `- ${text}`),
          without: note.contents,
          text,
          several: false,
        };
        break;
      }
      case "active": {
        const without = note.contents === null ? null : withoutRule(note.contents, rule.text);
        if (without === null) return blocked("rule-gone");
        made = { with: note.contents, without, text: rule.text, several: false };
        break;
      }
      case "suggestion": {
        const detail = yield* brain.suggestion(rule.suggestionId).pipe(Effect.option);
        if (Option.isNone(detail)) return blocked("rule-gone");
        const { suggestion, proposed, changedSince, withheld } = detail.value;
        if (withheld === true) return blocked("notes");
        const state = yield* rules.stateOf(projectId);
        const isPrinciples = state?.notes.some(
          ({ kind, suggestionId }) => kind === "principles" && suggestionId === suggestion.id,
        );
        if (isPrinciples !== true || suggestion.archives === true || changedSince) {
          return blocked("rule-gone");
        }
        made = {
          with: proposed,
          without: note.contents,
          ...suggestedRule(note.contents, proposed),
        };
        break;
      }
    }
    const [withRule, without] = yield* Effect.all([
      rules.instructionsWith(projectId, made.with),
      rules.instructionsWith(projectId, made.without),
    ]);
    if (withRule === null || without === null) return blocked("too-long");
    // For a change to many rules, or one that takes a rule out, the other version has to say it.
    const isAdded = !made.several && saysRule(withRule, made.text);
    if (isAdded && saysRule(without, made.text)) return blocked("repeated", note.path);
    return {
      ok: true as const,
      ...made,
      isAdded,
      revision: note.revision,
      rules: { with: withRule, without },
    };
  });

  /** Where both versions would read the rule, whatever the notes say. */
  const repeatedIn = Effect.fn("RuleTrialService.repeatedIn")(function* (
    cwd: string,
    rule: string,
    people: ReadonlyArray<{ readonly name: string; readonly job: string }>,
    tasks: ReadonlyArray<{ readonly base: string; readonly title: string; readonly text: string }>,
  ) {
    const person = people.find(({ job }) => saysRule(job, rule));
    if (person !== undefined) return person.name;
    if ((yield* maestro.read).preferences.ownRules.some((own) => saysRule(own, rule))) {
      return "Maestro";
    }
    const task = tasks.find(({ text }) => saysRule(text, rule));
    if (task !== undefined) return task.title;
    for (const base of new Set(tasks.map((one) => one.base))) {
      const files = (yield* work.files(cwd, base)).filter(isAgentFile).slice(0, AGENT_FILES_READ);
      for (const file of files) {
        if (saysRule((yield* work.readFile(cwd, base, file)) ?? "", rule)) return file;
      }
    }
    return null;
  });

  /** Work that entered and can be done again from nothing but the commit it started from. */
  const redoable = Effect.fn("RuleTrialService.redoable")(function* (
    cwd: string,
    projectId: ProjectId,
  ) {
    const { deliveries, changes } = yield* gatekeeper.read;
    const known = new Map<string, StoredPair>(
      (yield* pairStore.read).pairs.map((pair) => [pair.id, pair]),
    );
    const found: Array<{
      readonly id: string;
      readonly title: string;
      readonly deliveredAt: string;
      readonly base: string;
      readonly text: string;
    }> = [];
    for (const delivery of deliveries.toReversed()) {
      if (delivery.projectId !== projectId) continue;
      for (const { id, title } of delivery.changes) {
        const pair = known.get(id);
        const change = changes.find((entry) => entry.id === id);
        if (pair?.baseCommit == null || pair.kind === "trial" || change === undefined) continue;
        // What was built on other work cannot be done from the base alone.
        if ((change.needs?.length ?? 0) > 0) continue;
        const base = yield* work.resolve(cwd, pair.baseCommit).pipe(Effect.option);
        if (Option.isNone(base)) continue;
        found.push({
          id,
          title,
          deliveredAt: delivery.deliveredAt,
          base: base.value,
          text: pair.instruction,
        });
        if (found.length === TASKS_OFFERED) return found;
      }
    }
    return found;
  });

  const isBusy = ({ ruleTrials }: RuleTrialData) =>
    ruleTrials.some(({ status }) => status === "running");

  const fromRules = (cause: ProjectRulesError) =>
    new FactoryError({
      reason: cause.reason === "not-found" ? "not-found" : "work",
      message: cause.message,
      cause,
    });

  const options: RuleTrialService["Service"]["options"] = Effect.fn("RuleTrialService.options")(
    function* ({ projectId, rule }) {
      const { workspaceRoot: cwd } = yield* projectOf(projectId);
      const team = trialTeam(yield* teammates.list, projectId);
      const ready = yield* work.readiness(cwd);
      const note = yield* rules.principles(projectId).pipe(Effect.option);
      const tasks = ready.ok ? yield* redoable(cwd, projectId) : [];
      const versions =
        rule === null || Option.isNone(note)
          ? null
          : yield* versionsOf(projectId, rule).pipe(
              Effect.catchTags({
                ProjectRulesError: () =>
                  Effect.succeed({
                    ok: false as const,
                    blocked: { reason: "notes" as const, detail: null },
                  }),
              }),
            );
      const people = [...(team.writer === null ? [] : [team.writer]), ...team.reviewers];
      const repeated =
        ready.ok && versions?.ok === true && versions.isAdded
          ? yield* repeatedIn(cwd, versions.text, people, [
              { base: ready.head, title: "", text: "" },
            ]).pipe(Effect.mapError(broke))
          : null;
      const blocked: Blocked | null = !ready.ok
        ? { reason: "no-git", detail: null }
        : isBusy(yield* store.read)
          ? { reason: "busy", detail: null }
          : Option.isNone(note)
            ? { reason: "notes", detail: null }
            : versions?.ok === false
              ? versions.blocked
              : repeated === null
                ? null
                : { reason: "repeated", detail: repeated };
      const participants = yield* Effect.forEach(
        [...(team.writer === null ? [] : [team.writer]), ...team.reviewers],
        participantOf,
      );
      return {
        rules: Option.match(note, {
          onNone: () => [],
          onSome: ({ contents }) => ruleItems(contents ?? "").map(({ text }) => text),
        }),
        rule: versions?.ok === true ? { text: versions.text, several: versions.several } : null,
        tasks: tasks.map(({ id, title, deliveredAt }) => ({ id, title, deliveredAt })),
        writer:
          team.writer === null
            ? null
            : {
                person: PairService.personOf(team.writer),
                modelSelection: team.writer.modelSelection,
              },
        reviewers: team.reviewers.map((teammate) => ({
          person: PairService.personOf(teammate),
          modelSelection: teammate.modelSelection,
        })),
        missingRoles: team.missingRoles,
        blocked,
        warnings:
          rule !== null &&
          rule.origin !== "new" &&
          participants.some(({ runtimeMode }) => runtimeMode === "full-access")
            ? ["full-access"]
            : [],
      };
    },
  );

  const start = Effect.fn("RuleTrialService.start")(function* (
    input: Extract<RuleTrialActInput, { action: "start" }>,
  ) {
    const { id, projectId } = input;
    const existing = (yield* store.read).ruleTrials.find((trial) => trial.id === id);
    if (existing !== undefined && existing.status !== "suggested") return;
    if (existing !== undefined && existing.projectId !== projectId) {
      return yield* refuse("invalid", "This trial was suggested for another project.");
    }
    if (isBusy(yield* store.read)) {
      return yield* blockedError({ reason: "busy", detail: null });
    }
    const project = yield* projectOf(projectId);
    const cwd = project.workspaceRoot;
    const ready = yield* work.readiness(cwd);
    if (!ready.ok) return yield* blockedError({ reason: "no-git", detail: null });
    const team = trialTeam(yield* teammates.list, projectId);
    const { writer } = team;
    if (writer === null || team.reviewers.length < 2) {
      return yield* refuse("invalid", "This needs a programmer and two reviewers in the team.");
    }
    const versions = yield* versionsOf(projectId, input.rule).pipe(
      Effect.catchTags({ ProjectRulesError: (cause) => Effect.fail(fromRules(cause)) }),
    );
    if (!versions.ok) return yield* blockedError(versions.blocked);

    const config = (yield* gatekeeper.read).configs.find((one) => one.projectId === projectId);
    const branch = config?.branch ?? (yield* work.defaultBranch(cwd));
    const offered = yield* redoable(cwd, projectId);
    const tasks = yield* Effect.forEach(
      input.tasks,
      Effect.fnUntraced(function* (task, index) {
        const taskId = `${index + 1}`;
        if (task.source === "written") {
          return {
            id: taskId,
            source: task.source,
            title: cut(oneLine(task.text), TITLE_MAX_CHARS),
            text: task.text,
            base:
              branch === null
                ? ready.head
                : yield* work.resolve(cwd, `refs/heads/${branch}`).pipe(Effect.mapError(broke)),
          };
        }
        const found = offered.find((one) => one.id === task.id);
        if (found === undefined) {
          return yield* refuse("stale", "One of these tasks can no longer be done again.");
        }
        return { ...found, id: taskId, source: task.source };
      }),
    );
    if (versions.isAdded) {
      const where = yield* repeatedIn(cwd, versions.text, [writer, ...team.reviewers], tasks).pipe(
        Effect.mapError(broke),
      );
      if (where !== null) return yield* blockedError({ reason: "repeated", detail: where });
    }
    const people = yield* Effect.forEach([writer, ...team.reviewers], participantOf);
    const at = yield* now;
    yield* store.modify(
      Effect.fnUntraced(function* (data: RuleTrialData) {
        const current = data.ruleTrials.find((trial) => trial.id === id);
        if (current !== undefined && current.status !== "suggested") return [false, data] as const;
        if (isBusy(data)) return yield* blockedError({ reason: "busy", detail: null });
        const made: StoredRuleTrial = {
          id,
          projectId,
          projectTitle: project.title,
          rule: cut(versions.text, RULE_TRIAL_RULE_MAX_LENGTH),
          origin: input.rule.origin,
          several: versions.several,
          suggestionId: input.rule.origin === "suggestion" ? input.rule.suggestionId : null,
          proposedBy: current?.proposedBy ?? null,
          status: "running",
          writer: PairService.personOf(writer),
          reviewers: team.reviewers.map(PairService.personOf),
          tasks: tasks.map(({ id: taskId, title, source }) => ({
            id: taskId,
            title,
            source,
            pairId: MaestroPairId.make(`trial:${id}:${taskId}`),
            outcome: null,
            writers: [],
            reviewers: [],
            error: null,
          })),
          result: null,
          reason: current?.reason ?? null,
          problem: null,
          noteChanged: false,
          createdAt: current?.createdAt ?? at,
          updatedAt: at,
          endedAt: null,
          decidedAt: null,
          setup: {
            with: versions.with,
            without: versions.without,
            revision: versions.revision,
            rules: versions.rules,
            people,
            tasks: tasks.map(({ id: taskId, base, text }) => ({ id: taskId, base, text })),
          },
          choice: null,
        };
        return [
          true,
          {
            ...data,
            ruleTrials: [...data.ruleTrials.filter((trial) => trial !== current), made],
          },
        ] as const;
      }),
    );
    yield* drive(id);
  });

  /** One task after the other, so a trial never fills the computer. */
  const driveOnce = Effect.fn("RuleTrialService.drive")(function* (id: RuleTrialId) {
    while (true) {
      const trial = yield* find(id);
      if (trial.status !== "running" || trial.setup === null) return;
      const { setup } = trial;
      const task = trial.tasks.find(({ outcome }) => outcome === null);
      const failedTask = trial.tasks.find(({ outcome }) => outcome === "failed");
      if (task === undefined || failedTask !== undefined) {
        yield* update(id, ["running"], ({ tasks }, at) => ({
          status: failedTask === undefined ? "ready" : "failed",
          result: resultOf(tasks),
          problem: failedTask?.error ?? null,
          endedAt: at,
        }));
        return;
      }
      const own = setup.tasks.find((entry) => entry.id === task.id)!;
      // The same id twice is the same work, so a restart sends nothing again.
      yield* pairs.start({
        id: task.pairId,
        kind: "trial",
        planId: MaestroPlanId.make(`trial:${id}`),
        jobId: task.id,
        title: task.title,
        projectId: trial.projectId,
        projectTitle: trial.projectTitle,
        text: own.text,
        instruction: own.text,
        writers: [trial.writer!, trial.writer!],
        reviewers: trial.reviewers,
        trial: {
          trialId: id,
          base: own.base,
          rules: setup.rules,
          people: setup.people,
        },
      });
      const over = yield* pairStore.changes.pipe(
        Stream.map(({ data }) => data.pairs.find((pair) => pair.id === task.pairId)),
        Stream.filter((pair) => pair === undefined || isMaestroPairOver(pair)),
        Stream.runHead,
        Effect.map(Option.getOrUndefined),
      );
      const ended: {
        readonly writers: ReadonlyArray<PairWriter>;
        readonly reviewers: ReadonlyArray<PairReviewer>;
      } = over ?? { writers: [], reviewers: [] };
      yield* update(id, ["running"], ({ tasks }) => ({
        tasks: tasks.map((entry) =>
          entry.id === task.id
            ? {
                ...entry,
                outcome: over === undefined ? ("failed" as const) : taskOutcome(over),
                writers: ended.writers.map(withoutOutput),
                reviewers: ended.reviewers,
                error: over?.error ?? null,
              }
            : entry,
        ),
      }));
    }
  });

  const drive = (id: RuleTrialId) =>
    driveOnce(id).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : update(id, ["running"], (_trial, at) => ({
              status: "failed",
              endedAt: at,
              problem: cut(
                Option.match(Cause.findErrorOption(cause), {
                  onNone: () => "This trial could not go on.",
                  onSome: ({ message }) => message,
                }),
                PROBLEM_MAX_CHARS,
              ),
            })),
      ),
      Effect.ignoreCause({ log: true }),
      withoutParentSpan,
      (effect) => FiberMap.run(drives, id, effect, { onlyIfMissing: true }),
      Effect.asVoid,
    );

  /** Takes away what trials left behind: all of one that is over, the work of one that was stopped. */
  const tidy = Effect.fn("RuleTrialService.tidy")(function* () {
    const { ruleTrials } = yield* store.read;
    // An unreadable file would make every trial look gone.
    if (!(yield* store.isReadable)) return;
    yield* Effect.forEach(
      (yield* pairStore.read).pairs.filter(({ kind }) => kind === "trial"),
      (pair) => {
        const trial = ruleTrials.find(({ id }) => id === pair.trial?.trialId);
        if (trial === undefined || isRuleTrialOver(trial)) {
          // A file that something still has open keeps the folder. The next start tries again.
          return pairs.removeTrial(pair.id).pipe(Effect.ignore({ log: true }));
        }
        return trial.status === "running"
          ? Effect.void
          : pairs.stop(pair.id).pipe(Effect.ignore({ log: true }));
      },
      { discard: true },
    );
  });

  const stop = Effect.fn("RuleTrialService.stop")(function* (id: RuleTrialId) {
    yield* find(id);
    yield* update(id, ["running"], (_trial, at) => ({
      status: "stopped",
      endedAt: at,
      decidedAt: at,
    }));
    // First nothing new can begin, then what runs is ended.
    yield* FiberMap.remove(drives, id);
    yield* tidy();
  });

  /** Writes the choice. Safe to repeat: what is already in the note is not written again. */
  const settle = Effect.fn("RuleTrialService.settle")(function* (trial: StoredRuleTrial) {
    const { id, setup, choice, origin, suggestionId, projectId } = trial;
    const applied = yield* Effect.gen(function* () {
      if (setup === null || choice === null || choice === "close") return true;
      const target = choice === "keep" ? setup.with : setup.without;
      const changes =
        origin === "suggestion" || (origin === "new" ? choice === "keep" : choice === "discard");
      if (!changes) return true;
      const waiting =
        suggestionId === null
          ? Option.none()
          : yield* brain.suggestion(suggestionId).pipe(
              Effect.asSome,
              Effect.catchTags({
                SecondBrainSuggestionNotFoundError: () => Effect.succeedNone,
              }),
            );
      if (origin === "suggestion" && choice === "discard") {
        if (Option.isSome(waiting)) yield* brain.reject(suggestionId!);
        return true;
      }
      const note = yield* rules.principles(projectId);
      if (origin === "suggestion" && Option.isSome(waiting)) {
        const { current, changedSince, proposed } = waiting.value;
        if (
          changedSince ||
          proposed !== setup.with ||
          (current?.revision ?? null) !== setup.revision
        ) {
          return false;
        }
        yield* brain.approve({ id: suggestionId!, revision: setup.revision });
        return true;
      }
      if (note.contents === target) return true;
      if (origin === "suggestion" || note.revision !== setup.revision) return false;
      yield* rules.writePrinciples({
        projectId,
        contents: target ?? "",
        revision: setup.revision,
      });
      return true;
    }).pipe(
      Effect.catchTags({
        SecondBrainNoteChangedError: () => Effect.succeed(false),
        SecondBrainNoteExistsError: () => Effect.succeed(false),
      }),
      Effect.tapError(() =>
        // Nothing was written, so the user can choose again.
        update(id, ["deciding"], ({ result }) => ({
          status: result === null ? "failed" : "ready",
          choice: null,
        })),
      ),
      Effect.mapError((cause) => (cause._tag === "FactoryError" ? cause : broke(cause))),
    );
    if (!applied) {
      yield* update(id, ["deciding"], () => ({ status: "ready", choice: null, noteChanged: true }));
      return yield* refuse("stale", "The note changed since the trial began. Nothing was written.");
    }
    yield* update(id, ["deciding"], (_trial, at) => ({
      status: choice === "keep" ? "kept" : choice === "discard" ? "discarded" : "closed",
      decidedAt: at,
    }));
    yield* tidy();
  });

  const decide: RuleTrialService["Service"]["decide"] = Effect.fn("RuleTrialService.decide")(
    function* ({ id, choice }) {
      const trial = yield* find(id);
      if (isRuleTrialOver(trial) && trial.choice === choice) return;
      if (choice !== "close" && trial.status !== "ready") {
        return yield* refuse("stale", "This trial has no result to decide on.");
      }
      const deciding = yield* update(id, ["ready", "failed"], () => ({
        status: "deciding",
        choice,
      }));
      if (deciding === null) return yield* refuse("stale", "This trial moved on in the meantime.");
      yield* settle(deciding);
    },
    Effect.uninterruptible,
  );

  const act: RuleTrialService["Service"]["act"] = Effect.fn("RuleTrialService.act")(function* (
    input,
  ) {
    switch (input.action) {
      case "start":
        return yield* start(input);
      case "stop":
        return yield* stop(input.id);
      case "dismiss":
        yield* find(input.id);
        yield* update(input.id, ["suggested"], (_trial, at) => ({
          status: "closed",
          endedAt: at,
          decidedAt: at,
        }));
    }
  }, Effect.uninterruptible);

  const assertNotOnTrial: RuleTrialService["Service"]["assertNotOnTrial"] = (suggestionId) =>
    Effect.flatMap(store.read, ({ ruleTrials }) =>
      ruleTrials.some(
        (trial) =>
          trial.suggestionId === suggestionId &&
          trial.status !== "suggested" &&
          !isRuleTrialOver(trial),
      )
        ? Effect.fail(
            new SecondBrainOperationError({
              operation: "answer a suggestion whose rule is on trial. Decide it there",
            }),
          )
        : Effect.void,
    );

  const suggest: RuleTrialService["Service"]["suggest"] = Effect.fn("RuleTrialService.suggest")(
    function* (callerThreadId, { rule, reason, suggestionId, projectId: named }) {
      const teammate = yield* teammates.findByThread(callerThreadId);
      if (teammate === undefined) {
        return yield* refuse("not-allowed", "Only a teammate can suggest this.");
      }
      const projectId = isMaestro(teammate) ? named : teammate.projectId;
      if (projectId === undefined) {
        return yield* refuse("invalid", "Name the project in `projectId`, from `t3_project_list`.");
      }
      if (named !== undefined && named !== projectId) {
        return yield* refuse("not-allowed", "You can only suggest this for your own project.");
      }
      const project = yield* projectOf(projectId);
      const text = oneLine(rule);
      const id = RuleTrialId.make(
        yield* random
          .uuidV4()
          .pipe(
            Effect.mapError(
              (cause) =>
                new FactoryError({ reason: "work", message: "Could not make an id.", cause }),
            ),
          ),
      );
      if (suggestionId !== undefined) {
        const state = yield* rules.stateOf(projectId).pipe(Effect.mapError(fromRules));
        const isOwn = state?.notes.some(
          (note) => note.kind === "principles" && note.suggestionId === suggestionId,
        );
        if (isOwn !== true) {
          return yield* refuse(
            "invalid",
            "No such suggestion for this project's principles waits.",
          );
        }
      }
      const at = yield* now;
      yield* store.modify(
        Effect.fnUntraced(function* (data: RuleTrialData) {
          const open = data.ruleTrials.filter((trial) => !isRuleTrialOver(trial));
          if (open.some((trial) => trial.projectId === projectId && trial.rule === text)) {
            return yield* refuse("not-allowed", "This rule is already on trial or suggested.");
          }
          if (open.filter(({ status }) => status === "suggested").length >= SUGGESTED_MAX) {
            return yield* refuse("not-allowed", "Enough trials already wait for the user.");
          }
          const made: StoredRuleTrial = {
            id,
            projectId,
            projectTitle: project.title,
            rule: text,
            origin: suggestionId === undefined ? "new" : "suggestion",
            several: false,
            suggestionId: suggestionId ?? null,
            proposedBy: PairService.personOf(teammate),
            status: "suggested",
            writer: null,
            reviewers: [],
            tasks: [],
            result: null,
            reason: oneLine(reason),
            problem: null,
            noteChanged: false,
            createdAt: at,
            updatedAt: at,
            endedAt: null,
            decidedAt: null,
            setup: null,
            choice: null,
          };
          return [undefined, { ...data, ruleTrials: [...data.ruleTrials, made] }] as const;
        }),
      );
    },
  );

  const readDiff: RuleTrialService["Service"]["readDiff"] = Effect.fn("RuleTrialService.readDiff")(
    function* ({ trialId, taskId, view }) {
      const trial = yield* find(trialId);
      const task = trial.tasks.find(({ id }) => id === taskId);
      const base = trial.setup?.tasks.find(({ id }) => id === taskId)?.base;
      const commitOf = (version: 1 | 2) =>
        task?.writers.find((writer) => writer.version === version)?.commit ?? null;
      const from = view === "between" ? commitOf(2) : (base ?? null);
      const to = commitOf(view === "without" ? 2 : 1);
      if (from === null || to === null) {
        return yield* refuse("not-found", "There is nothing to compare yet.");
      }
      const { workspaceRoot: cwd } = yield* projectOf(trial.projectId);
      return yield* work
        .diff({ cwd, from, to, maxBytes: PairService.FACTORY_DIFF_MAX_BYTES })
        .pipe(Effect.mapError(broke));
    },
  );

  yield* forkParked(
    Effect.gen(function* () {
      yield* tidy();
      for (const trial of (yield* store.read).ruleTrials) {
        if (trial.status === "running") yield* drive(trial.id);
        if (trial.status === "deciding") yield* settle(trial).pipe(Effect.ignore({ log: true }));
      }
    }).pipe(Effect.ignoreCause({ log: true })),
  );

  return RuleTrialService.of({ options, act, decide, assertNotOnTrial, suggest, readDiff });
});

export const layer = Layer.effect(RuleTrialService, make);
