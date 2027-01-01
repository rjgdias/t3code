import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type FactoryDiffInput, FactoryError } from "@t3tools/contracts/factory";
import {
  BLIND_REVIEW_MAX_DEFECTS,
  BLIND_REVIEW_TEXT_MAX_CHARS,
  type BlindReviewSeverity,
  isMaestroPairOver,
  type MaestroPairDecideInput,
  type MaestroPairDiscardInput,
  type MaestroPairId,
  PAIR_PROBLEMS,
  type PairReviewer,
  type PairVersion,
  type PairVote,
  type PairWriter,
} from "@t3tools/contracts/maestroPair";
import type { MaestroPlanId } from "@t3tools/contracts/maestro";
import type { Teammate, TeammateId } from "@t3tools/contracts/teammate";
import type { TeammateRequestPerson } from "@t3tools/contracts/teammateRequest";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Random from "effect/Random";
import * as Schedule from "effect/Schedule";

import * as ServerConfig from "../config.ts";
import * as CheckRunner from "../gatekeeper/CheckRunner.ts";
import * as GatekeeperStore from "../gatekeeper/GatekeeperStore.ts";
import * as WorkGit from "../gatekeeper/WorkGit.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { forkParked, withoutParentSpan } from "../serverActivation.ts";
import { replaceEntry } from "./factoryFile.ts";
import { cut } from "./maestro.logic.ts";
import {
  checksText,
  finishedVersions,
  fixMessage,
  REVIEW_REMINDER,
  reviewMessage,
  roundOutcome,
  versionOf,
  writerMessage,
} from "./pair.logic.ts";
import * as PairStore from "./PairStore.ts";
import type { StoredPair, TrialWork } from "./PairStore.ts";
import * as TeammateStore from "./TeammateStore.ts";
import * as WorkTurns from "./WorkTurns.ts";

const RESULT_MAX_CHARS = 4_000;
export const FACTORY_DIFF_MAX_BYTES = 1_000_000;

export interface BlindReviewDraft {
  readonly preferred: "A" | "B" | null;
  readonly reason: string;
  readonly defects: ReadonlyArray<{
    readonly version: "A" | "B";
    readonly file: string;
    readonly line?: number | undefined;
    readonly severity: BlindReviewSeverity;
    readonly text: string;
  }>;
}

export interface PairStart {
  readonly id: MaestroPairId;
  readonly kind: StoredPair["kind"];
  readonly planId: MaestroPlanId;
  readonly jobId: string;
  readonly title: string;
  readonly projectId: ProjectId;
  readonly projectTitle: string;
  /** The job as a teammate is sent it. */
  readonly text: string;
  /** Only what was asked for, for the reviewers. */
  readonly instruction: string;
  readonly writers: ReadonlyArray<TeammateRequestPerson>;
  readonly reviewers: ReadonlyArray<TeammateRequestPerson>;
  /** For `kind: "trial"`, where version 1 is the one with the rule. */
  readonly trial?: TrialWork;
}

/**
 * Jobs that run in a folder of their own: by two teammates who do not know of each other, with
 * two reviewers who are not told whose work they read, or by one for the gatekeeper. Each phase
 * is saved before it starts and its turns have fixed ids, so a restart goes on where it stopped.
 */
export class PairService extends Context.Service<
  PairService,
  {
    /** The same id twice is the same work. */
    readonly start: (input: PairStart) => Effect.Effect<void, FactoryError>;
    readonly stop: (id: MaestroPairId) => Effect.Effect<void, FactoryError>;
    /** For people only: no agent tool reaches these two. */
    readonly decide: (input: MaestroPairDecideInput) => Effect.Effect<void, FactoryError>;
    readonly discard: (input: MaestroPairDiscardInput) => Effect.Effect<void, FactoryError>;
    /** Takes a task of a trial away with its folders. Its commits stay under refs of their own. */
    readonly removeTrial: (id: MaestroPairId) => Effect.Effect<void, FactoryError>;
    /** Only from the conversation that was given this review, once per round. */
    readonly submitReview: (
      callerThreadId: ThreadId,
      draft: BlindReviewDraft,
    ) => Effect.Effect<void, FactoryError>;
    readonly readDiff: (
      input: Extract<FactoryDiffInput, { kind: "version" | "between" }>,
    ) => Effect.Effect<{ readonly diff: string; readonly truncated: boolean }, FactoryError>;
  }
