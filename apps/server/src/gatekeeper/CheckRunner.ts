import type { GatekeeperCheck } from "@t3tools/contracts/gatekeeper";
import type { CheckResult } from "@t3tools/contracts/maestroPair";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ProcessRunner from "../processRunner.ts";

const OUTPUT_MAX_CHARS = 6_000;
const LOCK_FILE = "t3code-check.lock";
/** A holder that died without its process id being reused frees the lock after this at the latest. */
const LOCK_MAX_AGE_MS = Duration.toMillis(Duration.hours(3));

/** The end of the output, which is where commands say what went wrong. */
export const endOf = (output: string) =>
  output.length <= OUTPUT_MAX_CHARS ? output : `…\n${output.slice(-OUTPUT_MAX_CHARS)}`;

/** Takes the places on this computer out of what a command printed. */
export function scrubPaths(output: string, folders: ReadonlyArray<string>): string {
  let text = output;
  for (const folder of folders) {
    for (const form of new Set([
      folder,
      folder.replaceAll("\\", "/"),
      folder.replaceAll("\\", "\\\\"),
    ])) {
      const escaped = form.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
      text = text.replaceAll(new RegExp(escaped, "gi"), ".");
    }
  }
  return text;
}

/**
 * Runs the commands a person confirmed. One at a time on the whole computer, also between
 * servers, because each may be a whole build.
 */
export class CheckRunner extends Context.Service<
  CheckRunner,
  {
    /** Stops at the first that fails. The rest are reported as not run. */
    readonly run: (input: {
      readonly folder: string;
      readonly prepare: GatekeeperCheck | null;
      /** `background` waits until no delivery does. Between two servers, only one at a time holds. */
      readonly priority?: "delivery" | "background";
      /** Once its turn came. */
      readonly onStart?: Effect.Effect<void>;
      readonly checks: ReadonlyArray<GatekeeperCheck>;
    }) => Effect.Effect<ReadonlyArray<CheckRun>>;
  }
>()("t3/gatekeeper/CheckRunner") {}

export type CheckRun = CheckResult & {
  /** It could not even begin, which says nothing about the code. */
  readonly brokeDown?: true;
};

export const allPassed = (results: ReadonlyArray<CheckResult>) =>
  results.every(({ outcome }) => outcome === "passed");

const make = Effect.gen(function* () {
  const processes = yield* ProcessRunner.ProcessRunner;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const temporary = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-check-" });
  const lockPath = path.join(path.dirname(temporary), LOCK_FILE);

  const waiting = {
    delivery: [] as Array<Deferred.Deferred<void>>,
    background: [] as Array<Deferred.Deferred<void>>,
  };
  let isTaken = false;
  const giveTurn = Effect.sync(() => {
    const next = waiting.delivery.shift() ?? waiting.background.shift();
    if (next === undefined) isTaken = false;
    else Deferred.doneUnsafe(next, Effect.void);
  });
  const takeTurn = (priority: keyof typeof waiting) =>
    Effect.suspend(() => {
      if (!isTaken) {
        isTaken = true;
        return Effect.void;
      }
      const turn = Deferred.makeUnsafe<void>();
      const queue = waiting[priority];
      queue.push(turn);
      return Deferred.await(turn).pipe(
        Effect.onInterrupt(() =>
          Effect.suspend(() => {
            const place = queue.indexOf(turn);
            // Not in the queue any more: the turn came in this very moment.
            if (place === -1) return giveTurn;
            queue.splice(place, 1);
            return Effect.void;
          }),
        ),
      );
    });

  const isAlive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (cause) {
      return cause instanceof Error && "code" in cause && cause.code === "EPERM";
    }
  };

  const takeLock = Effect.gen(function* () {
    while (true) {
      const now = yield* Clock.currentTimeMillis;
      const taken = yield* fileSystem
        .writeFileString(lockPath, `${process.pid} ${now}`, { flag: "wx" })
        .pipe(
          Effect.as(true),
          Effect.catch((cause) =>
            // Without a place for the file, the turn still holds inside this server.
            Effect.succeed(cause.reason._tag !== "AlreadyExists"),
          ),
        );
      if (taken) return;
      const [pid, since] = (yield* fileSystem
        .readFileString(lockPath)
        .pipe(Effect.orElseSucceed(() => "")))
        .split(" ")
        .map(Number);
      if (!pid || !isAlive(pid) || now - (since ?? 0) > LOCK_MAX_AGE_MS) {
        yield* fileSystem.remove(lockPath, { force: true }).pipe(Effect.ignore);
        continue;
      }
      yield* Effect.sleep("2 seconds");
    }
  });
  const releaseLock = fileSystem.readFileString(lockPath).pipe(
    Effect.flatMap((held) =>
      held.startsWith(`${process.pid} `)
        ? fileSystem.remove(lockPath, { force: true })
        : Effect.void,
    ),
    Effect.ignore,
  );

  const runOne = Effect.fn("CheckRunner.runOne")(function* (
    folder: string,
    { command, minutes }: GatekeeperCheck,
  ) {
    const started = yield* Clock.currentTimeMillis;
    const shell = platform === "win32" ? "cmd.exe" : "/bin/sh";
    const result = yield* processes
      .run({
        command: shell,
        args: [command],
        shell: true,
        cwd: folder,
        env: { CI: "1" },
        timeout: Duration.minutes(minutes),
        timeoutBehavior: "timedOutResult",
        maxOutputBytes: 8 * 1024 * 1024,
        outputMode: "truncate",
      })
      .pipe(Effect.result);
    const durationMs = Math.max(0, (yield* Clock.currentTimeMillis) - started);
    if (result._tag === "Failure") {
      return {
        command,
        outcome: "failed",
        durationMs,
        output: endOf(result.failure.message),
        brokeDown: true,
      } satisfies CheckRun;
    }
    const { stdout, stderr, code, timedOut } = result.success;
    return {
      command,
      outcome: timedOut ? "timed-out" : code === 0 ? "passed" : "failed",
      durationMs,
      output: endOf([stdout, stderr].filter((part) => part.trim() !== "").join("\n")),
    } satisfies CheckResult;
  });

  const run: CheckRunner["Service"]["run"] = ({ folder, prepare, checks, priority, onStart }) =>
    Effect.uninterruptibleMask(
      Effect.fnUntraced(function* (restore) {
        yield* restore(takeTurn(priority ?? "delivery"));
        return yield* restore(
          Effect.gen(function* () {
            yield* takeLock;
            if (onStart !== undefined) yield* onStart;
            const results: Array<CheckRun> = [];
            let failed = false;
            for (const check of prepare === null ? checks : [prepare, ...checks]) {
              const result: CheckRun = failed
                ? { command: check.command, outcome: "not-run", durationMs: 0, output: "" }
                : yield* runOne(folder, check);
              failed ||= result.outcome !== "passed";
              results.push(result);
            }
            return results;
          }),
        ).pipe(Effect.ensuring(releaseLock), Effect.ensuring(giveTurn));
      }),
    );

  return CheckRunner.of({ run });
});

export const layer = Layer.effect(CheckRunner, make);
