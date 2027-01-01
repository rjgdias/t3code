import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { FactoryError } from "@t3tools/contracts/factory";
import {
  GATEKEEPER_MAX_RETURNS,
  GATEKEEPER_ROLE,
  type GatekeeperBatch,
  GatekeeperBatchId,
  type GatekeeperChangeActionInput,
  type GatekeeperChangeId,
  type GatekeeperConfig,
  type GatekeeperConfigureInput,
  type GatekeeperDecideInput,
  type GatekeeperDelivery,
  type GatekeeperSuggestion,
} from "@t3tools/contracts/gatekeeper";
import type { TeammateRequestPerson } from "@t3tools/contracts/teammateRequest";
import { fromLenientJson } from "@t3tools/shared/schemaJson";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as SharedCheckoutGuard from "../git/sharedCheckoutGuard.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { forkParked, withoutParentSpan } from "../serverActivation.ts";
import { replaceEntry } from "../teammates/factoryFile.ts";
import { cut } from "../teammates/maestro.logic.ts";
import * as TeammateStore from "../teammates/TeammateStore.ts";
import * as WorkTurns from "../teammates/WorkTurns.ts";
import * as CheckRunner from "./CheckRunner.ts";
import {
  activeGate,
  checksTheSame,
  commandFiles,
  failureOutput,
  leaveBatch,
  needsConfirmation,
  nextBatch,
  nextProbe,
  probeKey,
  recordChecks,
  returnMessage,
  type SetApart,
} from "./gatekeeper.logic.ts";
import * as GatekeeperStore from "./GatekeeperStore.ts";
import type { GatekeeperData, StoredBatch, StoredChange } from "./GatekeeperStore.ts";
import * as WorkGit from "./WorkGit.ts";

const DIFF_MAX_BYTES = 1_000_000;
const DETAIL_MAX_CHARS = 2_000;
const SUGGESTED_SCRIPTS = ["check", "lint", "typecheck", "test"];
const decodeScripts = Schema.decodeUnknownOption(
  fromLenientJson(Schema.Struct({ scripts: Schema.Record(Schema.String, Schema.String) })),
);

export interface FinishedWork {
  readonly id: GatekeeperChangeId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly person: TeammateRequestPerson;
  readonly threadId: ThreadId;
  readonly folder: string;
  /** What was read of it when it was finished. Other jobs are told to build on this commit. */
  readonly commit: string;
  readonly files: number;
  readonly additions: number;
  readonly deletions: number;
}

/**
 * The one door to a project's main branch. It merges finished work in a folder of its own, runs
 * the commands the person confirmed, and waits. Only `decide`, which no agent tool reaches, lets
 * anything in, and only the exact commit the person saw.
 */
export class GatekeeperService extends Context.Service<
  GatekeeperService,
  {
    readonly suggest: (projectId: ProjectId) => Effect.Effect<GatekeeperSuggestion, FactoryError>;
    readonly configure: (input: GatekeeperConfigureInput) => Effect.Effect<void, FactoryError>;
    readonly decide: (input: GatekeeperDecideInput) => Effect.Effect<void, FactoryError>;
    readonly changeAction: (
      input: GatekeeperChangeActionInput,
    ) => Effect.Effect<void, FactoryError>;
    /** Puts finished work in the queue once. False when it holds no change, or nobody guards. */
    readonly enqueue: (work: FinishedWork) => Effect.Effect<boolean, FactoryError>;
    readonly readDiff: (
      batchId: GatekeeperBatchId,
    ) => Effect.Effect<{ readonly diff: string; readonly truncated: boolean }, FactoryError>;
  }
>()("t3/gatekeeper/GatekeeperService") {}

const refuse = (reason: FactoryError["reason"], message: string) =>
  new FactoryError({ reason, message });

const isWorking = ({ status }: Pick<GatekeeperBatch, "status">) =>
  status === "preparing" || status === "checking" || status === "delivering";
/** Holds the project's queue: it is worked on, or waits for the person. */
const isActive = (batch: Pick<GatekeeperBatch, "status">) =>
  isWorking(batch) || batch.status === "awaiting-yes" || batch.status === "blocked";