>()("t3/teammates/PairService") {}

const refuse = (reason: FactoryError["reason"], message: string) =>
  new FactoryError({ reason, message });

const NOT_READY: Record<Extract<WorkGit.Readiness, { ok: false }>["reason"], string> = {
  "not-git": "This project is not a Git repository.",
  "no-commits": "This project has no commit yet.",
  submodules: "This project uses Git submodules, which separate copies of the work would miss.",
  lfs: "This project keeps files in Git LFS, which separate copies of the work would miss.",
};
export const notReadyText = (reason: keyof typeof NOT_READY) => NOT_READY[reason];

const errorOf = (people: ReadonlyArray<{ readonly error: string | null }>) =>
  people.find(({ error }) => error !== null)?.error ?? null;

const make = Effect.gen(function* () {
  const store = yield* PairStore.PairStore;
  const gatekeeper = yield* GatekeeperStore.GatekeeperStore;
  const teammates = yield* TeammateStore.TeammateStore;
  const projects = yield* ProjectService.ProjectService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const work = yield* WorkGit.WorkGit;
  const checks = yield* CheckRunner.CheckRunner;
  const turns = yield* WorkTurns.WorkTurns;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  // Ends with this service, before what it reads, so a shutdown leaves the pairs open.
  const drives = yield* FiberMap.make<MaestroPairId>();
  const reviewsDir = path.join(stateDir, "pair-reviews");

  const now = Effect.map(DateTime.now, DateTime.formatIso);
  const broke = (cause: { readonly message: string }) =>
    new FactoryError({ reason: "work", message: cause.message, cause });

  const find = (id: MaestroPairId) =>
    Effect.map(store.read, ({ pairs }) => pairs.find((pair) => pair.id === id));

  /** Changes a pair that is still in one of `phases`. Null when it moved on, such as by a stop. */
  const update = (
    id: MaestroPairId,
    phases: ReadonlyArray<StoredPair["phase"]>,
    change: (pair: StoredPair) => StoredPair,
  ) =>
    Effect.flatMap(now, (updatedAt) =>
      store.modify((data) => {
        const current = data.pairs.find((pair) => pair.id === id);
        if (current === undefined || !phases.includes(current.phase)) {
          return Effect.succeed([null, data] as const);
        }
        const changed = change(current);
        if (changed === current) return Effect.succeed([current, data] as const);
        const next = { ...changed, updatedAt };
        return Effect.succeed([next, replaceEntry(data, "pairs", current, next)] as const);
      }),
    );

  const withWriter = (
    pair: StoredPair,
    version: PairVersion,
    change: Partial<PairWriter>,
  ): StoredPair => ({
    ...pair,
    writers: pair.writers.map((writer) =>
      writer.version === version ? { ...writer, ...change } : writer,
    ),
  });
  const withReviewer = (
    pair: StoredPair,
    threadId: ThreadId,
    change: Partial<PairReviewer>,
  ): StoredPair => ({
    ...pair,
    reviewers: pair.reviewers.map((reviewer) =>
      reviewer.threadId === threadId ? { ...reviewer, ...change } : reviewer,
    ),
  });

  const rootOf = Effect.fn("PairService.rootOf")(function* (projectId: ProjectId) {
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

  /** The teammate as it is now, and the permission of its own conversation. */
  const participant = Effect.fn("PairService.participant")(function* (
    { trial }: StoredPair,
    id: TeammateId,
  ) {
    // Settled when the trial began, so an edit in the middle does not change one side alone.
    const settled = trial?.people.find(({ teammateId }) => teammateId === id);
    if (settled !== undefined) return { teammate: settled, runtimeMode: settled.runtimeMode };
    const teammate = (yield* teammates.list).find((candidate) => candidate.id === id);
    if (teammate === undefined) {
      return yield* refuse("not-found", "This teammate no longer exists.");
    }
    const shell = yield* threads.getThreadShell(teammate.mainThreadId).pipe(
      Effect.mapError(
        (cause) =>
          new FactoryError({
            reason: "work",
            message: "Could not read the teammate's conversation.",
            cause,
          }),
      ),
    );
    return { teammate, runtimeMode: shell?.runtimeMode ?? ("approval-required" as const) };
  });

  const writerKey = (pair: StoredPair, version: PairVersion) =>
    WorkGit.neutralName(`${pair.id}:writer:${version}`);
  const reviewKey = (pair: StoredPair, index: number, round: number) =>
    WorkGit.neutralName(`${pair.id}:review:${index}:${round}`);

  const prepare = Effect.fn("PairService.prepare")(function* (pair: StoredPair) {
    const cwd = yield* rootOf(pair.projectId);
    const ready = yield* work.readiness(cwd);
    if (!ready.ok) return yield* refuse("work", NOT_READY[ready.reason]);
    const config = (yield* gatekeeper.read).configs.find(
      ({ projectId }) => projectId === pair.projectId,
    );
    const baseCommit = pair.trial
      ? yield* work.resolve(cwd, pair.trial.base)
      : config?.enabled === true
        ? yield* work.resolve(cwd, `refs/heads/${config.branch}`)
        : ready.head;
    const folders = yield* Effect.forEach(pair.writers, ({ version }) =>
      work
        .openFolder({ cwd, key: `${pair.id}:${version}`, base: baseCommit })
        .pipe(Effect.map((folder) => ({ version, ...folder }))),
    );
    yield* update(pair.id, ["preparing"], (current) => ({
      ...current,
      phase: "writing",
      round: 1,
      baseCommit,
      folders,
      writers: current.writers.map((writer) => ({
        ...writer,
        state: "working",
        threadId: WorkTurns.threadIdFor(writerKey(current, writer.version)),
      })),
      // Known before the first message, so no tool can tell them of each other.
      blindThreads: current.writers.map(({ version }) => ({
        threadId: WorkTurns.threadIdFor(writerKey(current, version)),
        as: "writer",
      })),
    }));
  });

  const write = Effect.fn("PairService.write")(
    function* (pair: StoredPair, { version, person, threadId }: PairWriter) {
      const folder = pair.folders.find((entry) => entry.version === version)!;
      const { teammate, runtimeMode } = yield* participant(pair, person.teammateId);
      const key = writerKey(pair, version);
      const messageId =
        pair.round === 1
          ? (yield* turns.start({
              key,
              projectId: pair.projectId,
              folder: folder.path,
              title: pair.title,
              text: writerMessage({
                job: teammate.job,
                text: pair.text,
                branch: folder.branch,
              }),
              modelSelection: teammate.modelSelection,
              runtimeMode,
            })).messageId
          : yield* turns.send({
              key: `${key}:${pair.round}`,
              threadId: threadId!,
              text: fixMessage(
                pair.reviewers.flatMap(({ vote }) =>
                  (vote?.defects ?? []).filter((defect) => defect.version === version),
                ),
              ),
            });
      const ending = yield* turns.settle(threadId!, messageId);
      if (ending.outcome !== "completed") {
        return yield* refuse(
          "work",
          ending.outcome === "stopped"
            ? PAIR_PROBLEMS.stopped
            : ending.text || PAIR_PROBLEMS.failed,
        );
      }
      // Keeps the tie to the work of other jobs it merged, for those that build on this one.
      const held = yield* work.commitsBeyond(folder.path, pair.baseCommit!);
      const before = (yield* store.read).pairs.flatMap(({ id, writers }) =>
        id === pair.id || pair.kind === "trial"
          ? []
          : writers.flatMap(({ commit }) => (commit !== null && held.has(commit) ? [commit] : [])),
      );
      const taken = yield* work.snapshot({
        folder: folder.path,
        base: pair.baseCommit!,
        parents: [pair.baseCommit!, ...before],
        ref: `refs/t3/pairs/${WorkGit.neutralName(pair.id)}/${version}-${pair.round}`,
        message: null,
      });
      // Work by one can be a question answered. Of two, there has to be something to compare.
      if (taken.files === 0 && pair.kind !== "solo") {
        return yield* refuse("work", PAIR_PROBLEMS.unchanged);
      }
      yield* update(pair.id, ["writing", "fixing"], (current) =>
        withWriter(current, version, {
          state: "done",
          commit: taken.commit,
          files: taken.files,
          additions: taken.additions,
          deletions: taken.deletions,
          checks: [],
          result: cut(ending.text, RESULT_MAX_CHARS),
          error: null,
        }),
      );
    },
    (effect, pair, writer) =>
      effect.pipe(
        Effect.catch((cause) =>
          update(pair.id, ["writing", "fixing"], (current) =>
            withWriter(current, writer.version, {
              // An earlier version that was finished still stands.
              state: writer.commit === null ? "failed" : "done",
              error: cut(cause.message, 400),
            }),
          ),
        ),
      ),
  );

  const settleWriting = Effect.fn("PairService.settleWriting")(function* (pair: StoredPair) {
    yield* Effect.forEach(
      pair.writers.filter(({ state }) => state === "working"),
      (writer) => write(pair, writer),
      { concurrency: "unbounded", discard: true },
    );
    yield* update(pair.id, ["writing", "fixing"], (current) => {
      const versions = finishedVersions(current);
      if (versions.length === 0) {
        return { ...current, phase: "failed", error: current.writers[0]?.error ?? null };
      }
      if (current.kind === "trial" && versions.length < 2) {
        return { ...current, phase: "failed", error: errorOf(current.writers) };
      }
      if (current.kind === "solo") {
        return { ...current, phase: "chosen", chosen: versions[0]!, chosenBy: "only" };
      }
      if (
        current.phase === "fixing" &&
        current.writers.some(({ version, error }) => version === current.chosen && error !== null)
      ) {
        return { ...current, phase: "needs-person", question: "not-corrected", chosen: null };
      }
      return { ...current, phase: "checking", chosen: null };
    });
  });

  const check = Effect.fn("PairService.check")(function* (pair: StoredPair) {
    const config = (yield* gatekeeper.read).configs.find(
      ({ projectId }) => projectId === pair.projectId,
    );
    for (const writer of pair.writers) {
      if (writer.commit === null || writer.checks.length > 0 || !config?.checks.length) continue;
      const folder = pair.folders.find(({ version }) => version === writer.version)!.path;
      const results = yield* checks.run({
        folder,
        prepare: config.prepare,
        checks: config.checks,
        priority: pair.kind === "trial" ? "background" : "delivery",
      });
      const cleaned = results.map((result) => ({
        ...result,
        output: CheckRunner.scrubPaths(result.output, [folder, path.basename(folder)]),
      }));
      yield* update(pair.id, ["checking"], (current) =>
        withWriter(current, writer.version, { checks: cleaned }),
      );
    }
    const letters = yield* Effect.forEach(pair.reviewers, () => Random.nextBoolean);
    yield* update(pair.id, ["checking"], (current) => {
      const versions = finishedVersions(current);
      const reviews = current.reviewers.map((_, index) => ({
        threadId: WorkTurns.threadIdFor(reviewKey(current, index, current.round)),
        round: current.round,
        letterA:
          versions.length === 1 ? versions[0]! : letters[index] ? (1 as const) : (2 as const),
        letters: versions.length === 1 ? (["A"] as const) : (["A", "B"] as const),
        folder: path.join(reviewsDir, reviewKey(current, index, current.round)),
        reminded: false,
      }));
      return {
        ...current,
        phase: "reviewing",
        reviews,
        reviewers: current.reviewers.map((reviewer, index) => ({
          ...reviewer,
          threadId: reviews[index]!.threadId,
          state: "working",
          vote: null,
          error: null,
        })),
        blindThreads: [
          ...current.blindThreads,
          ...reviews.map(({ threadId }) => ({ threadId, as: "reviewer" as const })),
        ],
      };
    });
  });

  const openReviewFolder = Effect.fn("PairService.openReviewFolder")(function* (
    pair: StoredPair,
    review: StoredPair["reviews"][number],
  ) {
    const done = path.join(review.folder, ".git", "refs", "heads", "review");
    if (yield* fileSystem.exists(done)) return;
    const cwd = yield* rootOf(pair.projectId);
    // Half a folder from before a restart. It is this service's own.
    yield* fileSystem.remove(review.folder, { recursive: true, force: true });
    yield* work.exportTree(cwd, pair.baseCommit!, path.join(review.folder, "base"));
    for (const letter of review.letters) {
      const writer = pair.writers.find(
        ({ version }) => version === versionOf(review.letterA, letter),
      )!;
      yield* work.exportTree(cwd, writer.commit!, path.join(review.folder, letter));
      const { diff } = yield* work.diff({
        cwd,
        from: pair.baseCommit!,
        to: writer.commit!,
        maxBytes: FACTORY_DIFF_MAX_BYTES,
      });
      yield* fileSystem.writeFileString(path.join(review.folder, `${letter}.diff`), diff);
      yield* fileSystem.writeFileString(
        path.join(review.folder, `${letter}.checks.txt`),
        checksText(writer.checks),
      );
    }
    yield* work.startRepository(review.folder);
  });

  const review = Effect.fn("PairService.review")(
    function* (pair: StoredPair, index: number) {
      const assigned = pair.reviews[index]!;
      const { person } = pair.reviewers[index]!;
      const { teammate, runtimeMode } = yield* participant(pair, person.teammateId);
      const key = reviewKey(pair, index, pair.round);
      yield* openReviewFolder(pair, assigned);
      const { messageId } = yield* turns.start({
        key,
        projectId: pair.projectId,
        folder: assigned.folder,
        title: `Review: ${pair.title}`,
        text: reviewMessage({
          title: pair.title,
          instruction: pair.instruction,
          job: teammate.job,
          versions: assigned.letters.map((letter) => ({
            letter,
            checks: pair.writers.find(
              ({ version }) => version === versionOf(assigned.letterA, letter),
            )!.checks,
          })),
        }),
        modelSelection: teammate.modelSelection,
        runtimeMode,
      });
      const voted = Effect.map(
        find(pair.id),
        (current) => current?.reviewers[index]?.vote !== null || current.phase !== "reviewing",
      );
      const first = yield* turns.settle(assigned.threadId, messageId);
      if (yield* voted) return;
      if (first.outcome === "completed") {
        yield* turns.settle(
          assigned.threadId,
          yield* turns.send({
            key: `${key}:remind`,
            threadId: assigned.threadId,
            text: REVIEW_REMINDER,
          }),
        );
        if (yield* voted) return;
      }
      return yield* refuse(
        "work",
        first.outcome === "failed" ? first.text || PAIR_PROBLEMS.failed : PAIR_PROBLEMS.unanswered,
      );
    },
    (effect, pair, index) =>
      effect.pipe(
        Effect.match({
          onSuccess: () => ({ state: "done" as const, error: null }),
          onFailure: (cause) => ({ state: "failed" as const, error: cut(cause.message, 400) }),
        }),
        Effect.flatMap((change) =>
          update(pair.id, ["reviewing"], (current) =>
            withReviewer(current, pair.reviews[index]!.threadId, change),
          ),
        ),
      ),
  );

  const settleReview = Effect.fn("PairService.settleReview")(function* (pair: StoredPair) {
    yield* Effect.forEach(
      pair.reviewers.flatMap(({ state }, index) => (state === "working" ? [index] : [])),
      (index) => review(pair, index),
      { concurrency: "unbounded", discard: true },
    );
    yield* update(pair.id, ["reviewing"], (current) => {
      if (current.kind === "trial") {
        const votes = current.reviewers.map(({ vote }) => vote?.preferred ?? null);
        if (votes.length < 2 || votes.includes(null)) {
          return { ...current, phase: "failed", error: errorOf(current.reviewers) };
        }
        // Without a winner it is a tie. Nothing is corrected: that would be another task.
        return votes[0] === votes[1]
          ? { ...current, phase: "chosen", chosen: votes[0]!, chosenBy: "reviewers" }
          : { ...current, phase: "chosen" };
      }
      const outcome = roundOutcome(current);
      switch (outcome.next) {
        case "chosen":
          return {
            ...current,
            phase: "chosen",
            chosen: outcome.version,
            chosenBy: outcome.by,
          };
        case "needs-person":
          return { ...current, phase: "needs-person", question: outcome.question };
        case "fixing":
          return {
            ...withWriter(current, outcome.version, { state: "working", error: null }),
            phase: "fixing",
            round: current.round + 1,
            // Whose version is fixed. It is no choice yet: `chosenBy` stays empty.
            chosen: outcome.version,
          };
      }
    });
  });

  /** The reviewers' folders are copies of this service's own, and big. */
  const sweep = Effect.fn("PairService.sweep")(function* (pair: StoredPair) {
    yield* Effect.forEach(
      pair.reviewers.flatMap((_, index) =>
        Array.from({ length: pair.round }, (__, round) =>
          path.join(reviewsDir, reviewKey(pair, index, round + 1)),
        ),
      ),
      (folder) =>
        fileSystem.remove(folder, { recursive: true, force: true }).pipe(
          // Windows keeps a folder that something still has open. The next start tries again.
          Effect.ignore,
        ),
      { discard: true },
    );
  });

  const driveOnce = Effect.fn("PairService.drive")(function* (id: MaestroPairId) {
    while (true) {
      const pair = yield* find(id);
      if (pair === undefined || pair.phase === "needs-person") return;
      if (isMaestroPairOver(pair)) {
        yield* sweep(pair);
        return;
      }
      switch (pair.phase) {
        case "preparing":
          yield* prepare(pair);
          break;
        case "writing":
        case "fixing":
          yield* settleWriting(pair);
          break;
        case "checking":
          yield* check(pair);
          break;
        case "reviewing":
          yield* settleReview(pair);
          break;
      }
    }
  });

  const drive = (id: MaestroPairId) =>
    driveOnce(id).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : Effect.logWarning("A job in its own folder could not go on", { cause }).pipe(
              Effect.andThen(
                update(id, ["preparing", "writing", "checking", "reviewing", "fixing"], (pair) => ({
                  ...pair,
                  phase: "failed",
                  error: cut(
                    Cause.findErrorOption(cause).pipe(
                      Option.match({
                        onNone: () => PAIR_PROBLEMS.unknown,
                        onSome: ({ message }) => message,
                      }),
                    ),
                    400,
                  ),
                })),
              ),
            ),
      ),
      Effect.ignoreCause({ log: true }),
      withoutParentSpan,
      (effect) => FiberMap.run(drives, id, effect, { onlyIfMissing: true }),
      Effect.asVoid,
    );

  const start: PairService["Service"]["start"] = Effect.fn("PairService.start")(function* (input) {
    const at = yield* now;
    yield* store.modify((data) => {
      if (data.pairs.some(({ id }) => id === input.id)) {
        return Effect.succeed([undefined, data] as const);
      }
      const made: StoredPair = {
        id: input.id,
        kind: input.kind,
        planId: input.planId,
        jobId: input.jobId,
        title: input.title,
        projectId: input.projectId,
        projectTitle: input.projectTitle,
        phase: "preparing",
        round: 1,
        writers: input.writers.map((person, index) => ({
          version: index === 0 ? 1 : 2,
          person,
          threadId: null,
          state: "waiting",
          commit: null,
          files: 0,
          additions: 0,
          deletions: 0,
          checks: [],
          result: null,
          error: null,
        })),
        reviewers: input.reviewers.map((person) => ({
          person,
          threadId: null,
          state: "waiting",
          vote: null,
          error: null,
        })),
        chosen: null,
        chosenBy: null,
        question: null,
        error: null,
        createdAt: at,
        updatedAt: at,
        text: input.text,
        instruction: input.instruction,
        baseCommit: null,
        folders: [],
        reviews: [],
        blindThreads: [],
        ...(input.trial === undefined ? {} : { trial: input.trial }),
      };
      return Effect.succeed([undefined, { ...data, pairs: [...data.pairs, made] }] as const);
    });
    yield* drive(input.id);
  });

  const stop: PairService["Service"]["stop"] = Effect.fn("PairService.stop")(function* (id) {
    const stopped = yield* update(
      id,
      ["preparing", "writing", "checking", "reviewing", "fixing", "needs-person"],
      (pair) => ({ ...pair, phase: "stopped", chosen: null }),
    );
    if (stopped === null) return;
    // Also ends the check that runs. The turns are agents of their own and are stopped by name.
    yield* FiberMap.remove(drives, id);
    yield* Effect.forEach(
      [...stopped.writers, ...stopped.reviewers].flatMap(({ threadId, state }) =>
        threadId !== null && state === "working" ? [threadId] : [],
      ),
      turns.interrupt,
      { discard: true },
    );
    yield* sweep(stopped);
  }, Effect.uninterruptible);

  const decide: PairService["Service"]["decide"] = Effect.fn("PairService.decide")(function* ({
    id,
    version,
  }) {
    const pair = yield* find(id);
    if (pair === undefined) return yield* refuse("not-found", "This job is no longer here.");
    if (pair.phase !== "needs-person") {
      return yield* refuse("stale", "This choice was already made.");
    }
    if (version !== null && !finishedVersions(pair).includes(version)) {
      return yield* refuse("invalid", "This version was never finished.");
    }
    const decided = yield* update(id, ["needs-person"], (current) =>
      version === null
        ? { ...current, phase: "stopped", chosen: null }
        : { ...current, phase: "chosen", chosen: version, chosenBy: "person" },
    );
    if (decided !== null) yield* sweep(decided);
  });

  /** The agent takes a moment to leave the folder it worked in. */
  const removeVersion = Effect.fn("PairService.removeVersion")(function* (
    cwd: string,
    pair: StoredPair,
    folder: StoredPair["folders"][number],
  ) {
    const threadId = pair.writers.find(({ version }) => version === folder.version)?.threadId;
    if (threadId != null) yield* turns.release(threadId);
    yield* work
      .removeFolder(cwd, folder.path)
      .pipe(Effect.retry({ times: 5, schedule: Schedule.spaced("1 second") }));
  });

  const discard: PairService["Service"]["discard"] = Effect.fn("PairService.discard")(function* ({
    id,
    version,
  }) {
    const pair = yield* find(id);
    const folder = pair?.folders.find((entry) => entry.version === version);
    if (pair === undefined || folder === undefined) {
      return yield* refuse("not-found", "This version is no longer here.");
    }
    if (pair.kind === "trial" || !isMaestroPairOver(pair) || pair.chosen === version) {
      return yield* refuse("not-allowed", "This version is still in use.");
    }
    const cwd = yield* rootOf(pair.projectId);
    if (yield* fileSystem.exists(folder.path).pipe(Effect.orElseSucceed(() => false))) {
      // What the folder held stays in a commit of its own, also what came after the review.
      yield* work
        .snapshot({
          folder: folder.path,
          base: pair.baseCommit!,
          ref: `refs/t3/pairs/${WorkGit.neutralName(pair.id)}/${version}-discarded`,
          message: null,
        })
        .pipe(Effect.mapError(broke));
      yield* removeVersion(cwd, pair, folder).pipe(
        Effect.mapError(
          (cause) =>
            new FactoryError({
              reason: "work",
              message:
                "The folder could not be removed. Something may still have a file in it open. Close it and try again.",
              cause,
            }),
        ),
      );
    }
    yield* update(id, ["chosen", "failed", "stopped"], (current) =>
      withWriter(current, version, { discarded: true }),
    );
  });

  const removeTrial: PairService["Service"]["removeTrial"] = Effect.fn("PairService.removeTrial")(
    function* (id) {
      if ((yield* find(id))?.kind !== "trial") return;
      yield* stop(id);
      const pair = yield* find(id);
      if (pair === undefined) return;
      yield* sweep(pair);
      const cwd = yield* rootOf(pair.projectId);
      for (const folder of pair.folders) {
        if (yield* fileSystem.exists(folder.path).pipe(Effect.orElseSucceed(() => true))) {
          yield* removeVersion(cwd, pair, folder).pipe(Effect.mapError(broke));
        }
      }
      yield* store.modify((data) =>
        Effect.succeed([
          undefined,
          { ...data, pairs: data.pairs.filter((entry) => entry.id !== id) },
        ] as const),
      );
    },
  );

  const submitReview: PairService["Service"]["submitReview"] = Effect.fn(
    "PairService.submitReview",
  )(function* (callerThreadId, draft) {
    const pair = (yield* store.read).pairs.find(
      (candidate) =>
        candidate.phase === "reviewing" &&
        candidate.reviews.some(({ threadId }) => threadId === callerThreadId),
    );
    const index = pair?.reviews.findIndex(({ threadId }) => threadId === callerThreadId) ?? -1;
    const assigned = pair?.reviews[index];
    if (pair === undefined || assigned === undefined) {
      return yield* refuse("not-allowed", "This conversation has no review to give.");
    }
    if (pair.reviewers[index]!.vote !== null) {
      return yield* refuse("not-allowed", "Your review already arrived. End your turn.");
    }
    if (assigned.letters.length === 2 && draft.preferred === null) {
      return yield* refuse("invalid", "Say which version you prefer: A or B.");
    }
    if (draft.defects.length > BLIND_REVIEW_MAX_DEFECTS) {
      return yield* refuse(
        "invalid",
        `Give at most ${BLIND_REVIEW_MAX_DEFECTS} defects, the most severe first.`,
      );
    }
    const cwd = yield* rootOf(pair.projectId);
    const defects = yield* Effect.forEach(
      draft.defects,
      Effect.fnUntraced(function* (defect) {
        if (!assigned.letters.some((letter) => letter === defect.version)) {
          return yield* refuse("invalid", `There is no version ${defect.version} here.`);
        }
        const version = versionOf(assigned.letterA, defect.version);
        const { commit } = pair.writers.find((writer) => writer.version === version)!;
        const file = defect.file
          .trim()
          .replaceAll("\\", "/")
          .replace(/^\.\//, "")
          .replace(new RegExp(`^${defect.version}/`), "");
        if (!(yield* work.fileExists(cwd, commit!, file))) {
          return yield* refuse(
            "invalid",
            `Version ${defect.version} has no file "${file}". Give the path inside the version's folder.`,
          );
        }
        return {
          version,
          file,
          line: defect.line ?? null,
          severity: defect.severity,
          text: cut(defect.text.trim(), BLIND_REVIEW_TEXT_MAX_CHARS),
        };
      }),
    );
    const vote: PairVote = {
      preferred:
        draft.preferred === null || assigned.letters.length === 1
          ? null
          : versionOf(assigned.letterA, draft.preferred),
      letterA: assigned.letterA,
      reason: cut(draft.reason.trim(), BLIND_REVIEW_TEXT_MAX_CHARS),
      defects,
    };
    const saved = yield* update(pair.id, ["reviewing"], (current) =>
      withReviewer(current, callerThreadId, { vote }),
    );
    if (saved === null) return yield* refuse("not-allowed", "This review is over.");
  });

  const readDiff: PairService["Service"]["readDiff"] = Effect.fn("PairService.readDiff")(
    function* (input) {
      const pair = yield* find(input.pairId);
      const commitOf = (version: PairVersion) =>
        pair?.writers.find((writer) => writer.version === version)?.commit ?? null;
      const from = input.kind === "between" ? commitOf(1) : (pair?.baseCommit ?? null);
      const to = commitOf(input.kind === "between" ? 2 : input.version);
      if (pair === undefined || from === null || to === null) {
        return yield* refuse("not-found", "This version is no longer here.");
      }
      return yield* work
        .diff({ cwd: yield* rootOf(pair.projectId), from, to, maxBytes: FACTORY_DIFF_MAX_BYTES })
        .pipe(Effect.mapError(broke));
    },
  );

  yield* forkParked(
    Effect.flatMap(store.read, ({ pairs }) =>
      Effect.forEach(
        pairs.filter(({ phase }) => phase !== "needs-person"),
        ({ id }) => drive(id),
        { discard: true },
      ),
    ),
  );

  return PairService.of({ start, stop, decide, discard, removeTrial, submitReview, readDiff });
});

export const layer = Layer.effect(PairService, make);

export const personOf = (teammate: Teammate): TeammateRequestPerson => ({
  teammateId: teammate.id,
  name: teammate.name,
  face: teammate.face,
  color: teammate.color,
});
