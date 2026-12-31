import { CommandId, MessageId, ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_MAESTRO_PREFERENCES } from "@t3tools/contracts/maestro";
import type { MaestroPair } from "@t3tools/contracts/maestroPair";
import { TeammateId, type TeammateRole } from "@t3tools/contracts/teammate";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import type { MaestroPlanDraft } from "../src/teammates/MaestroService.ts";
import type { StoredPair } from "../src/teammates/PairStore.ts";
import type { GatekeeperData } from "../src/gatekeeper/GatekeeperStore.ts";
import { boot, homeProjectId, modelSelection, setup, type World } from "./TeammateHarness.ts";

export type Server = Effect.Success<ReturnType<typeof boot>>;

export const codeProjectId = ProjectId.make("code");
export const MAESTRO = TeammateId.make("maestro");

/** The names the reviewers and writers must never read. */
export const TEAM: ReadonlyArray<readonly [TeammateRole, string]> = [
  ["programmer", "Quirino"],
  ["programmer-2", "Zuleica"],
  ["reviewer", "Olavo"],
  ["reviewer-2", "Berenice"],
];

/** A temporary Git project with a local remote, a full team and a Maestro whose turn runs. */
export const setupCode = Effect.fnUntraced(function* (
  roles: ReadonlyArray<readonly [TeammateRole, string]> = TEAM,
) {
  const { world, server } = yield* setup;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const cwd = path.join(world.baseDir, "code");
  const remote = path.join(world.baseDir, "remote.git");
  const git = (folder: string, ...args: ReadonlyArray<string>) =>
    server.git
      .execute({ operation: "test", cwd: folder, args })
      .pipe(Effect.map(({ stdout }) => stdout.trim()));
  const write = (folder: string, file: string, text: string) =>
    fileSystem.writeFileString(path.join(folder, file), text);
  yield* fileSystem.makeDirectory(cwd);
  yield* git(world.baseDir, "init", "--quiet", "--bare", "remote.git");
  yield* git(cwd, "init", "--quiet", "--initial-branch=main");
  yield* git(cwd, "config", "user.name", "Real Person");
  yield* git(cwd, "config", "user.email", "real@example.invalid");
  yield* git(cwd, "config", "core.autocrlf", "false");
  yield* write(cwd, "app.txt", "start\n");
  // Fails for a file named bad*, and when one.txt and two.txt are there together.
  yield* write(
    cwd,
    "check.cjs",
    `const files = require("node:fs").readdirSync(".");
if (files.some((file) => file.startsWith("bad"))) { console.log("found bad"); process.exit(1); }
if (files.includes("one.txt") && files.includes("two.txt")) { console.log("clash"); process.exit(1); }
`,
  );
  yield* git(cwd, "add", "-A");
  yield* git(cwd, "commit", "--quiet", "-m", "Start");
  yield* git(cwd, "remote", "add", "origin", remote);
  yield* git(cwd, "push", "--quiet", "origin", "main");
  for (const [projectId, workspaceRoot] of [
    [codeProjectId, cwd],
    [homeProjectId, path.join(world.baseDir, "home")],
  ] as const) {
    yield* server.projects.create({
      commandId: CommandId.make(`create-${projectId}`),
      projectId,
      title: projectId === codeProjectId ? "Code" : "Home",
      workspaceRoot,
      createWorkspaceRootIfMissing: true,
    });
  }
  const hire = (role: TeammateRole, name: string) =>
    server.teammates.save({
      id: TeammateId.make(role),
      name,
      job: "Works carefully",
      face: "smile",
      color: "blue",
      hidden: false,
      projectId: codeProjectId,
      modelSelection,
      runtimeMode: "full-access",
      role,
    });
  yield* Effect.forEach(roles, ([role, name]) => hire(role, name), { discard: true });
  const { teammate } = yield* server.maestro.save({
    id: MAESTRO,
    name: "Maestro",
    job: "Splits work",
    face: "smile",
    color: "blue",
    modelSelection,
    runtimeMode: "full-access",
    preferences: { ...DEFAULT_MAESTRO_PREFERENCES, planPolicy: "never" },
    leads: [],
  });
  const maestro = teammate.mainThreadId;
  yield* server.threads.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make("ask"),
    threadId: maestro,
    messageId: MessageId.make("ask"),
    text: "Get it done",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
  });
  return { world, server, cwd, git, write, hire, maestro };
});

export const codeJob = (
  id: string,
  pair: boolean,
  after: ReadonlyArray<string> = [],
): MaestroPlanDraft["jobs"][number] => ({
  id,
  title: `Job ${id}`,
  projectId: codeProjectId,
  teammateId: TeammateId.make("programmer"),
  instruction: `Do ${id}`,
  after,
  ...(pair ? { pair: { reason: "Everyone signs in with it" } } : {}),
});

export const untilPair = (server: Server, test: (pair: StoredPair) => boolean) =>
  server.pairStore.changes.pipe(
    Stream.map(({ data }) => data.pairs.find(test)),
    Stream.filter((pair) => pair !== undefined),
    Stream.runHead,
    Effect.map((pair) => Option.getOrThrow(pair)!),
  );
export const untilPhase = (server: Server, phase: MaestroPair["phase"], round = 1) =>
  untilPair(server, (pair) => pair.phase === phase && pair.round === round);

export const untilGate = (server: Server, test: (data: GatekeeperData) => boolean) =>
  server.gatekeeperStore.changes.pipe(
    Stream.map(({ data }) => data),
    Stream.filter(test),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );

/** The `count`th turn of a conversation, once the server follows it. */
export const untilFollowed = (world: World, threadId: ThreadId, count = 1) =>
  SubscriptionRef.changes(world.followed).pipe(
    Stream.map((all) => all.filter((run) => run.threadId === threadId)[count - 1]?.runId),
    Stream.filter((found) => found !== undefined),
    Stream.runHead,
    Effect.map((found) => Option.getOrThrow(found)!),
  );

export const endTurn = Effect.fnUntraced(function* (
  world: World,
  server: Server,
  threadId: ThreadId,
  text: string,
  count = 1,
  status: "completed" | "failed" = "completed",
) {
  yield* server.end(yield* untilFollowed(world, threadId, count), text, status);
});