const make = Effect.gen(function* () {
  const store = yield* GatekeeperStore.GatekeeperStore;
  const teammates = yield* TeammateStore.TeammateStore;
  const projects = yield* ProjectService.ProjectService;
  const work = yield* WorkGit.WorkGit;
  const checks = yield* CheckRunner.CheckRunner;
  const turns = yield* WorkTurns.WorkTurns;
  const random = yield* SecureRandom.SecureRandom;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const guard =
    yield* Effect.context<
      Effect.Services<ReturnType<typeof SharedCheckoutGuard.assertCheckoutIdle>>
    >();
  // End with this service, before what it reads, so a shutdown leaves the queue as it stands.
  const queues = yield* FiberMap.make<ProjectId>();
  const returns = yield* FiberMap.make<GatekeeperChangeId>();
  /** A person's answer and the queue never touch the same batch or branch at once. */
  const delivering = yield* Semaphore.make(1);
  const gateDir = path.join(stateDir, "gatekeeper");

  const now = Effect.map(DateTime.now, DateTime.formatIso);
  const broke = (cause: { readonly message: string }) =>
    new FactoryError({ reason: "work", message: cause.message, cause });
  const folderFor = (projectId: ProjectId) => path.join(gateDir, WorkGit.neutralName(projectId));

  const rootOf = Effect.fn("GatekeeperService.rootOf")(function* (projectId: ProjectId) {
    const project = yield* projects
      .getById(projectId)
      .pipe(
        Effect.mapError(
          (cause) =>
            new FactoryError({ reason: "work", message: "Could not read the project.", cause }),
        ),
      );
    if (Option.isNone(project)) return yield* refuse("not-found", "The project no longer exists.");
    return project.value.workspaceRoot;
  });

  const gateOf = Effect.fnUntraced(function* (projectId: ProjectId) {
    return activeGate((yield* store.read).configs, yield* teammates.list, projectId);
  });

  const changeBatch = (
    id: GatekeeperBatchId,
    statuses: ReadonlyArray<GatekeeperBatch["status"]>,
    change: (batch: StoredBatch, data: GatekeeperData) => readonly [StoredBatch, GatekeeperData],
  ) =>
    Effect.flatMap(now, (updatedAt) =>
      store.modify((data) => {
        const current = data.batches.find((batch) => batch.id === id);
        if (current === undefined || !statuses.includes(current.status)) {
          return Effect.succeed([null, data] as const);
        }
        const [next, rest] = change(current, data);
        const saved = { ...next, updatedAt };
        return Effect.succeed([
          saved,
          replaceEntry(rest, "batches", current, saved) as GatekeeperData,
        ] as const);
      }),
    );
  const setBatch = (
    id: GatekeeperBatchId,
    statuses: ReadonlyArray<GatekeeperBatch["status"]>,
    change: Partial<StoredBatch>,
  ) => changeBatch(id, statuses, (batch, data) => [{ ...batch, ...change }, data]);

  const setChange = (
    id: GatekeeperChangeId,
    statuses: ReadonlyArray<StoredChange["status"]>,
    change: Partial<StoredChange>,
  ) =>
    Effect.flatMap(now, (updatedAt) =>
      store.modify((data) => {
        const current = data.changes.find((entry) => entry.id === id);
        if (current === undefined || !statuses.includes(current.status)) {
          return Effect.succeed([null, data] as const);
        }
        const next = { ...current, ...change, updatedAt };
        return Effect.succeed([
          next,
          replaceEntry(data, "changes", current, next) as GatekeeperData,
        ] as const);
      }),
    );

  /** Takes a change out of its batch, for its author or, after too many times, for the person. */
  const giveBack = Effect.fn("GatekeeperService.giveBack")(function* (
    batch: StoredBatch,
    id: GatekeeperChangeId,
    why: Parameters<typeof returnMessage>[1],
    detail: string,
    apart: SetApart | null = null,
  ) {
    const at = yield* now;
    const tooOften = yield* store.modify((data) => {
      const change = data.changes.find((entry) => entry.id === id);
      if (change?.status !== "in-batch") {
        return Effect.succeed([true, data] as const);
      }
      const byPerson = why.reason === "person";
      const over = !byPerson && change.returns >= GATEKEEPER_MAX_RETURNS;
      const next: StoredChange = {
        ...change,
        status: over ? "blocked" : "returned",
        returns: byPerson || over ? change.returns : change.returns + 1,
        reason: why.reason,
        detail: cut(detail, DETAIL_MAX_CHARS),
        returning: over ? null : { text: returnMessage(batch.branch, why, apart) },
        ...(apart === null
          ? {}
          : { apart: [...(change.apart ?? []), { commit: apart.commit, ids: apart.ids }] }),
        updatedAt: at,
      };
      return Effect.succeed([over, leaveBatch(data, batch.id, new Map([[id, next]]))] as const);
    });
    if (!tooOften) yield* followReturn(id);
  });

  /** Back to the queue: it only fails beside others, so its author can do nothing until they are in. */
  const hold = (batch: StoredBatch, id: GatekeeperChangeId) =>
    store.modify((data) => {
      const change = data.changes.find((entry) => entry.id === id);
      return Effect.succeed([
        undefined,
        change?.status === "in-batch"
          ? leaveBatch(data, batch.id, new Map([[id, { ...change, status: "queued" }]]))
          : data,
      ] as const);
    });

  /** The changes a folder was built on, by the commits of them it holds. */
  const needsOf = Effect.fn("GatekeeperService.needsOf")(function* (
    branch: string,
    change: Pick<StoredChange, "id" | "projectId" | "folder"> & Partial<StoredChange>,
  ) {
    const held = yield* work.commitsBeyond(change.folder, `refs/heads/${branch}`);
    // Only this shows that the older work is out. A branch that has a newer version, or none, does not.
    const merged = yield* Effect.filter(change.apart ?? [], ({ commit }) =>
      work.contains(change.folder, "HEAD", commit),
    );
    const settled = new Set(merged.flatMap(({ ids }) => ids));
    const others = (yield* store.read).changes.flatMap(({ id, projectId, given }) =>
      id !== change.id && projectId === change.projectId && given !== undefined && !settled.has(id)
        ? [{ id, given }]
        : [],
    );
    const found = yield* Effect.filter(others, ({ given }) =>
      held.has(given.commit) || given.commit !== given.as
        ? Effect.succeed(held.has(given.commit))
        : // The branch can have this very commit by now, even as one that was left out.
          work.contains(change.folder, "HEAD", given.commit),
    );
    return found.map(({ id, given }) => ({ id, commit: given.as }));
  });

  /** Makes the commit an author merges to be rid of older work that theirs still holds. */
  const setApart = Effect.fn("GatekeeperService.setApart")(function* (
    cwd: string,
    folder: string,
    base: string,
    change: StoredChange,
  ) {
    // Work that is in the batch as well can still enter, so what builds on it keeps it.
    const held = (yield* store.read).changes.filter(
      (other) =>
        other.status !== "in-batch" && change.needs?.some(({ id }) => id === other.id) === true,
    );
    if (held.length === 0) return null;
    yield* work.integration({ cwd, folder, commit: base });
    for (const { given } of held) {
      // The commit the author's folder has, so Git knows there what to take out.
      yield* work.leaveOut(folder, given!.commit, `Leave out what "${change.title}" was built on`);
    }
    return {
      commit: yield* work.resolve(folder, "HEAD"),
      ids: held.map(({ id }) => id),
      refused: held.flatMap(({ status, title }) => (status === "discarded" ? [title] : [])),
    } satisfies SetApart;
  });

  const takeSnapshot = Effect.fn("GatekeeperService.takeSnapshot")(function* (
    cwd: string,
    branch: string,
    change: Pick<StoredChange, "id" | "projectId" | "title" | "folder"> & Partial<StoredChange>,
  ) {
    const { id, title, folder } = change;
    const needs = yield* needsOf(branch, change);
    const parents = [
      ...(yield* work.mergeBases(folder, `refs/heads/${branch}`, "HEAD")),
      ...needs.map(({ commit }) => commit),
    ];
    const taken = yield* work.snapshot({
      folder,
      // From the last work it stands on, so only its own changes are counted.
      base: (yield* work.independent(folder, parents))[0]!,
      parents,
      ref: `refs/t3/gatekeeper/${WorkGit.neutralName(`${cwd}\0${id}`)}`,
      message: title,
    });
    return {
      commit: taken.commit,
      files: taken.files,
      additions: taken.additions,
      deletions: taken.deletions,
      needs,
    };
  });

  /** Merges a change into the delivery folder, and nothing of the older work it was built on. */
  const enter = Effect.fn("GatekeeperService.enter")(function* (
    folder: string,
    change: StoredChange,
    /** In the batch but not in this try, so its work comes along. */
    along: ReadonlyArray<StoredChange>,
  ) {
    for (const need of change.needs ?? []) {
      if (along.some(({ id }) => id === need.id)) continue;
      yield* work.leaveOut(folder, need.commit, `Leave out what "${change.title}" was built on`);
    }
    return yield* work.mergeInto(folder, change.commit, change.title);
  });

  const runReturn = Effect.fn("GatekeeperService.runReturn")(
    function* (id: GatekeeperChangeId) {
      const data = yield* store.read;
      const change = data.changes.find((entry) => entry.id === id);
      if (change?.status !== "returned" || change.returning === null) return;
      const config = data.configs.find(({ projectId }) => projectId === change.projectId);
      if (config === undefined) return;
      const cwd = yield* rootOf(change.projectId);
      const messageId = yield* turns.send({
        // A person can send the same change back more than once, so its commit is part of the key.
        key: WorkGit.neutralName(`${id}:return:${change.returns}:${change.commit}`),
        threadId: change.threadId,
        text: change.returning.text,
      });
      const ending = yield* turns.settle(change.threadId, messageId);
      if (ending.outcome !== "completed") {
        return yield* refuse("work", ending.text || "The author's turn did not finish.");
      }
      const taken = yield* takeSnapshot(cwd, config.branch, change);
      if ((yield* work.changedFiles(cwd, change.commit, taken.commit)).length === 0) {
        return yield* refuse("work", ending.text || "The author changed nothing.");
      }
      yield* setChange(id, ["returned"], {
        ...taken,
        status: "queued",
        returning: null,
        reason: null,
        detail: null,
      });
      yield* wake(change.projectId);
    },
    (effect, id) =>
      effect.pipe(
        Effect.catch((cause) =>
          setChange(id, ["returned"], {
            status: "blocked",
            reason: "author-failed",
            detail: cut(cause.message, DETAIL_MAX_CHARS),
            returning: null,
          }),
        ),
      ),
  );

  const followReturn = (id: GatekeeperChangeId) =>
    runReturn(id).pipe(
      Effect.ignoreCause({ log: true }),
      withoutParentSpan,
      (effect) => FiberMap.run(returns, id, effect),
      Effect.asVoid,
    );

  /** Merges and checks a batch until what is left passes together. */
  const examine = Effect.fn("GatekeeperService.examine")(function* (
    first: StoredBatch,
    config: GatekeeperConfig,
  ) {
    const cwd = yield* rootOf(first.projectId);
    const ready = yield* work.readiness(cwd);
    if (!ready.ok) {
      yield* setBatch(first.id, ["preparing", "checking"], {
        status: "blocked",
        problem: { reason: "unsupported", detail: ready.reason, files: [] },
      });
      return;
    }
    const base = yield* work.resolve(cwd, `refs/heads/${config.branch}`);
    const { folder } = first;
    const passed = new Map<string, boolean>();
    const seen = new Map<string, ReturnType<typeof CheckRunner.allPassed> | string>();
    const outputs = new Map<string, Effect.Success<ReturnType<typeof checks.run>>>();
    yield* setBatch(first.id, ["preparing", "checking"], {
      status: "checking",
      branch: config.branch,
      base,
      commit: null,
      checks: [],
      problem: null,
    });
    while (true) {
      const data = yield* store.read;
      const batch = data.batches.find(({ id }) => id === first.id);
      if (batch?.status !== "checking") return;
      const members = batch.changeIds.flatMap((id) =>
        data.changes.filter((change) => change.id === id),
      );
      if (members.length === 0) {
        yield* setBatch(first.id, ["checking"], { status: "closed" });
        return;
      }
      const step = nextProbe(
        members.map(({ id }) => id),
        passed,
      );
      if (step.type === "check") {
        yield* work.integration({ cwd, folder, commit: base });
        let conflict: { change: StoredChange; files: ReadonlyArray<string> } | null = null;
        for (const id of step.ids) {
          const change = members.find((member) => member.id === id)!;
          const others = members.filter((member) => !step.ids.includes(member.id));
          const files = yield* enter(folder, change, others);
          if (files !== null) {
            conflict = { change, files };
            break;
          }
        }
        if (conflict !== null) {
          const { change } = conflict;
          let { files } = conflict;
          if (change.id !== step.ids[0]) {
            // What it conflicts with may be another change, which its author does not have yet.
            const built = change.needs?.some(({ id }) => batch.changeIds.includes(id)) === true;
            yield* work.integration({ cwd, folder, commit: base });
            const alone = built ? null : yield* enter(folder, change, []);
            if (alone === null) {
              yield* hold(batch, change.id);
              continue;
            }
            files = alone;
          }
          const apart = yield* setApart(cwd, folder, base, change);
          const why = { reason: "conflict", files } as const;
          yield* giveBack(batch, change.id, why, files.join("\n"), apart);
          continue;
        }
        const key = probeKey(step.ids);
        seen.set(key, yield* work.resolve(folder, "HEAD"));
        let at = yield* now;
        const results = yield* checks.run({
          folder,
          prepare: config.prepare,
          checks: config.checks,
          onStart: Effect.map(now, (started) => {
            at = started;
          }),
        });
        const shown = results.map((result) => ({
          ...result,
          output: CheckRunner.scrubPaths(result.output, [folder]),
        }));
        outputs.set(key, shown);
        yield* store.modify((data) =>
          Effect.succeed([
            undefined,
            recordChecks(data, first.projectId, shown, { at, source: "delivery" }),
          ] as const),
        );
        passed.set(key, CheckRunner.allPassed(results));
        continue;
      }
      if (step.type === "branch-fails") {
        yield* setBatch(first.id, ["checking"], {
          status: "blocked",
          checks: outputs.get(probeKey([])) ?? [],
          problem: {
            reason: "branch-fails",
            detail: cut(failureOutput(outputs.get(probeKey([])) ?? []), DETAIL_MAX_CHARS),
            files: [],
          },
        });
        return;
      }
      if (step.type === "culprit") {
        if (passed.get(probeKey([step.id])) !== false) {
          yield* hold(batch, step.id);
          continue;
        }
        const output = failureOutput(outputs.get(probeKey([step.id])) ?? []);
        const culprit = members.find(({ id }) => id === step.id)!;
        const apart = yield* setApart(cwd, folder, base, culprit);
        yield* giveBack(batch, step.id, { reason: "checks", output }, output, apart);
        continue;
      }
      const key = probeKey(members.map(({ id }) => id));
      const commit = seen.get(key) as string;
      yield* setBatch(first.id, ["checking"], {
        status: "awaiting-yes",
        commit,
        checks: outputs.get(key) ?? [],
        commandFiles: commandFiles(yield* work.changedFiles(cwd, base, commit), config),
        remote: yield* work.remote(cwd),
      });
      return;
    }
  });

  const push = Effect.fn("GatekeeperService.push")(function* (batch: StoredBatch) {
    const cwd = yield* rootOf(batch.projectId);
    const error = yield* work
      .push(cwd, batch.branch)
      .pipe(Effect.match({ onSuccess: () => null, onFailure: ({ message }) => message }));
    yield* setBatch(batch.id, ["delivered"], {
      push: error === null ? "pushed" : "failed",
      pushError: error === null ? null : cut(error, DETAIL_MAX_CHARS),
    });
  });

  const recordDelivery = Effect.fn("GatekeeperService.recordDelivery")(function* (
    batch: StoredBatch,
  ) {
    const deliveredAt = yield* now;
    const delivered = yield* changeBatch(batch.id, ["delivering"], (current, data) => {
      const entered = current.changeIds.flatMap((id) =>
        data.changes.filter((change) => change.id === id),
      );
      const delivery: GatekeeperDelivery = {
        id: current.id,
        projectId: current.projectId,
        branch: current.branch,
        commit: current.commit!,
        changes: entered.map(({ id, title, person, threadId }) => ({
          id,
          title,
          person,
          threadId,
        })),
        deliveredAt,
      };
      return [
        { ...current, status: "delivered", push: current.thenPush ? "wanted" : "none" },
        {
          ...data,
          changes: data.changes.map((change) =>
            entered.includes(change)
              ? { ...change, status: "delivered" as const, updatedAt: deliveredAt }
              : change,
          ),
          deliveries: [...data.deliveries, delivery],
        },
      ];
    });
    if (delivered?.push === "wanted") yield* push(delivered);
  });

  /** For a batch that is saved as `delivering`: finds out how far it got, and finishes it. */
  const finishDelivery = Effect.fn("GatekeeperService.finishDelivery")(function* (
    batch: StoredBatch,
  ) {
    const block = (
      problem: NonNullable<GatekeeperBatch["problem"]>,
    ): Effect.Effect<unknown, FactoryError> =>
      setBatch(batch.id, ["delivering"], { status: "blocked", problem });
    yield* Effect.gen(function* () {
      const cwd = yield* rootOf(batch.projectId);
      const { branch, base, commit } = batch;
      if (base === null || commit === null) {
        return yield* refuse("work", "This batch was never checked.");
      }
      const tip = yield* work.resolve(cwd, `refs/heads/${branch}`);
      const entered =
        tip === commit || (tip !== base && (yield* work.mergeBase(cwd, tip, commit)) === commit);
      if (entered) return yield* recordDelivery(batch);
      const checkout = yield* work.checkoutOf(cwd, branch);
      if (tip === base && checkout !== null) {
        const busy = yield* SharedCheckoutGuard.assertCheckoutIdle("deliver", checkout).pipe(
          Effect.provideContext(guard),
          Effect.match({ onSuccess: () => null, onFailure: ({ detail }) => detail }),
        );
        if (busy !== null) return yield* block({ reason: "busy", detail: busy, files: [] });
      }
      const result = yield* work.deliver({ cwd, branch, base, commit });
      switch (result.outcome) {
        case "delivered":
          return yield* recordDelivery(batch);
        case "moved":
          yield* setBatch(batch.id, ["delivering"], { status: "preparing", moved: true });
          return;
        case "unsaved-changes":
          return yield* block({
            reason: "unsaved-changes",
            detail: checkout ?? "",
            files: result.files.slice(0, 50),
          });
      }
    }).pipe(
      Effect.catch((cause) =>
        block({ reason: "git", detail: cut(cause.message, DETAIL_MAX_CHARS), files: [] }),
      ),
      Effect.uninterruptible,
    );
  });

  /** Removes the folder of a project nobody guards any more. Never one with something unexpected. */
  const tidy = Effect.fn("GatekeeperService.tidy")(
    function* (projectId: ProjectId) {
      const folder = folderFor(projectId);
      if (!(yield* fileSystem.exists(folder))) return;
      if (
        (yield* store.read).batches.some(
          (batch) => batch.projectId === projectId && isActive(batch),
        )
      ) {
        return;
      }
      if (!(yield* work.isUntouched(folder))) return;
      yield* work.removeFolder(yield* rootOf(projectId), folder);
    },
    Effect.ignore({ log: true }),
  );

  const runQueue = Effect.fn("GatekeeperService.runQueue")(function* (projectId: ProjectId) {
    while (true) {
      const config = yield* gateOf(projectId);
      const data = yield* store.read;
      const active = data.batches.find((batch) => batch.projectId === projectId && isActive(batch));
      // The person said yes before a restart, and that holds even with the gatekeeper off by now.
      if (active?.status === "delivering") {
        yield* delivering.withPermit(finishDelivery(active));
        continue;
      }
      if (config === null) {
        yield* tidy(projectId);
        return;
      }
      if (active !== undefined) {
        if (!isWorking(active)) return;
        yield* examine(active, config).pipe(
          Effect.catch((cause) =>
            setBatch(active.id, ["preparing", "checking"], {
              status: "blocked",
              problem: {
                reason: "git",
                detail: cut(cause.message, DETAIL_MAX_CHARS),
                files: [],
              },
            }),
          ),
        );
        continue;
      }
      const id = GatekeeperBatchId.make(
        yield* random
          .uuidV4()
          .pipe(
            Effect.mapError(
              (cause) =>
                new FactoryError({ reason: "work", message: "Could not make an id.", cause }),
            ),
          ),
      );
      const at = yield* now;
      const taken = yield* store.modify((current) => {
        const waiting = nextBatch(current.changes, projectId);
        if (waiting.length === 0) return Effect.succeed([false, current] as const);
        const batch: StoredBatch = {
          id,
          projectId,
          branch: config.branch,
          status: "preparing",
          changeIds: waiting.map((change) => change.id),
          base: null,
          commit: null,
          checks: [],
          commandFiles: [],
          moved: false,
          problem: null,
          remote: null,
          push: "none",
          pushError: null,
          createdAt: at,
          updatedAt: at,
          folder: folderFor(projectId),
          thenPush: false,
        };
        return Effect.succeed([
          true,
          {
            ...current,
            changes: current.changes.map((change) =>
              waiting.includes(change)
                ? { ...change, status: "in-batch" as const, updatedAt: at }
                : change,
            ),
            batches: [...current.batches, batch],
          },
        ] as const);
      });
      if (!taken) return;
    }
  });

  const running = new Set<ProjectId>();
  const wokenAgain = new Set<ProjectId>();
  /** Looks at a project's queue, now or once the look that runs is over. None is ever missed. */
  const wake = (projectId: ProjectId): Effect.Effect<void> =>
    Effect.suspend(() => {
      if (running.has(projectId)) {
        wokenAgain.add(projectId);
        return Effect.void;
      }
      running.add(projectId);
      return runQueue(projectId).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterrupts(cause)
            ? Effect.interrupt
            : Effect.logWarning("The delivery queue stopped", { cause }),
        ),
        Effect.andThen(
          Effect.sync(() => {
            if (wokenAgain.delete(projectId)) return true;
            running.delete(projectId);
            return false;
          }),
        ),
        Effect.repeat({ while: (again) => again }),
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            wokenAgain.delete(projectId);
            running.delete(projectId);
          }),
        ),
        withoutParentSpan,
        (effect) => FiberMap.run(queues, projectId, effect),
        Effect.asVoid,
      );
    });

  const suggest: GatekeeperService["Service"]["suggest"] = Effect.fn("GatekeeperService.suggest")(
    function* (projectId) {
      const cwd = yield* rootOf(projectId);
      const ready = yield* work.readiness(cwd);
      if (!ready.ok) {
        return { isGit: false, branch: null, branches: [], prepare: null, checks: [] };
      }
      const has = (file: string) =>
        fileSystem.exists(path.join(cwd, file)).pipe(Effect.orElseSucceed(() => false));
      const scripts = yield* fileSystem.readFileString(path.join(cwd, "package.json")).pipe(
        Effect.map((text) =>
          Option.match(decodeScripts(text), {
            onNone: (): ReadonlyArray<string> => [],
            onSome: (json) => Object.keys(json.scripts),
          }),
        ),
        Effect.orElseSucceed((): ReadonlyArray<string> => []),
      );
      const manager = (yield* has("pnpm-lock.yaml"))
        ? "pnpm"
        : (yield* has("yarn.lock"))
          ? "yarn"
          : (yield* has("bun.lock")) || (yield* has("bun.lockb"))
            ? "bun"
            : "npm";
      return {
        isGit: true,
        branch: yield* work.defaultBranch(cwd),
        branches: yield* work.branches(cwd).pipe(Effect.mapError(broke)),
        prepare: scripts.length === 0 ? null : `${manager} install`,
        checks: SUGGESTED_SCRIPTS.filter((name) => scripts.includes(name)).map(
          (name) => `${manager} run ${name}`,
        ),
      };
    },
  );

  const configure: GatekeeperService["Service"]["configure"] = Effect.fn(
    "GatekeeperService.configure",
  )(function* (input) {
    const cwd = yield* rootOf(input.projectId);
    if (
      input.enabled &&
      !(yield* teammates.list).some(
        ({ projectId, role }) => projectId === input.projectId && role === GATEKEEPER_ROLE,
      )
    ) {
      return yield* refuse("invalid", "This project's team has no gatekeeper yet.");
    }
    if (input.enabled) {
      const ready = yield* work.readiness(cwd);
      if (!ready.ok) {
        return yield* refuse(
          "invalid",
          ready.reason === "submodules" || ready.reason === "lfs"
            ? "The gatekeeper does not work in projects with Git submodules or Git LFS yet."
            : "The gatekeeper needs a Git project with at least one commit.",
        );
      }
      yield* work
        .resolve(cwd, `refs/heads/${input.branch}`)
        .pipe(
          Effect.mapError(() => refuse("invalid", `There is no branch "${input.branch}" here.`)),
        );
    }
    const updatedAt = yield* now;
    const isSame = yield* store.modify(
      Effect.fnUntraced(function* (data: GatekeeperData) {
        const before = data.configs.find(({ projectId }) => projectId === input.projectId);
        if (!input.confirmed && needsConfirmation(before, input)) {
          return yield* refuse(
            "not-allowed",
            "Confirm that you read these commands. They run on this computer.",
          );
        }
        const next: GatekeeperConfig = {
          projectId: input.projectId,
          enabled: input.enabled,
          branch: input.branch,
          prepare: input.prepare,
          checks: input.checks,
          updatedAt,
        };
        const same = before?.enabled === next.enabled && checksTheSame(before, next);
        return [
          same,
          {
            ...data,
            configs: [
              ...data.configs.filter(({ projectId }) => projectId !== input.projectId),
              next,
            ],
            // What was checked with other commands or for another branch is checked again.
            batches: data.batches.map((batch) =>
              !same &&
              batch.projectId === input.projectId &&
              (batch.status === "awaiting-yes" || batch.status === "checking")
                ? { ...batch, status: "preparing" as const, updatedAt }
                : batch,
            ),
          },
        ] as const;
      }),
    );
    if (isSame) return;
    // A check that runs with the old settings is worth nothing now.
    yield* FiberMap.remove(queues, input.projectId);
    yield* wake(input.projectId);
  });

  const enqueue: GatekeeperService["Service"]["enqueue"] = Effect.fn("GatekeeperService.enqueue")(
    function* (finished) {
      const config = yield* gateOf(finished.projectId);
      if (config === null) return false;
      if ((yield* store.read).changes.some(({ id }) => id === finished.id)) return true;
      const cwd = yield* rootOf(finished.projectId);
      const { taken, given, problem } = yield* Effect.gen(function* () {
        const taken = yield* takeSnapshot(cwd, config.branch, finished);
        const same = (yield* work.changedFiles(cwd, finished.commit, taken.commit)).length === 0;
        return { taken, given: same ? taken.commit : finished.commit, problem: null };
      }).pipe(
        // The person hears of it and can try again. Left in a log, the work would never enter.
        Effect.catch((cause) =>
          Effect.succeed({ taken: { needs: [] }, given: finished.commit, problem: cause.message }),
        ),
      );
      if ("files" in taken && taken.files === 0) return false;
      const at = yield* now;
      yield* store.modify((data) =>
        Effect.succeed([
          undefined,
          data.changes.some(({ id }) => id === finished.id)
            ? data
            : {
                ...data,
                changes: [
                  ...data.changes,
                  {
                    ...finished,
                    ...taken,
                    given: { commit: finished.commit, as: given },
                    status: problem === null ? ("queued" as const) : ("blocked" as const),
                    returns: 0,
                    reason: problem === null ? null : ("not-taken" as const),
                    detail: problem === null ? null : cut(problem, DETAIL_MAX_CHARS),
                    returning: null,
                    createdAt: at,
                    updatedAt: at,
                  },
                ],
              },
        ] as const),
      );
      yield* wake(finished.projectId);
      return true;
    },
  );

  const decide: GatekeeperService["Service"]["decide"] = Effect.fn("GatekeeperService.decide")(
    function* (input) {
      const batch = (yield* store.read).batches.find(({ id }) => id === input.batchId);
      if (batch === undefined) {
        return yield* refuse("not-found", "This delivery is no longer here.");
      }
      const stale = () =>
        refuse(
          "stale",
          "This delivery changed in the meantime. Look at it again before you decide.",
        );
      const members = input.changeIds.filter((id) => batch.changeIds.includes(id));
      switch (input.action) {
        case "merge":
        case "merge-and-push": {
          if (
            batch.status !== "awaiting-yes" ||
            batch.commit === null ||
            batch.commit !== input.commit
          ) {
            return yield* stale();
          }
          if ((yield* gateOf(batch.projectId)) === null) {
            return yield* refuse("not-allowed", "The gatekeeper is off in this project.");
          }
          const saved = yield* setBatch(batch.id, ["awaiting-yes"], {
            status: "delivering",
            thenPush: input.action === "merge-and-push",
            problem: null,
          });
          if (saved === null) return yield* stale();
          yield* finishDelivery(saved);
          break;
        }
        case "retry": {
          if (batch.status !== "blocked") return yield* stale();
          // The yes was given to this very commit, and only something in the way held it up.
          const again =
            batch.commit !== null &&
            batch.commit === input.commit &&
            (batch.problem?.reason === "unsaved-changes" || batch.problem?.reason === "busy");
          const saved = yield* setBatch(batch.id, ["blocked"], {
            status: again ? "delivering" : "preparing",
            problem: null,
          });
          if (saved !== null && again) yield* finishDelivery(saved);
          break;
        }
        case "return":
        case "discard": {
          if (batch.status !== "awaiting-yes" && batch.status !== "blocked") return yield* stale();
          if (members.length === 0) {
            return yield* refuse("invalid", "Choose at least one change of this delivery.");
          }
          if (input.action === "return") {
            if (input.comment.trim() === "") {
              return yield* refuse("invalid", "Write what has to change.");
            }
            yield* Effect.forEach(
              // The last first: one that is built on another would leave along with it, unsaid.
              members.toReversed(),
              (id) =>
                giveBack(batch, id, { reason: "person", comment: input.comment }, input.comment),
              { discard: true },
            );
          } else {
            const at = yield* now;
            yield* store.modify((data) =>
              Effect.succeed([
                undefined,
                leaveBatch(
                  data,
                  batch.id,
                  new Map(
                    data.changes.flatMap((change) =>
                      members.includes(change.id) && change.status === "in-batch"
                        ? [[change.id, { ...change, status: "discarded" as const, updatedAt: at }]]
                        : [],
                    ),
                  ),
                ),
              ] as const),
            );
          }
          // What is left was never checked without the rest.
          yield* setBatch(batch.id, ["awaiting-yes", "blocked"], {
            status: "preparing",
            commit: null,
            problem: null,
          });
          break;
        }
        case "push-again": {
          if (batch.status !== "delivered" || batch.push !== "failed") return yield* stale();
          yield* push(batch);
          break;
        }
        case "keep-local": {
          yield* setBatch(batch.id, ["delivered"], { push: "none", pushError: null });
          break;
        }
      }
      yield* wake(batch.projectId);
    },
    delivering.withPermit,
    Effect.uninterruptible,
  );

  const changeAction: GatekeeperService["Service"]["changeAction"] = Effect.fn(
    "GatekeeperService.changeAction",
  )(function* ({ id, action }) {
    const change = (yield* store.read).changes.find((entry) => entry.id === id);
    if (change === undefined) return yield* refuse("not-found", "This change is no longer here.");
    if (action === "discard") {
      const saved = yield* setChange(id, ["queued", "returned", "blocked"], {
        status: "discarded",
        returning: null,
      });
      if (saved === null) return yield* refuse("stale", "This change moved on in the meantime.");
      yield* FiberMap.remove(returns, id);
      // Others may have waited for it.
      yield* wake(change.projectId);
      return;
    }
    if (change.status !== "blocked") {
      return yield* refuse("stale", "This change moved on in the meantime.");
    }
    const config = yield* gateOf(change.projectId);
    if (config === null) {
      return yield* refuse("not-allowed", "The gatekeeper is off in this project.");
    }
    const cwd = yield* rootOf(change.projectId);
    // The person may have fixed something in the folder themselves.
    const taken = yield* takeSnapshot(cwd, config.branch, change).pipe(Effect.mapError(broke));
    yield* setChange(id, ["blocked"], {
      ...taken,
      status: "queued",
      returns: 0,
      reason: null,
      detail: null,
    });
    yield* wake(change.projectId);
  });

  const readDiff: GatekeeperService["Service"]["readDiff"] = Effect.fn(
    "GatekeeperService.readDiff",
  )(function* (batchId) {
    const batch = (yield* store.read).batches.find(({ id }) => id === batchId);
    if (batch?.base == null || batch.commit === null) {
      return yield* refuse("not-found", "There is nothing to compare yet.");
    }
    return yield* work
      .diff({
        cwd: yield* rootOf(batch.projectId),
        from: batch.base,
        to: batch.commit,
        maxBytes: DIFF_MAX_BYTES,
      })
      .pipe(Effect.mapError(broke));
  });

  yield* forkParked(
    Effect.gen(function* () {
      const { configs, changes, batches } = yield* store.read;
      for (const batch of batches) {
        if (batch.status === "delivered" && batch.push === "wanted") yield* push(batch);
      }
      yield* Effect.forEach(
        changes.filter(({ status }) => status === "returned"),
        ({ id }) => followReturn(id),
        { discard: true },
      );
      yield* Effect.forEach(configs, ({ projectId }) => wake(projectId), { discard: true });
    }).pipe(Effect.ignoreCause({ log: true })),
  );
  // A gatekeeper that was deleted, or came back, changes who may deliver.
  yield* forkParked(
    teammates.changes.pipe(
      Stream.map(() => undefined),
      Stream.drop(1),
      Stream.buffer({ capacity: 1, strategy: "sliding" }),
      Stream.runForEach(() =>
        Effect.flatMap(store.read, ({ configs }) =>
          Effect.forEach(configs, ({ projectId }) => wake(projectId), { discard: true }),
        ),
      ),
    ),
  );

  return GatekeeperService.of({ suggest, configure, decide, changeAction, enqueue, readDiff });
});

export const layer = Layer.effect(GatekeeperService, make);
