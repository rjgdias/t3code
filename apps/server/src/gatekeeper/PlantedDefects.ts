import { CommandId, MessageId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import { type FactoryDiffInput, FactoryError } from "@t3tools/contracts/factory";
import type { GatekeeperCheck, GatekeeperConfig } from "@t3tools/contracts/gatekeeper";
import { isMaestro } from "@t3tools/contracts/maestro";
import {
  isPlantedRunOver,
  PLANTED_COVER_MESSAGE_PREFIX,
  PLANTED_COVER_SUMMARY,
  PLANTED_DEFECTS_MAX,
  PLANTED_RUN_MAX_MINUTES,
  type PlantedActInput,
  type PlantedDefect,
  type PlantedRun,
  type PlantedRunId,
} from "@t3tools/contracts/plantedDefects";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { forkParked, withoutParentSpan } from "../serverActivation.ts";
import { replaceEntry } from "../teammates/factoryFile.ts";
import { cut } from "../teammates/maestro.logic.ts";
import * as TeammateStore from "../teammates/TeammateStore.ts";
import * as CheckRunner from "./CheckRunner.ts";
import { commandFiles, failureOutput, recordChecks } from "./gatekeeper.logic.ts";
import * as GatekeeperStore from "./GatekeeperStore.ts";
import {
  type Candidate,
  candidatesIn,
  choose,
  coverMessage,
  patchOf,
  placeOf,
  plant,
  skippedLanguages,
} from "./plantedDefects.logic.ts";
import * as PlantedDefectsStore from "./PlantedDefectsStore.ts";
import * as WorkGit from "./WorkGit.ts";

const PROBLEM_MAX_CHARS = 2_000;
const RECENT_DELIVERIES = 3;
const RECENT_COMMITS = 20;
/** Enough to choose five from, without reading a whole repository. */
const FILES_READ = 80;
const MINUTE_MS = 60_000;

const refuse = (reason: FactoryError["reason"], message: string) =>
  new FactoryError({ reason, message });

/**
 * Tries whether a project's checks notice an error: puts small ones, one at a time, in a folder
 * of its own and counts those that are caught. It makes no commit, branch or ref, and no service
 * that delivers work is ever given this folder, so a planted error cannot get out of it.
 */
export class PlantedDefects extends Context.Service<
  PlantedDefects,
  {
    /** For people only: no agent tool reaches it. */
    readonly act: (input: PlantedActInput) => Effect.Effect<void, FactoryError>;
    readonly readDiff: (
      input: Extract<FactoryDiffInput, { kind: "planted" }>,
    ) => Effect.Effect<{ readonly diff: string; readonly truncated: boolean }, FactoryError>;
  }
>()("t3/gatekeeper/PlantedDefects") {}

const make = Effect.gen(function* () {
  const store = yield* PlantedDefectsStore.PlantedDefectsStore;
  const gatekeeper = yield* GatekeeperStore.GatekeeperStore;
  const teammates = yield* TeammateStore.TeammateStore;
  const projects = yield* ProjectService.ProjectService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const work = yield* WorkGit.WorkGit;
  const checks = yield* CheckRunner.CheckRunner;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  // Ends with this service, before what it reads, so a shutdown leaves the run open to be seen.
  const running = yield* FiberMap.make<PlantedRunId>();
  /** A try that was just stopped removes its folder before the next one makes it again. */
  const folders = yield* Semaphore.make(1);
  const plantedDir = path.join(stateDir, "planted");
  /** The only folders this service writes to or removes. */
  const folderFor = (projectId: ProjectId) => path.join(plantedDir, WorkGit.neutralName(projectId));

  const now = Effect.map(DateTime.now, DateTime.formatIso);
  const broke = (cause: { readonly message: string }) =>
    new FactoryError({ reason: "work", message: cause.message, cause });

  const projectOf = Effect.fn("PlantedDefects.projectOf")(function* (projectId: ProjectId) {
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

  const find = (id: PlantedRunId) =>
    Effect.flatMap(store.read, ({ plantedRuns }) => {
      const run = plantedRuns.find((entry) => entry.id === id);
      return run === undefined
        ? Effect.fail(refuse("not-found", "This try is no longer here."))
        : Effect.succeed(run);
    });

  const update = (
    id: PlantedRunId,
    test: (run: PlantedRun) => boolean,
    change: (run: PlantedRun, at: string) => Partial<PlantedRun>,
  ) =>
    Effect.flatMap(now, (at) =>
      store.modify((data) => {
        const current = data.plantedRuns.find((run) => run.id === id);
        if (current === undefined || !test(current)) return Effect.succeed([null, data] as const);
        const next = { ...current, ...change(current, at), updatedAt: at };
        return Effect.succeed([next, replaceEntry(data, "plantedRuns", current, next)] as const);
      }),
    );
  const isOpen = (run: PlantedRun) => !isPlantedRunOver(run);
  /** Null once it was stopped: nothing that still runs changes it after that. */
  const whileOpen = (id: PlantedRunId, change: (run: PlantedRun) => Partial<PlantedRun>) =>
    update(id, isOpen, change);
  const setDefect = (id: PlantedRunId, defectId: string, change: Partial<PlantedDefect>) =>
    whileOpen(id, ({ defects }) => ({
      defects: defects.map((defect) =>
        defect.id === defectId ? { ...defect, ...change } : defect,
      ),
    }));
  const finish = (
    id: PlantedRunId,
    status: PlantedRun["status"],
    change: Partial<PlantedRun> = {},
  ) =>
    update(id, isOpen, ({ defects }, at) => ({
      status,
      queued: false,
      endedAt: at,
      // The one at work was never decided.
      defects: defects.map((defect) =>
        defect.outcome === "running" ? { ...defect, outcome: "waiting" as const } : defect,
      ),
      ...change,
    }));

  /** Where an error fits: first what was delivered lately, then what the last commits changed. */
  const pick = Effect.fn("PlantedDefects.pick")(function* (
    run: PlantedRun,
    config: GatekeeperConfig,
    at: { readonly cwd: string; readonly folder: string; readonly base: string },
  ) {
    const { cwd, folder, base } = at;
    const data = yield* gatekeeper.read;
    const starts = data.deliveries
      .filter(({ projectId, branch }) => projectId === run.projectId && branch === run.branch)
      .slice(-RECENT_DELIVERIES)
      .flatMap(({ id }) => data.batches.find((batch) => batch.id === id)?.base ?? []);
    const delivered =
      starts[0] !== undefined && (yield* work.contains(cwd, base, starts[0]))
        ? yield* work.changedLines(cwd, starts[0], base)
        : new Map<string, ReadonlySet<number>>();
    const commits = yield* work.history(cwd, base, RECENT_COMMITS + 1);
    const recent = yield* work.changedLines(
      cwd,
      commits[RECENT_COMMITS] ?? WorkGit.EMPTY_TREE,
      base,
    );
    const names = [...new Set([...delivered.keys(), ...recent.keys()])];
    const usable = names.filter((file) => placeOf(file) === "code");
    // An error there would change which commands run, and not what they look at.
    const left = new Set([
      ...commandFiles(usable, config),
      ...(yield* work.notWritten(folder, usable.slice(0, 2_000))),
    ]);
    const files = usable.slice(0, 2_000).filter((file) => !left.has(file));
    const sources = new Map<string, string | null>();
    let chosen: ReadonlyArray<Candidate> = [];
    for (const stage of [
      delivered,
      recent,
      new Map([...recent.keys()].map((file) => [file, null])),
    ] as ReadonlyArray<ReadonlyMap<string, ReadonlySet<number> | null>>) {
      if (chosen.length >= PLANTED_DEFECTS_MAX) break;
      const candidates: Array<Candidate> = [];
      const some = files
        .filter((file) => stage.has(file))
        .toSorted((left, right) =>
          WorkGit.neutralName(`${run.id}\0${left}`).localeCompare(
            WorkGit.neutralName(`${run.id}\0${right}`),
          ),
        )
        .slice(0, FILES_READ);
      for (const file of some) {
        if (!sources.has(file)) sources.set(file, yield* work.readFile(cwd, base, file));
        const source = sources.get(file);
        if (source != null) candidates.push(...candidatesIn(file, source, stage.get(file) ?? null));
      }
      chosen = choose(chosen, candidates, run.id);
    }
    return { chosen, skipped: skippedLanguages(names) };
  });

  /** Puts one error in the folder for as long as `use` runs, and takes it out whatever happens. */
  const withPlanted = Effect.fn("PlantedDefects.withPlanted")(function* <A, E>(
    folder: string,
    defect: PlantedDefect,
    use: Effect.Effect<A, E>,
  ) {
    const file = path.join(folder, ...defect.file.split("/"));
    const [real, root] = yield* Effect.all([
      fileSystem.realPath(file),
      fileSystem.realPath(folder),
    ]).pipe(Effect.mapError(broke));
    // A link in the project could lead out of the copy.
    if (path.relative(root, real) !== path.join(...defect.file.split("/"))) return null;
    const source = yield* fileSystem.readFileString(file).pipe(Effect.mapError(broke));
    const broken = plant(source, defect);
    if (broken === null) return null;
    return yield* fileSystem
      .writeFileString(file, broken)
      .pipe(
        Effect.mapError(broke),
        Effect.andThen(use),
        Effect.ensuring(fileSystem.writeFileString(file, source).pipe(Effect.ignore)),
      );
  });

  const execute = Effect.fn("PlantedDefects.execute")(function* (
    run: PlantedRun,
    config: GatekeeperConfig,
  ) {
    const { id } = run;
    const { workspaceRoot: cwd } = yield* projectOf(run.projectId);
    const folder = folderFor(run.projectId);
    const base = yield* work.resolve(cwd, `refs/heads/${run.branch}`);
    yield* whileOpen(id, () => ({ base }));
    yield* fileSystem.makeDirectory(plantedDir, { recursive: true });
    yield* work.integration({ cwd, folder, commit: base });
    const { chosen, skipped } = yield* pick(run, config, { cwd, folder, base });
    if (chosen.length === 0) {
      yield* finish(id, "nothing-to-plant", { skippedLanguages: skipped });
      return;
    }
    const defects = chosen.map((candidate, index): PlantedDefect => ({
      ...candidate,
      id: `${index + 1}`,
      outcome: "waiting",
      caughtBy: null,
      coverRequestedAt: null,
    }));

    let leftMs = PLANTED_RUN_MAX_MINUTES * MINUTE_MS;
    const runChecks = Effect.fnUntraced(function* (prepare: GatekeeperCheck | null) {
      const limit = (check: GatekeeperCheck): GatekeeperCheck => ({
        ...check,
        minutes: Math.min(check.minutes, leftMs / MINUTE_MS),
      });
      let at = yield* now;
      yield* whileOpen(id, () => ({ queued: true }));
      const results = yield* checks.run({
        folder,
        prepare: prepare && limit(prepare),
        checks: config.checks.map(limit),
        priority: "background",
        onStart: now.pipe(
          Effect.tap((started) =>
            Effect.sync(() => {
              at = started;
            }),
          ),
          Effect.andThen(whileOpen(id, () => ({ queued: false }))),
          Effect.ignore({ log: true }),
        ),
      });
      leftMs -= results.reduce((sum, { durationMs }) => sum + durationMs, 0);
      return {
        at,
        results: results.map((result) => ({
          ...result,
          output: CheckRunner.scrubPaths(result.output, [folder]),
        })),
      };
    });

    yield* whileOpen(id, () => ({ status: "checking-base", skippedLanguages: skipped }));
    const alone = yield* runChecks(config.prepare);
    yield* gatekeeper.modify((data) =>
      Effect.succeed([
        undefined,
        recordChecks(data, run.projectId, alone.results, { at: alone.at, source: "planted-base" }),
      ] as const),
    );
    if (!CheckRunner.allPassed(alone.results)) {
      yield* finish(id, leftMs < 1_000 ? "time-limit" : "base-fails", {
        problem: cut(failureOutput(alone.results), PROBLEM_MAX_CHARS),
      });
      return;
    }
    yield* whileOpen(id, () => ({ status: "planting", defects }));
    for (const defect of defects) {
      if (leftMs < 1_000) {
        yield* finish(id, "time-limit");
        return;
      }
      yield* setDefect(id, defect.id, { outcome: "running" });
      yield* work.integration({ cwd, folder, commit: base });
      const tried = yield* withPlanted(folder, defect, runChecks(null));
      const failed = tried?.results.find(({ outcome }) => outcome !== "passed");
      const isCaught = failed?.outcome === "failed" && failed.brokeDown !== true;
      yield* setDefect(
        id,
        defect.id,
        isCaught
          ? { outcome: "caught", caughtBy: failed.command }
          : { outcome: tried === null || failed !== undefined ? "inconclusive" : "missed" },
      );
    }
    yield* finish(id, leftMs < 1_000 ? "time-limit" : "done");
  });

  /** Removes the copy. Something may still hold a file of it, above all on Windows. */
  const clean = Effect.fn("PlantedDefects.clean")(function* (run: PlantedRun) {
    const folder = folderFor(run.projectId);
    const exists = fileSystem.exists(folder).pipe(Effect.orElseSucceed(() => true));
    const removed = yield* Effect.gen(function* () {
      if (!(yield* exists)) return;
      const { workspaceRoot } = yield* projectOf(run.projectId);
      yield* work.removeFolder(workspaceRoot, folder);
    }).pipe(
      // Git may not know the folder any more, as when the project was removed.
      Effect.catch(() => fileSystem.remove(folder, { recursive: true, force: true })),
      Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 6 }),
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    yield* update(
      run.id,
      ({ leftover }) => leftover === removed,
      () => ({ leftover: !removed }),
    );
  });

  const drive = (run: PlantedRun, config: GatekeeperConfig) =>
    execute(run, config).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : finish(run.id, "failed", {
              problem: cut(
                Option.match(Cause.findErrorOption(cause), {
                  onNone: () => "This try could not go on.",
                  onSome: ({ message }) => message,
                }),
                PROBLEM_MAX_CHARS,
              ),
            }),
      ),
      // Still open means that the server ends. The next one says so and removes the folder.
      Effect.ensuring(
        Effect.flatMap(store.read, ({ plantedRuns }) =>
          plantedRuns.some(({ id, status }) => id === run.id && isPlantedRunOver({ status }))
            ? clean(run)
            : Effect.void,
        ).pipe(Effect.ignore({ log: true })),
      ),
      folders.withPermit,
      Effect.ignoreCause({ log: true }),
      withoutParentSpan,
      (effect) => FiberMap.run(running, run.id, effect, { onlyIfMissing: true }),
      Effect.asVoid,
    );

  const start = Effect.fn("PlantedDefects.start")(function* (
    id: PlantedRunId,
    projectId: ProjectId,
  ) {
    const project = yield* projectOf(projectId);
    const config = (yield* gatekeeper.read).configs.find((one) => one.projectId === projectId);
    if (config === undefined || config.checks.length === 0) {
      return yield* refuse("invalid", "This project has no check yet. Set one up first.");
    }
    const ready = yield* work.readiness(project.workspaceRoot);
    if (!ready.ok) {
      return yield* refuse(
        "invalid",
        "This needs a Git project with at least one commit, without submodules or Git LFS.",
      );
    }
    const at = yield* now;
    const made = yield* store.modify(
      Effect.fnUntraced(function* (data: PlantedDefectsStore.PlantedDefectsData) {
        if (data.plantedRuns.some((run) => run.id === id)) return [null, data] as const;
        if (data.plantedRuns.some(isOpen)) {
          return yield* refuse("not-allowed", "Another try already runs. Wait for it or stop it.");
        }
        const run: PlantedRun = {
          id,
          projectId,
          projectTitle: project.title,
          branch: config.branch,
          base: null,
          status: "preparing",
          queued: false,
          defects: [],
          skippedLanguages: [],
          problem: null,
          leftover: false,
          dismissedAt: null,
          createdAt: at,
          updatedAt: at,
          endedAt: null,
        };
        return [run, { ...data, plantedRuns: [...data.plantedRuns, run] }] as const;
      }),
    );
    if (made !== null) yield* drive(made, config);
  });

  const stop = Effect.fn("PlantedDefects.stop")(function* (id: PlantedRunId) {
    yield* find(id);
    yield* finish(id, "stopped");
    // Also ends the command that runs, and then removes the folder.
    yield* FiberMap.remove(running, id);
  });

  const cover = Effect.fn("PlantedDefects.cover")(function* (
    id: PlantedRunId,
    defectIds: ReadonlyArray<string>,
  ) {
    const run = yield* find(id);
    const missed = run.defects.filter(
      (defect) =>
        defectIds.includes(defect.id) &&
        defect.outcome === "missed" &&
        defect.coverRequestedAt === null,
    );
    if (missed.length === 0) return;
    const maestro = (yield* teammates.list).find(isMaestro);
    if (maestro === undefined) {
      return yield* refuse("not-allowed", "There is no Maestro here to ask.");
    }
    // The same request twice, as after a lost answer, is one message.
    const key = WorkGit.neutralName(`${id}:${missed.map((defect) => defect.id).join(",")}`);
    yield* threads
      .dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`planted-cover:${key}`),
        threadId: maestro.mainThreadId,
        messageId: MessageId.make(`${PLANTED_COVER_MESSAGE_PREFIX}${key}`),
        text: coverMessage(run, missed),
        attachments: [],
        notification: {
          source: { kind: "system" },
          outcome: "updated",
          summary: PLANTED_COVER_SUMMARY,
        },
        dispatchMode: { type: "queue_after_active" },
        // Never as the user: the Maestro could then start the work without their yes to the plan.
        createdBy: "agent",
        creationSource: "server",
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new FactoryError({
              reason: "work",
              message: "The message to the Maestro could not be sent.",
              cause,
            }),
        ),
      );
    yield* update(
      id,
      () => true,
      ({ defects }, at) => ({
        defects: defects.map((defect) =>
          missed.some((one) => one.id === defect.id) ? { ...defect, coverRequestedAt: at } : defect,
        ),
      }),
    );
  });

  const act: PlantedDefects["Service"]["act"] = Effect.fn("PlantedDefects.act")(function* (input) {
    switch (input.action) {
      case "start":
        return yield* start(input.id, input.projectId);
      case "stop":
        return yield* stop(input.id);
      case "cover":
        return yield* cover(input.id, input.defectIds);
      case "dismiss": {
        yield* find(input.id);
        yield* update(
          input.id,
          (run) => isPlantedRunOver(run) && run.dismissedAt === null,
          (_run, at) => ({ dismissedAt: at }),
        );
      }
    }
  }, Effect.uninterruptible);

  const readDiff: PlantedDefects["Service"]["readDiff"] = Effect.fn("PlantedDefects.readDiff")(
    function* ({ runId, defectId }) {
      const run = yield* find(runId);
      const defect = run.defects.find(({ id }) => id === defectId);
      if (defect === undefined || run.base === null) {
        return yield* refuse("not-found", "There is nothing to compare.");
      }
      const { workspaceRoot } = yield* projectOf(run.projectId);
      const source = yield* work
        .readFile(workspaceRoot, run.base, defect.file)
        .pipe(Effect.mapError(broke));
      if (source === null) return yield* refuse("not-found", "There is nothing to compare.");
      return { diff: patchOf(source, defect), truncated: false };
    },
  );

  yield* forkParked(
    Effect.gen(function* () {
      const { plantedRuns } = yield* store.read;
      for (const run of plantedRuns) {
        if (isOpen(run)) yield* finish(run.id, "interrupted", { leftover: true });
      }
      // All of them: the server can also have ended between the result and the cleanup.
      for (const run of plantedRuns) {
        if (run.leftover || isOpen(run) || (yield* fileSystem.exists(folderFor(run.projectId)))) {
          yield* clean(run);
        }
      }
    }).pipe(folders.withPermit, Effect.ignoreCause({ log: true })),
  );

  return PlantedDefects.of({ act, readDiff });
});

export const layer = Layer.effect(PlantedDefects, make);
