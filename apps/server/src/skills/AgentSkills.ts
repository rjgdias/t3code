/**
 * Lists the skills agents found and writes the ones the user creates or installs, as plain copies in
 * the folders agents read. T3 changes only skills in its own record; the user's stay read-only.
 *
 * Deliberately not an MCP tool: an agent running below full access could otherwise write instructions
 * that every later session loads, widening its own reach.
 */
import {
  ManagedSkillOrigin,
  REMOVED_SKILL_DAYS,
  SKILL_INSTRUCTIONS_MAX_CHARS,
  skillNameProblem,
  SkillsError,
  type GitHubSkillFileContents,
  type GitHubSkillFileInput,
  type GitHubSkillLocation,
  type GitHubSkillPreview,
  type ListedSkill,
  type RemovedSkill,
  type SkillCreateInput,
  type SkillDetails,
  type SkillsErrorReason,
  type SkillsList,
  type SkillsListInput,
  type SkillSource,
  type SkillUpdateInput,
} from "@t3tools/contracts/agentSkills";
import {
  isProviderWorkspaceSnapshotCurrent,
  type ServerProvider,
  type ServerProviderSkill,
} from "@t3tools/contracts/server";
import { ClaudeSettings, resolveProviderInstanceEnabled } from "@t3tools/contracts/settings";
import { isWindowsRenameLock, writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import { instanceVariable } from "../mcp/AgentMcpServers.ts";
import { groupProviderSkills, type GroupedSkill } from "../mcp/resolveAgentTools.ts";
import * as ProjectService from "../project/ProjectService.ts";
import {
  antigravityUserSkillDirectories,
  resolveAntigravityUserHome,
} from "../provider/Drivers/AntigravitySkills.ts";
import { resolveClaudeHomePath } from "../provider/Drivers/ClaudeHome.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import { deriveProviderInstanceConfigMap } from "../provider/ProviderInstanceRegistryHydration.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import { makeGitHubSkills } from "./GitHubSkills.ts";
import { isSkillDescription, readSkillDocument, writeSkillDocument } from "./skillDocument.ts";

const REMOVED_SKILL_MS = REMOVED_SKILL_DAYS * 24 * 60 * 60_000;
const MAX_SKILL_ENTRIES = 2_000;
const LOCKED_RENAME_RETRIES = 20;
const LOCKED_RENAME_RETRY_DELAY = "100 millis";
const RESCAN_TIMEOUT = "15 seconds";

const FileHashes = Schema.Record(Schema.String, Schema.String);
const ManagedSkill = Schema.Struct({
  origin: ManagedSkillOrigin,
  createdAt: Schema.Number,
  /** Absolute skill folders, one per place agents read. */
  copies: Schema.Array(Schema.String),
  files: FileHashes,
  /** Recorded before the folders exist, so an interrupted write leaves nothing unaccounted for. */
  pending: Schema.optionalKey(Schema.Boolean),
});
type ManagedSkill = typeof ManagedSkill.Type;
const RemovedRecord = Schema.Struct({
  /** Names the folder that is deleted later, so nothing but an id is accepted. */
  id: Schema.String.check(Schema.isPattern(/^[0-9a-f-]{36}$/)),
  name: Schema.String,
  origin: ManagedSkillOrigin,
  createdAt: Schema.Number,
  removedAt: Schema.Number,
  copies: Schema.Array(Schema.String),
  pending: Schema.optionalKey(Schema.Boolean),
});
type RemovedRecord = typeof RemovedRecord.Type;
const Registry = Schema.Struct({
  version: Schema.Literal(1),
  skills: Schema.Record(Schema.String, ManagedSkill),
  removed: Schema.Array(RemovedRecord),
});
type Registry = typeof Registry.Type;
const EMPTY_REGISTRY: Registry = { version: 1, skills: {}, removed: [] };
const RegistryJson = Schema.fromJsonString(Registry);
const decodeRegistry = Schema.decodeUnknownEffect(RegistryJson);
const encodeRegistry = Schema.encodeEffect(RegistryJson);
const decodeClaudeSettings = Schema.decodeUnknownOption(ClaudeSettings);

const fail = (reason: SkillsErrorReason) => Effect.fail(new SkillsError({ reason }));

interface SkillFileContents {
  readonly path: string;
  readonly bytes: Uint8Array;
}

export class AgentSkills extends Context.Service<
  AgentSkills,
  {
    readonly list: (input: SkillsListInput) => Effect.Effect<SkillsList, SkillsError>;
    readonly read: (name: string) => Effect.Effect<SkillDetails, SkillsError>;
    readonly create: (input: SkillCreateInput) => Effect.Effect<void, SkillsError>;
    readonly update: (input: SkillUpdateInput) => Effect.Effect<void, SkillsError>;
    /** Moves the skill aside; `restore` brings it back until it expires. */
    readonly remove: (name: string) => Effect.Effect<RemovedSkill, SkillsError>;
    readonly restore: (id: string) => Effect.Effect<void, SkillsError>;
    readonly previewGitHub: (url: string) => Effect.Effect<GitHubSkillPreview, SkillsError>;
    readonly previewGitHubFile: (
      input: GitHubSkillFileInput,
    ) => Effect.Effect<GitHubSkillFileContents, SkillsError>;
    readonly installGitHub: (
      input: GitHubSkillLocation,
    ) => Effect.Effect<{ readonly name: string }, SkillsError>;
  }
>()("t3/skills/AgentSkills") {}

const PROJECT_SCOPES = new Set([
  "repo",
  "repository",
  "project",
  "workspace",
  "local",
  "inherited",
]);
const BUILTIN_SCOPES = new Set(["system", "builtin"]);

function skillSource({ name, path, scope, canDisable }: ServerProviderSkill): SkillSource {
  if (canDisable === false || name.includes(":") || /[\\/]plugins[\\/]/.test(path)) return "plugin";
  const normalized = scope?.trim().toLowerCase() ?? "";
  if (normalized === "plugin") return "plugin";
  if (BUILTIN_SCOPES.has(normalized)) return "builtin";
  return PROJECT_SCOPES.has(normalized) ? "project" : "user";
}

const isMissing = (error: PlatformError.PlatformError) => error.reason._tag === "NotFound";

const writeError = (error: PlatformError.PlatformError) =>
  new SkillsError({ reason: isWindowsRenameLock(error) ? "in-use" : "write-failed" });

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const config = yield* ServerConfig.ServerConfig;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const projects = yield* ProjectService.ProjectService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const instances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const gitHub = yield* makeGitHubSkills;
  const writes = yield* Semaphore.make(1);

  const stateDirectory = path.join(config.stateDir, "skills");
  const registryPath = path.join(stateDirectory, "managed.json");
  const removedDirectory = path.join(stateDirectory, "removed");
  // Empty, so a scan of it finds only what every project gets.
  const scanDirectory = path.join(stateDirectory, "scan");

  const sha256 = (bytes: Uint8Array) =>
    digest.digest(Digest.sha256, bytes).pipe(Effect.map(Hex.encode), Effect.orDie);

  // ── Record ─────────────────────────────────────────────────────────

  const readRegistry = Effect.gen(function* () {
    const text = yield* fs.readFileString(registryPath).pipe(
      Effect.asSome,
      Effect.catchIf(isMissing, () => Effect.succeed(Option.none<string>())),
    );
    // An unreadable record is an error, never an empty one: a save would forget every skill in it.
    return Option.isNone(text) ? EMPTY_REGISTRY : yield* decodeRegistry(text.value);
  }).pipe(
    Effect.tapError((cause) => Effect.logWarning("Couldn't read the skills record", { cause })),
    Effect.mapError(() => new SkillsError({ reason: "write-failed" })),
  );

  const writeRegistry = (registry: Registry) =>
    encodeRegistry(registry).pipe(
      Effect.flatMap((contents) => writeFileStringAtomically({ filePath: registryPath, contents })),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.tapError((cause) => Effect.logWarning("Couldn't save the skills record", { cause })),
      Effect.mapError(() => new SkillsError({ reason: "write-failed" })),
    );

  const withSkill = (registry: Registry, name: string, skill: ManagedSkill): Registry => ({
    ...registry,
    skills: { ...registry.skills, [name]: skill },
  });
  const withoutSkill = (registry: Registry, name: string): Registry => {
    const { [name]: _, ...skills } = registry.skills;
    return { ...registry, skills };
  };
  const withoutRemoved = (registry: Registry, id: string): Registry => ({
    ...registry,
    removed: registry.removed.filter((record) => record.id !== id),
  });
  const managedSkill = (registry: Registry, name: string) =>
    Object.hasOwn(registry.skills, name)
      ? Effect.succeed(registry.skills[name]!)
      : fail("not-managed");

  // ── Files ──────────────────────────────────────────────────────────

  /** What is at `target` itself, without following a link. */
  const typeOf = (target: string) =>
    fs.lstat(target).pipe(
      Effect.map((info): string => info.type),
      Effect.catchIf(isMissing, () => Effect.succeed("missing")),
      Effect.mapError(writeError),
    );

  /** Every file below `folder`, refusing links: writing or moving through one leaves the folder. */
  const filesBelow = Effect.fnUntraced(function* (folder: string) {
    const type = yield* typeOf(folder);
    if (type === "missing") return yield* fail("not-found");
    if (type !== "Directory") return yield* fail("unsafe-folder");
    const files: Array<string> = [];
    const pending = [""];
    let seen = 0;
    while (pending.length > 0) {
      const relative = pending.pop()!;
      const entries = yield* fs
        .readDirectoryEntries(path.join(folder, relative))
        .pipe(Effect.mapError(writeError));
      for (const { name } of entries) {
        seen += 1;
        if (seen > MAX_SKILL_ENTRIES) return yield* fail("unsafe-folder");
        const child = relative === "" ? name : `${relative}/${name}`;
        // A directory entry can report a Windows junction as a folder; lstat doesn't.
        const childType = yield* typeOf(path.join(folder, child));
        if (childType === "Directory") pending.push(child);
        else if (childType === "File") files.push(child);
        else return yield* fail("unsafe-folder");
      }
    }
    return files.toSorted();
  });

  const hashesBelow = Effect.fnUntraced(function* (folder: string) {
    const hashes: Record<string, string> = {};
    for (const file of yield* filesBelow(folder)) {
      const bytes = yield* fs.readFile(path.join(folder, file)).pipe(Effect.mapError(writeError));
      hashes[file] = yield* sha256(bytes);
    }
    return hashes;
  });

  const sameHashes = (left: Record<string, string>, right: Record<string, string>) =>
    Object.keys(left).length === Object.keys(right).length &&
    Object.entries(left).every(([file, hash]) => right[file] === hash);

  /** Virus scanners and editors hold files briefly on Windows; the same codes can be permanent. */
  const rename = (from: string, to: string) =>
    fs.rename(from, to).pipe(
      Effect.retry({
        while: isWindowsRenameLock,
        times: LOCKED_RENAME_RETRIES,
        schedule: Schedule.spaced(LOCKED_RENAME_RETRY_DELAY),
      }),
    );

  /**
   * Moves a folder without links, copying and checking it first when `to` is on another volume. Cut
   * off at any point, the same move can be asked for again: `to` only ever holds a whole copy.
   */
  const moveFolder = Effect.fnUntraced(function* (from: string, to: string) {
    yield* filesBelow(from);
    if ((yield* typeOf(to)) !== "missing") {
      const [left, there] = [yield* hashesBelow(from), yield* hashesBelow(to)];
      // What is left of an original that was being deleted after its copy was checked.
      if (Object.entries(left).some(([file, hash]) => there[file] !== hash)) {
        return yield* fail("name-taken");
      }
      return yield* fs.remove(from, { recursive: true }).pipe(Effect.mapError(writeError));
    }
    yield* fs
      .makeDirectory(path.dirname(to), { recursive: true })
      .pipe(Effect.mapError(writeError));
    const moved = yield* rename(from, to).pipe(
      Effect.as(true),
      Effect.catchIf(
        (error) => (error.reason.cause as NodeJS.ErrnoException | undefined)?.code === "EXDEV",
        () => Effect.succeed(false),
      ),
      Effect.mapError(writeError),
    );
    if (moved) return;
    const before = yield* hashesBelow(from);
    // Above the skills folder, where no agent looks for a half-written skill.
    const partial = path.join(path.dirname(path.dirname(to)), `.t3-moving-${path.basename(to)}`);
    yield* Effect.gen(function* () {
      yield* fs.remove(partial, { recursive: true, force: true });
      yield* fs.copy(from, partial);
      if (!sameHashes(before, yield* hashesBelow(partial))) return yield* fail("write-failed");
      yield* rename(partial, to);
    }).pipe(
      Effect.mapError((error) => (error._tag === "SkillsError" ? error : writeError(error))),
      Effect.onError(() =>
        fs.remove(partial, { recursive: true, force: true }).pipe(Effect.ignore({ log: true })),
      ),
    );
    yield* fs.remove(from, { recursive: true }).pipe(Effect.mapError(writeError));
  });

  /** Moves every folder or none. */
  const moveFolders = Effect.fnUntraced(function* (
    moves: ReadonlyArray<{ readonly from: string; readonly to: string }>,
  ) {
    const done: Array<{ readonly from: string; readonly to: string }> = [];
    yield* Effect.forEach(
      moves,
      (move) =>
        moveFolder(move.from, move.to).pipe(
          Effect.tap(() => Effect.sync(() => void done.push(move))),
        ),
      { discard: true },
    ).pipe(
      Effect.onError(() =>
        Effect.forEach(
          done,
          ({ from, to }) => moveFolder(to, from).pipe(Effect.ignore({ log: true })),
          {
            discard: true,
          },
        ),
      ),
    );
  });

  /**
   * The folders agents on this environment read for every project. Copies rather than links: each
   * agent follows links differently, and one agent's folder can be removed without the others.
   */
  const skillFolders = Effect.gen(function* () {
    const home = yield* HostProcess.HomeDirectory;
    const env = yield* HostProcess.Environment;
    const platform = yield* HostProcess.Platform;
    const configs = deriveProviderInstanceConfigMap(yield* settingsService.getSettings);
    const installed = (yield* providers.getProviders).filter(
      (provider) => provider.enabled && provider.installed,
    );
    const folders = [path.join(home, ".agents", "skills")];
    for (const { instanceId, driver } of installed) {
      const instance = configs[instanceId];
      if (instance === undefined || !resolveProviderInstanceEnabled(instance)) continue;
      if (driver === "claudeAgent") {
        const claude = decodeClaudeSettings(instance.config ?? {});
        if (Option.isNone(claude)) continue;
        const claudeHome = yield* resolveClaudeHomePath(claude.value, {
          CLAUDE_CONFIG_DIR: instanceVariable(instance, "CLAUDE_CONFIG_DIR", env, home),
        });
        folders.push(path.join(claudeHome, "skills"));
      } else if (driver === "antigravity") {
        const geminiHome = path.join(resolveAntigravityUserHome(platform, env, home), ".gemini");
        folders.push(antigravityUserSkillDirectories(path, geminiHome)[0]);
      }
    }
    const real = new Set<string>();
    const linked: Array<string> = [];
    for (const folder of new Set(folders)) {
      const parent = path.dirname(folder);
      yield* fs.makeDirectory(parent, { recursive: true });
      const root = path.join(yield* fs.realPath(parent), path.basename(folder));
      const type = yield* typeOf(root);
      if (type === "missing" || type === "Directory") real.add(root);
      else if (type === "SymbolicLink") linked.push(yield* fs.realPath(root));
      else return yield* fail("unsafe-folder");
    }
    // One agent's folder linked to another's already gets the copy; any other link leaves them.
    if (linked.some((target) => !real.has(target))) return yield* fail("unsafe-folder");
    return [...real];
  }).pipe(
    Effect.provideService(Path.Path, path),
    Effect.mapError((error) =>
      error._tag === "SkillsError" ? error : new SkillsError({ reason: "write-failed" }),
    ),
  );

  /** Settles what an interrupted write left behind and deletes removed skills past their time. */
  const settledRegistry = Effect.gen(function* () {
    const stored = yield* readRegistry;
    let registry = stored;
    for (const [name, { pending, ...skill }] of Object.entries(stored.skills)) {
      if (!pending) continue;
      const copies = yield* Effect.filter(skill.copies, (folder) =>
        hashesBelow(folder).pipe(
          Effect.map((hashes) => sameHashes(hashes, skill.files)),
          Effect.orElseSucceed(() => false),
        ),
      );
      registry =
        copies.length === 0
          ? withoutSkill(registry, name)
          : withSkill(registry, name, { ...skill, copies });
    }
    const now = yield* Clock.currentTimeMillis;
    for (const record of stored.removed) {
      const folder = path.join(removedDirectory, record.id);
      const kept = record.copies.map((copy, index) => ({
        from: copy,
        to: path.join(folder, String(index)),
      }));
      if (record.pending) {
        const unfinished = yield* Effect.filter(kept, ({ from }) =>
          typeOf(from).pipe(Effect.map((type) => type !== "missing")),
        );
        if (Exit.isFailure(yield* Effect.exit(moveFolders(unfinished)))) continue;
        const { pending: _, ...finished } = record;
        registry = {
          ...registry,
          removed: registry.removed.map((other) => (other.id === record.id ? finished : other)),
        };
      }
      const present = yield* Effect.filter(kept, ({ to }) =>
        typeOf(to).pipe(Effect.map((type) => type !== "missing")),
      );
      if (present.length > 0 && now < record.removedAt + REMOVED_SKILL_MS) continue;
      yield* fs.remove(folder, { recursive: true, force: true }).pipe(Effect.ignore({ log: true }));
      registry = withoutRemoved(registry, record.id);
    }
    if (registry !== stored) yield* writeRegistry(registry);
    return registry;
  });

  /** One change at a time, finished even when the client that asked goes away. */
  const changing = <A>(change: Effect.Effect<A, SkillsError>) =>
    writes.withPermits(1)(change).pipe(Effect.uninterruptible, Effect.tap(rescan));

  const rescan = Effect.gen(function* () {
    const scanned = new Set(
      (yield* providers.getProviders).flatMap((provider) =>
        (provider.workspaceSnapshots ?? []).map((snapshot) => snapshot.cwd),
      ),
    );
    scanned.delete(scanDirectory);
    yield* providers
      .rescanWorkspace(scanDirectory, { wait: true })
      .pipe(Effect.timeoutOption(RESCAN_TIMEOUT));
    yield* Effect.forEach(scanned, (cwd) => providers.rescanWorkspace(cwd), { discard: true });
  });

  const isInside = (file: string, folder: string) => {
    const relative = path.relative(folder, file);
    return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
  };

  const requireFreeName = Effect.fnUntraced(function* (
    registry: Registry,
    name: string,
    folders: ReadonlyArray<string>,
  ) {
    if (Object.hasOwn(registry.skills, name)) return yield* fail("name-taken");
    for (const folder of folders) {
      const entries = yield* fs.readDirectoryEntries(folder).pipe(
        Effect.catchIf(isMissing, () => Effect.succeed([])),
        Effect.mapError(writeError),
      );
      if (entries.some((entry) => entry.name.toLowerCase() === name)) {
        return yield* fail("name-taken");
      }
    }
    // Scans outlive the folders they found, and the folders above were just read.
    const elsewhere = (yield* providers.getProviders)
      .flatMap((provider) => [
        ...provider.skills,
        ...(provider.workspaceSnapshots ?? []).flatMap((snapshot) => snapshot.skills),
      ])
      .some(
        (skill) =>
          skill.name.toLowerCase() === name &&
          !folders.some((folder) => isInside(skill.path, path.join(folder, name))),
      );
    if (elsewhere) return yield* fail("name-taken");
  });

  /** Assembled beside the skills folder, where no agent looks, then moved in whole. */
  const placeCopy = (folder: string, name: string, files: ReadonlyArray<SkillFileContents>) =>
    Effect.scoped(
      Effect.gen(function* () {
        const target = path.join(folder, name);
        yield* fs.makeDirectory(folder, { recursive: true });
        const staging = yield* Effect.acquireRelease(
          fs.makeTempDirectory({ directory: path.dirname(folder), prefix: ".t3-skill-" }),
          (directory) =>
            fs.remove(directory, { recursive: true }).pipe(Effect.ignore({ log: true })),
        );
        for (const file of files) {
          const destination = path.join(staging, name, ...file.path.split("/"));
          yield* fs.makeDirectory(path.dirname(destination), { recursive: true });
          yield* fs.writeFile(destination, file.bytes);
        }
        if ((yield* typeOf(folder)) !== "Directory") return yield* fail("unsafe-folder");
        if ((yield* typeOf(target)) !== "missing") return yield* fail("name-taken");
        yield* rename(path.join(staging, name), target);
        return target;
      }),
    ).pipe(Effect.mapError((error) => (error._tag === "SkillsError" ? error : writeError(error))));

  const add = (name: string, files: ReadonlyArray<SkillFileContents>, origin: ManagedSkillOrigin) =>
    changing(
      Effect.gen(function* () {
        const registry = yield* settledRegistry;
        const folders = yield* skillFolders;
        yield* requireFreeName(registry, name, folders);
        const hashes: Record<string, string> = {};
        for (const file of files) hashes[file.path] = yield* sha256(file.bytes);
        const skill: ManagedSkill = {
          origin,
          createdAt: yield* Clock.currentTimeMillis,
          copies: folders.map((folder) => path.join(folder, name)),
          files: hashes,
        };
        yield* writeRegistry(withSkill(registry, name, { ...skill, pending: true }));
        const placed: Array<string> = [];
        yield* Effect.forEach(
          folders,
          (folder) =>
            placeCopy(folder, name, files).pipe(
              Effect.tap((target) => Effect.sync(() => void placed.push(target))),
            ),
          { discard: true },
        ).pipe(
          Effect.onError(() =>
            Effect.forEach(
              placed,
              (target) => fs.remove(target, { recursive: true }).pipe(Effect.ignore({ log: true })),
              { discard: true },
            ).pipe(Effect.andThen(writeRegistry(registry)), Effect.ignore({ log: true })),
          ),
        );
        // The folders are in place; if this fails, the pending record settles on the next change.
        yield* writeRegistry(withSkill(registry, name, skill)).pipe(Effect.ignore({ log: true }));
      }),
    );

  // ── Reading and editing ────────────────────────────────────────────

  /** SKILL.md in each folder that is still there, with the revision an edit must match. */
  const readCopies = Effect.fnUntraced(function* (skill: ManagedSkill) {
    const copies: Array<{ readonly file: string; readonly contents: string }> = [];
    for (const folder of skill.copies) {
      if ((yield* typeOf(folder)) === "missing") continue;
      if (!(yield* filesBelow(folder)).includes("SKILL.md")) continue;
      const file = path.join(folder, "SKILL.md");
      const contents = yield* fs.readFileString(file).pipe(Effect.mapError(writeError));
      copies.push({ file, contents });
    }
    const hashes = yield* Effect.forEach(copies, ({ contents }) =>
      sha256(new TextEncoder().encode(contents)),
    );
    const revision = hashes.join("-");
    return { copies, revision };
  });

  const read = Effect.fn("AgentSkills.read")(function* (name: string) {
    const { copies, revision } = yield* readCopies(yield* managedSkill(yield* readRegistry, name));
    const [first] = copies;
    if (first === undefined) return yield* fail("not-found");
    const document = readSkillDocument(first.contents);
    return {
      name,
      description: document?.description ?? "",
      instructions: (document?.body ?? first.contents).trimEnd(),
      revision,
    };
  });

  const validated = Effect.fnUntraced(function* (input: SkillCreateInput) {
    const problem = skillNameProblem(input.name);
    if (problem !== undefined) {
      return yield* fail(problem === "reserved" ? "reserved-name" : "invalid-name");
    }
    const description = input.description.trim();
    const instructions = input.instructions.trim();
    if (!isSkillDescription(description)) return yield* fail("invalid-description");
    if (instructions.length === 0 || instructions.length > SKILL_INSTRUCTIONS_MAX_CHARS) {
      return yield* fail("invalid-instructions");
    }
    return { name: input.name, description, instructions };
  });

  const create = Effect.fn("AgentSkills.create")(function* (input: SkillCreateInput) {
    const values = yield* validated(input);
    const contents = writeSkillDocument(values);
    if (contents === undefined) return yield* fail("write-failed");
    const bytes = new TextEncoder().encode(contents);
    yield* add(values.name, [{ path: "SKILL.md", bytes }], { type: "created" });
  });

  const update = Effect.fn("AgentSkills.update")(function* (input: SkillUpdateInput) {
    const values = yield* validated(input);
    yield* changing(
      Effect.gen(function* () {
        const registry = yield* settledRegistry;
        const skill = yield* managedSkill(registry, values.name);
        const { copies, revision } = yield* readCopies(skill);
        if (copies.length === 0) return yield* fail("not-found");
        if (revision !== input.revision) return yield* fail("changed");
        const save = (filePath: string, contents: string) =>
          writeFileStringAtomically({ filePath, contents }).pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
            Effect.mapError(writeError),
          );
        const saved: Array<(typeof copies)[number]> = [];
        yield* Effect.forEach(
          copies,
          (copy) =>
            save(
              copy.file,
              // A file whose header no longer parses is written anew.
              writeSkillDocument(values, copy.contents) ?? writeSkillDocument(values) ?? "",
            ).pipe(Effect.tap(() => Effect.sync(() => void saved.push(copy)))),
          { discard: true },
        ).pipe(
          Effect.onError(() =>
            Effect.forEach(
              saved,
              ({ file, contents }) => save(file, contents).pipe(Effect.ignore({ log: true })),
              { discard: true },
            ),
          ),
        );
        const files = yield* hashesBelow(path.dirname(copies[0]!.file));
        yield* writeRegistry(withSkill(registry, values.name, { ...skill, files })).pipe(
          Effect.ignore({ log: true }),
        );
      }),
    );
  });

  // ── Removing and restoring ─────────────────────────────────────────

  const removedSkill = ({ id, name, origin, removedAt }: RemovedRecord): RemovedSkill => ({
    id,
    name,
    origin,
    expiresAt: removedAt + REMOVED_SKILL_MS,
  });

  const remove = Effect.fn("AgentSkills.remove")(function* (name: string) {
    return yield* changing(
      Effect.gen(function* () {
        const registry = yield* settledRegistry;
        const skill = yield* managedSkill(registry, name);
        const copies = yield* Effect.filter(skill.copies, (folder) =>
          typeOf(folder).pipe(Effect.map((type) => type !== "missing")),
        );
        if (copies.length === 0) {
          yield* writeRegistry(withoutSkill(registry, name));
          return yield* fail("not-found");
        }
        yield* Effect.forEach(copies, filesBelow, { discard: true });
        const record: RemovedRecord = {
          id: yield* random.uuidV4(),
          name,
          origin: skill.origin,
          createdAt: skill.createdAt,
          removedAt: yield* Clock.currentTimeMillis,
          copies,
        };
        const withRecord = (entry: RemovedRecord): Registry => ({
          ...withoutSkill(registry, name),
          removed: [...registry.removed, entry],
        });
        yield* writeRegistry(withRecord({ ...record, pending: true }));
        yield* moveFolders(
          copies.map((from, index) => ({
            from,
            to: path.join(removedDirectory, record.id, String(index)),
          })),
        ).pipe(Effect.onError(() => writeRegistry(registry).pipe(Effect.ignore({ log: true }))));
        yield* writeRegistry(withRecord(record)).pipe(Effect.ignore({ log: true }));
        return removedSkill(record);
      }),
    );
  });

  const restore = Effect.fn("AgentSkills.restore")(function* (id: string) {
    yield* changing(
      Effect.gen(function* () {
        const registry = yield* settledRegistry;
        const record = registry.removed.find((entry) => entry.id === id);
        if (record === undefined || record.pending) return yield* fail("not-found");
        const folders = [...new Set(record.copies.map((copy) => path.dirname(copy)))];
        for (const folder of folders) {
          const type = yield* typeOf(folder);
          if (type !== "Directory" && type !== "missing") return yield* fail("unsafe-folder");
        }
        yield* requireFreeName(registry, record.name, [
          ...new Set([...folders, ...(yield* skillFolders)]),
        ]);
        const moves = record.copies.map((copy, index) => ({
          from: path.join(removedDirectory, id, String(index)),
          to: copy,
        }));
        const skill: ManagedSkill = {
          origin: record.origin,
          createdAt: record.createdAt,
          copies: record.copies,
          files: yield* hashesBelow(moves[0]!.from),
        };
        yield* writeRegistry(withSkill(registry, record.name, { ...skill, pending: true }));
        yield* moveFolders(moves).pipe(
          Effect.onError(() => writeRegistry(registry).pipe(Effect.ignore({ log: true }))),
        );
        yield* writeRegistry(withSkill(withoutRemoved(registry, id), record.name, skill)).pipe(
          Effect.ignore({ log: true }),
        );
        yield* fs
          .remove(path.join(removedDirectory, id), { recursive: true, force: true })
          .pipe(Effect.ignore({ log: true }));
      }),
    );
  });

  // ── Listing ────────────────────────────────────────────────────────

  const isManagedCopy = Effect.fnUntraced(function* (skill: ManagedSkill, found: GroupedSkill) {
    for (const { skill: scanned } of found.agents) {
      const real = yield* fs.realPath(scanned.path).pipe(Effect.orElseSucceed(() => scanned.path));
      if (skill.copies.some((folder) => isInside(real, folder))) return true;
    }
    return false;
  });

  const isUnreadable = Effect.fnUntraced(function* (provider: ServerProvider, cwd: string) {
    const instance = yield* instances.getInstance(provider.instanceId);
    if (instance?.snapshotForCwd === undefined) return false;
    const snapshot = provider.workspaceSnapshots?.find((entry) => entry.cwd === cwd);
    // A failed scan keeps the last one, which then goes stale.
    return (
      snapshot === undefined ||
      !isProviderWorkspaceSnapshotCurrent(snapshot, yield* Clock.currentTimeMillis)
    );
  });

  const list = Effect.fn("AgentSkills.list")(function* ({ projectId }: SkillsListInput) {
    let cwd = scanDirectory;
    let scanCwd = scanDirectory;
    if (projectId === undefined) {
      yield* fs.makeDirectory(scanDirectory, { recursive: true }).pipe(Effect.mapError(writeError));
    } else {
      const project = yield* projects
        .getById(projectId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isNone(project)) return yield* fail("not-found");
      cwd = project.value.workspaceRoot;
      scanCwd = yield* projects.workspaceScanDirectory(cwd);
    }
    const running = (provider: ServerProvider) => provider.enabled && provider.installed;
    yield* Effect.forEach(
      (yield* providers.getProviders).filter(running),
      ({ instanceId }) => providers.refreshWorkspaceSnapshot({ instanceId, cwd, scanCwd }),
      { concurrency: "unbounded", discard: true },
    );
    const scanned = (yield* providers.getProviders).filter(running);
    const registry = yield* readRegistry.pipe(Effect.orElseSucceed(() => EMPTY_REGISTRY));
    const skills: Array<ListedSkill> = [];
    const unlisted = new Map(Object.entries(registry.skills));
    for (const found of groupProviderSkills(scanned, cwd)) {
      const record = unlisted.get(found.name.toLowerCase());
      const managed = record !== undefined && (yield* isManagedCopy(record, found));
      if (managed) unlisted.delete(found.name.toLowerCase());
      skills.push({
        name: found.name,
        ...(found.description === undefined ? {} : { description: found.description }),
        source: managed ? record.origin.type : skillSource(found.agents[0]!.skill),
        agents: found.agents.map(({ provider, skill }) => ({
          instanceId: provider.instanceId,
          path: skill.path,
          canDisable: provider.supportsSkillDisable === true && skill.canDisable !== false,
        })),
        ...(managed ? { managed: record.origin } : {}),
      });
    }
    // Written here but found by no agent, so it can still be edited or removed.
    for (const [name, record] of unlisted) {
      if (skills.some((skill) => skill.name.toLowerCase() === name)) continue;
      const details = yield* read(name).pipe(Effect.option);
      if (Option.isNone(details)) continue;
      skills.push({
        name,
        description: details.value.description,
        source: record.origin.type,
        agents: [],
        managed: record.origin,
      });
    }
    const now = yield* Clock.currentTimeMillis;
    return {
      skills: skills.toSorted((left, right) => left.name.localeCompare(right.name)),
      removed: registry.removed
        .filter((record) => !record.pending)
        .map(removedSkill)
        .filter(({ expiresAt }) => now < expiresAt)
        .toReversed(),
      unreadable: (yield* Effect.filter(scanned, (provider) => isUnreadable(provider, cwd))).map(
        ({ instanceId }) => instanceId,
      ),
    };
  });

  const previewGitHub = Effect.fn("AgentSkills.previewGitHub")(function* (url: string) {
    const preview = yield* gitHub.preview(url);
    if (preview.type === "choose") return preview;
    const nameTaken = yield* requireFreeName(
      yield* readRegistry,
      preview.name,
      yield* skillFolders,
    ).pipe(
      Effect.as(false),
      Effect.catchIf(
        ({ reason }) => reason === "name-taken",
        () => Effect.succeed(true),
      ),
    );
    return { ...preview, nameTaken };
  });

  const installGitHub = Effect.fn("AgentSkills.installGitHub")(function* ({
    owner,
    repo,
    commit,
    path: folder,
  }: GitHubSkillLocation) {
    const { name, files } = yield* gitHub.downloadSkill({ owner, repo, commit, path: folder });
    yield* add(name, files, { type: "github", owner, repo, commit, path: folder });
    return { name };
  });

  if (yield* fs.exists(registryPath).pipe(Effect.orElseSucceed(() => false))) {
    yield* writes
      .withPermits(1)(settledRegistry)
      .pipe(Effect.ignore({ log: true }), Effect.forkScoped);
  }

  return AgentSkills.of({
    list,
    read,
    create,
    update,
    remove,
    restore,
    previewGitHub,
    previewGitHubFile: gitHub.readFile,
    installGitHub,
  });
});

export const layer = Layer.effect(AgentSkills, make);
