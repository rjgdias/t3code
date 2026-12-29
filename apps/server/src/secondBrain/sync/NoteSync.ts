// oxlint-disable effecttsgo/node-builtin-import -- the folder checks share NoteFiles' lstat checks, which Effect's FileSystem cannot do
import * as NodePath from "node:path";

import {
  NOTE_SYNC_LIST_LIMIT,
  type NoteRepositoryVisibility,
  type NoteSyncConnectInput,
  NoteSyncError,
  type NoteSyncNowInput,
  type NoteSyncPreview,
  type NoteSyncPreviewInput,
  NoteSyncProblem,
  type NoteSyncReleaseInput,
  type NoteSyncRepositoriesResult,
  type NoteSyncSkipped,
  type NoteSyncState,
} from "@t3tools/contracts/secondBrainSync";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import {
  cloneUrlForProtocol,
  cloneUrlProtocol,
  withoutRemoteUrlCredentials,
} from "@t3tools/shared/cloneUrl";
import { normalizeGitRemoteUrl } from "@t3tools/shared/git";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { looksLikeSecret } from "@t3tools/shared/secretText";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerConfig from "../../config.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";
import * as SourceControlProviderRegistry from "../../sourceControl/SourceControlProviderRegistry.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import { isWithinRoot } from "../../workspace/KnownWorkspaces.ts";
import { lstatOrNull, noteText, realPath } from "../NoteFiles.ts";
import { isNoteName, nameKey } from "../notePaths.ts";
import { type NotesFolder, SecondBrain, SYNCED_FILE_MAX_BYTES } from "../SecondBrain.ts";
import type { BaseFile, Files, SyncStep } from "./notePlan.ts";
import {
  makeNoteRepository,
  type NoteRepository,
  NoteSyncProtocols,
  parseTree,
} from "./NoteRepository.ts";
import {
  EMPTY_TREE,
  ignoreRules,
  joinTexts,
  plainText,
  planWith,
  safePath,
  type ScanCache,
  scanLocal,
  sortRemote,
  syncOnce,
  withheldId,
  withheldNote,
} from "./noteSyncCycle.ts";
import { makeNoteSyncStore, type StoredLink } from "./NoteSyncStore.ts";
import { holdsNotes, noteRepositoryAddress } from "./repositoryCheck.ts";

const START_DELAY_MS = 5_000;
/** Lets a burst of saves go up as one change. */
const CHANGE_DELAY_MS = 15_000;
const CHANGE_LIMIT_MS = 2 * 60_000;
const INTERVAL_MS = 2 * 60_000;
const RETRY_MS = [30_000, 60_000, 2 * 60_000, 5 * 60_000, 15 * 60_000];
const FRESH_MS = 30_000;
const PREVIEW_LIFETIME_MS = 15 * 60_000;
const VISIBILITY_LIFETIME_MS = 60 * 60_000;
const DEFAULT_BRANCH = "main";
const GITHUB = SourceControlProviderKind.make("github");

/** Keeps the notes folder in step with a repository of the user's. Never an agent's tool. */
export class NoteSync extends Context.Service<
  NoteSync,
  {
    readonly state: Effect.Effect<NoteSyncState, NoteSyncError>;
    /** The state now and after each change. Watching it also looks for new notes. */
    readonly changes: Stream.Stream<NoteSyncState, NoteSyncError>;
    readonly repositories: Effect.Effect<NoteSyncRepositoriesResult, NoteSyncError>;
    /** What linking would do. Changes neither the notes nor the repository. */
    readonly preview: (
      input: NoteSyncPreviewInput,
    ) => Effect.Effect<NoteSyncPreview, NoteSyncError>;
    /** Links as previewed. The first sync goes on after it returns. */
    readonly connect: (input: NoteSyncConnectInput) => Effect.Effect<NoteSyncState, NoteSyncError>;
    /** Syncs and waits for it. What went wrong is in the state. */
    readonly now: (input: NoteSyncNowInput) => Effect.Effect<NoteSyncState, NoteSyncError>;
    /** Stops syncing. The notes and the repository stay as they are. */
    readonly disconnect: Effect.Effect<NoteSyncState, NoteSyncError>;
    readonly release: (input: NoteSyncReleaseInput) => Effect.Effect<NoteSyncState, NoteSyncError>;
    readonly dismiss: (id: string) => Effect.Effect<NoteSyncState, NoteSyncError>;
  }
>()("t3/secondBrain/sync/NoteSync") {}

/** What is known of the current folder, which a restart learns again. */
interface Progress {
  readonly key: string | null;
  readonly syncing: boolean;
  readonly problem: NoteSyncProblem | null;
  readonly retryAt: number | null;
  readonly pending: number;
  readonly held: ReadonlyMap<string, string>;
  readonly withheld: ReadonlyArray<string>;
  readonly skipped: ReadonlyArray<NoteSyncSkipped>;
  readonly restored: boolean;
}

interface Prepared {
  readonly input: NoteSyncPreviewInput;
  readonly preview: NoteSyncPreview;
  /** Everything the user was shown and the versions it was counted from. */
  readonly reviewed: {
    readonly found: Omit<NoteSyncPreview, "id">;
    readonly steps: ReadonlyArray<SyncStep>;
  };
  readonly key: string;
  readonly expiresAt: number;
  readonly linkId: string;
  /** Null when the repository is still to be created. */
  readonly url: string | null;
  readonly branch: string;
  readonly base: Files<BaseFile>;
  readonly withheldKeys: ReadonlyMap<string, string>;
}

const IDLE: Progress = {
  key: null,
  syncing: false,
  problem: null,
  retryAt: null,
  pending: 0,
  held: new Map(),
  withheld: [],
  skipped: [],
  restored: false,
};

const isProblem = Schema.is(NoteSyncProblem);
const folderError = (cause: unknown) => new NoteSyncError({ reason: "folder", cause });
/** Failures another way to reach the same repository can get around. */
const OTHER_WAY = new Set(["sign-in", "not-found", "host-key", "no-access"]);

const webUrlOf = (url: string) =>
  cloneUrlForProtocol(url, "https")?.replace(/(?:\.git)?\/*$/, "") ?? null;
const statOf = (path: string) => Effect.promise(() => lstatOrNull(path).catch(() => null));

const make = Effect.gen(function* () {
  const brain = yield* SecondBrain;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const identities = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const providers = yield* SourceControlProviderRegistry.SourceControlProviderRegistry;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const config = yield* ServerConfig.ServerConfig;
  const random = yield* SecureRandom.SecureRandom;
  const platform = yield* HostProcess.Platform;
  const path = yield* Path.Path;
  const protocols = yield* NoteSyncProtocols;
  const scope = yield* Scope.Scope;

  const store = yield* makeNoteSyncStore(path.join(config.stateDir, "second-brain"));
  const progress = yield* SubscriptionRef.make(IDLE);
  // One at a time: two syncs would decide from the same version and write over each other.
  const turn = yield* Semaphore.make(1);
  const preparing = yield* Semaphore.make(1);
  const wake = yield* Queue.sliding<void>(1);

  let running: Fiber.Fiber<void> | null = null;
  let prepared: Prepared | null = null;
  let failures = 0;
  let lastAttemptAt = 0;
  let visibilityAt = 0;
  let dueAt = (yield* Clock.currentTimeMillis) + START_DELAY_MS;
  /** Set while notes changed here and are not sent yet. */
  let changedAt: number | null = null;
  let changeDueAt = Number.POSITIVE_INFINITY;
  const cache: ScanCache = new Map();
  let repositoryOf: { readonly id: string; readonly repository: NoteRepository } | null = null;
  let detectedIn: { readonly stamp: string; readonly address: string | null } | null = null;

  const currentFolder = brain.syncFolder.pipe(Effect.mapError(folderError));
  const update = (change: Partial<Progress>) =>
    SubscriptionRef.update(progress, (current) => ({ ...current, ...change }));
  /** The progress of `key`. Another folder starts over. */
  const switchTo = Effect.fnUntraced(function* (key: string) {
    if ((yield* SubscriptionRef.get(progress)).key === key) return;
    cache.clear();
    failures = 0;
    yield* SubscriptionRef.set(progress, { ...IDLE, key });
  });

  const openRepository = Effect.fn("NoteSync.openRepository")(function* (id: string) {
    if (repositoryOf?.id === id) return repositoryOf.repository;
    const repository = yield* makeNoteRepository(store.directoryOf(id)).pipe(
      Effect.provideService(GitVcsDriver.GitVcsDriver, git),
      Effect.provideService(NoteSyncProtocols, protocols),
    );
    yield* repository.init;
    repositoryOf = { id, repository };
    return repository;
  });

  /** Tries the address as given, then the same repository over SSH or HTTPS. */
  const eitherWay = <A>(url: string, use: (url: string) => Effect.Effect<A, NoteSyncError>) =>
    use(url).pipe(
      Effect.map((value) => ({ value, url })),
      Effect.catch((error) => {
        const other =
          OTHER_WAY.has(error.reason) &&
          cloneUrlForProtocol(url, cloneUrlProtocol(url) === "ssh" ? "https" : "ssh");
        return other
          ? use(other).pipe(
              Effect.map((value) => ({ value, url: other })),
              Effect.mapError(() => error),
            )
          : Effect.fail(error);
      }),
    );

  const vaultRemotes = Effect.fn("NoteSync.vaultRemotes")(function* (
    folder: NotesFolder,
    repository: Pick<NoteRepository, "inFolder">,
  ) {
    if (folder.state !== "ready") return [];
    const stat = yield* statOf(NodePath.join(folder.root, ".git"));
    if (!stat?.isDirectory()) return [];
    const output = yield* repository.inFolder(folder.root, "remotes", [
      "config",
      "--get-regexp",
      "^remote\\..*\\.url$",
    ]);
    return output
      .split("\n")
      .flatMap((line) => {
        const [, name, url] = /^remote\.(.+)\.url (.+)$/.exec(line) ?? [];
        if (name === undefined || url === undefined) return [];
        const address = noteRepositoryAddress(withoutRemoteUrlCredentials(url), protocols);
        return "url" in address ? [{ name, url: address.url }] : [];
      })
      .sort((left, right) => Number(right.name === "origin") - Number(left.name === "origin"));
  });

  const detect = Effect.fn("NoteSync.detect")(function* (folder: NotesFolder) {
    if (folder.state !== "ready") return null;
    const settings = yield* statOf(NodePath.join(folder.root, ".git", "config"));
    if (settings === null) return null;
    const stamp = `${folder.key}:${settings.mtimeMs}`;
    if (detectedIn?.stamp !== stamp) {
      const reader = yield* makeNoteRepository(folder.root).pipe(
        Effect.provideService(GitVcsDriver.GitVcsDriver, git),
      );
      const remotes = yield* vaultRemotes(folder, reader).pipe(Effect.orElseSucceed(() => []));
      detectedIn = { stamp, address: remotes[0]?.url ?? null };
    }
    return detectedIn.address;
  });

  const state = Effect.gen(function* () {
    const folder = yield* currentFolder;
    const current = yield* SubscriptionRef.get(progress);
    const mine = current.key === folder.key ? current : IDLE;
    const link = store.get(folder.key);
    return {
      directory: folder.directory,
      folderState: folder.state,
      link:
        link === null
          ? null
          : {
              address: link.url,
              webUrl: link.webUrl,
              visibility: link.visibility,
              enabled: link.enabled,
              lastSyncedAt: link.lastSyncedAt,
            },
      syncing: mine.syncing,
      problem: mine.problem,
      retryAt: mine.retryAt === null ? null : DateTime.formatIso(DateTime.makeUnsafe(mine.retryAt)),
      pending: mine.pending,
      conflicts: link?.conflicts ?? [],
      withheld: mine.withheld.slice(0, NOTE_SYNC_LIST_LIMIT).map(withheldNote),
      withheldTotal: mine.withheld.length,
      ...listSkipped(mine.skipped),
      restored: mine.restored,
      detected: link === null ? yield* detect(folder) : null,
    } satisfies NoteSyncState;
  });

  const visibilityOf = Effect.fn("NoteSync.visibilityOf")(function* (url: string) {
    // Another host is not asked: it would be told an address the user only meant for git.
    if (!normalizeGitRemoteUrl(url).startsWith("github.com/")) return "unknown" as const;
    return yield* providers.get(GITHUB).pipe(
      Effect.flatMap(
        (provider) =>
          provider.getRepositoryVisibility?.({ cwd: config.stateDir, repository: url }) ??
          Effect.succeed("unknown" as const),
      ),
      Effect.orElseSucceed((): NoteRepositoryVisibility => "unknown"),
    );
  });

  const runCycle = Effect.fn("NoteSync.runCycle")(function* (options: { readonly shown: boolean }) {
    const folder = yield* currentFolder;
    yield* switchTo(folder.key);
    const link = store.get(folder.key);
    if (link === null || !link.enabled) return;
    lastAttemptAt = yield* Clock.currentTimeMillis;
    if (options.shown) yield* update({ syncing: true });
    if (folder.state !== "ready" && folder.state !== "not-created") {
      return yield* new NoteSyncError({ reason: "folder" });
    }
    const change = (next: (link: StoredLink) => StoredLink) =>
      store.modify(folder.key, (now) => (now?.id === link.id ? next(now) : now));
    const repository = yield* openRepository(link.id);
    let { url } = link;
    const through = <A>(use: (url: string) => Effect.Effect<A, NoteSyncError>) =>
      eitherWay(url, use).pipe(
        Effect.tap((result) => {
          if (result.url === url) return Effect.void;
          url = result.url;
          return change((now) => ({ ...now, url }));
        }),
        Effect.map(({ value }) => value),
      );
    changedAt = null;
    changeDueAt = Number.POSITIVE_INFINITY;
    const result = yield* syncOnce({
      brain,
      folder,
      repository,
      platform,
      cache,
      base: yield* store.readBase(link.id),
      released: new Set(link.released),
      fetch: through((address) => repository.fetch(address, link.branch)),
      push: (commit) => through((address) => repository.push(address, link.branch, commit)),
      saveBase: (base) => store.writeBase(link.id, base),
      onConflict: (conflict) =>
        change((now) => ({
          ...now,
          conflicts: [conflict, ...now.conflicts.filter(({ id }) => id !== conflict.id)],
        })),
      onWork: update({ syncing: true }),
    });
    const settled = new Set<string>();
    for (const { id, copy } of store.get(folder.key)?.conflicts ?? []) {
      if ((yield* statOf(NodePath.join(folder.root, copy))) === null) settled.add(id);
    }
    const now = yield* Clock.currentTimeMillis;
    let { visibility } = link;
    if (now - visibilityAt > VISIBILITY_LIFETIME_MS) {
      const found = yield* visibilityOf(url);
      visibilityAt = now;
      if (found !== "unknown") visibility = found;
    }
    yield* change((current) => ({
      ...current,
      visibility,
      lastSyncedAt: DateTime.formatIso(DateTime.makeUnsafe(now)),
      conflicts: current.conflicts.filter(({ id }) => !settled.has(id)),
    }));
    failures = 0;
    dueAt = now + (result.again ? CHANGE_DELAY_MS : INTERVAL_MS);
    const { restored } = yield* SubscriptionRef.get(progress);
    yield* update({
      problem: null,
      retryAt: null,
      pending: 0,
      held: result.held,
      withheld: result.withheld,
      skipped: result.skipped,
      restored: result.restored || (restored && !options.shown),
    });
    yield* repository.tidy.pipe(Effect.ignore({ log: true }));
  });

  /** How many files wait to be sent, from what is on this machine alone. */
  const countPending = Effect.fn("NoteSync.countPending")(function* () {
    const folder = yield* currentFolder;
    const link = store.get(folder.key);
    if (link === null || !link.enabled) return 0;
    const repository = yield* openRepository(link.id);
    const tip = yield* repository.tip;
    const remote = sortRemote(tip === null ? EMPTY_TREE : yield* repository.tree(tip), platform);
    const base = yield* store.readBase(link.id);
    const local = yield* scanLocal(brain, folder, cache, base, remote.files);
    const { held } = yield* SubscriptionRef.get(progress);
    return planWith(local, remote, base).filter(
      (step) =>
        step.kind === "remove" ||
        ((step.kind === "send" || step.kind === "join") && held.get(step.key) !== step.local.oid),
    ).length;
  });

  const attempt = (options: { readonly shown: boolean }) =>
    runCycle(options).pipe(
      Effect.mapError((error) => (error._tag === "NoteSyncError" ? error : folderError(error))),
      Effect.catch((error) =>
        Effect.gen(function* () {
          if (error.reason === "failed") {
            yield* Effect.logWarning("The notes could not be synced.", { cause: error.cause });
          }
          const now = yield* Clock.currentTimeMillis;
          const wait = RETRY_MS[Math.min(failures, RETRY_MS.length - 1)]!;
          failures += 1;
          dueAt = now + wait;
          const pending = yield* countPending().pipe(Effect.orElseSucceed(() => null));
          yield* update({
            problem: isProblem(error.reason) ? error.reason : "failed",
            retryAt: dueAt,
            ...(pending === null ? {} : { pending }),
          });
        }),
      ),
      Effect.ensuring(update({ syncing: false })),
    );

  /** Outlives the request that asked for it, so closing a tab does not cut a sync short. */
  const sync = Effect.fn("NoteSync.sync")(function* (options: { readonly shown: boolean }) {
    const fiber = yield* turn
      .withPermit(
        Effect.gen(function* () {
          const self = yield* attempt(options).pipe(Effect.forkChild);
          running = self;
          yield* Fiber.await(self);
          running = null;
        }),
      )
      .pipe(Effect.forkIn(scope));
    yield* Fiber.await(fiber);
  });

  const request = Effect.suspend(() => {
    dueAt = 0;
    return Queue.offer(wake, undefined).pipe(Effect.asVoid);
  });
  const requestIfStale = Effect.gen(function* () {
    const { problem } = yield* SubscriptionRef.get(progress);
    const age = (yield* Clock.currentTimeMillis) - lastAttemptAt;
    // A lost connection is often back when the user is: do not make them wait for the next try.
    if (age > FRESH_MS || (problem === "offline" && age > 5_000)) yield* request;
  });

  const checkFolder = Effect.fn("NoteSync.checkFolder")(function* (folder: NotesFolder) {
    if (folder.state !== "ready" && folder.state !== "not-created") {
      return yield* new NoteSyncError({ reason: "folder" });
    }
    const own = yield* statOf(NodePath.join(folder.root, ".git"));
    if (own !== null && !own.isDirectory()) {
      return yield* new NoteSyncError({ reason: "folder-is-worktree" });
    }
    // The default folder is among T3 Code's own files, whatever holds those.
    if (!folder.isDefault) {
      for (let at = NodePath.dirname(folder.root); ; at = NodePath.dirname(at)) {
        if ((yield* statOf(NodePath.join(at, ".git"))) !== null) {
          return yield* new NoteSyncError({ reason: "folder-in-repository" });
        }
        if (NodePath.dirname(at) === at) break;
      }
    }
    for (const { workspaceRoot } of yield* openProjects) {
      const root = yield* Effect.promise(() => realPath(workspaceRoot).catch(() => workspaceRoot));
      if (
        isWithinRoot(path, root, folder.root) ||
        (!folder.isDefault && isWithinRoot(path, folder.root, root))
      ) {
        return yield* new NoteSyncError({ reason: "folder-is-project" });
      }
    }
  });
  const openProjects = projects
    .list()
    .pipe(Effect.mapError((cause) => new NoteSyncError({ reason: "failed", cause })));

  const checkNotProject = Effect.fn("NoteSync.checkNotProject")(function* (url: string) {
    const wanted = normalizeGitRemoteUrl(url);
    const keys = yield* Effect.forEach(
      yield* openProjects,
      ({ workspaceRoot }) =>
        identities.resolve(workspaceRoot).pipe(
          Effect.map((identity) =>
            identity === null
              ? []
              : [identity.canonicalKey, normalizeGitRemoteUrl(identity.locator.remoteUrl)],
          ),
          Effect.orElseSucceed(() => []),
        ),
      { concurrency: 4 },
    );
    if (keys.flat().includes(wanted)) {
      return yield* new NoteSyncError({ reason: "repository-is-project" });
    }
  });

  /** What a vault that already is this repository last had in common with it. */
  const vaultBase = Effect.fn("NoteSync.vaultBase")(function* (
    folder: NotesFolder,
    repository: NoteRepository,
    url: string,
    branch: string,
  ) {
    const none = new Map<string, BaseFile>();
    const wanted = normalizeGitRemoteUrl(url);
    const remote = (yield* vaultRemotes(folder, repository)).find(
      (candidate) => normalizeGitRemoteUrl(candidate.url) === wanted,
    );
    if (remote === undefined) return none;
    const common = (yield* repository.inFolder(folder.root, "commonVersion", [
      "merge-base",
      "HEAD",
      `refs/remotes/${remote.name}/${branch}`,
    ])).trim();
    if (!/^[0-9a-f]{40}$/.test(common)) return none;
    const { files } = parseTree(
      yield* repository.inFolder(folder.root, "commonFiles", ["ls-tree", "-r", "-z", "-l", common]),
    );
    const contents = yield* repository.read(
      files.filter((file) => isNoteName(file.path) && file.size <= SYNCED_FILE_MAX_BYTES),
      folder.root,
    );
    yield* repository.keep(contents.values());
    return new Map(
      files.map((file) => [
        nameKey(file.path),
        { path: file.path, local: file.oid, remote: file.oid },
      ]),
    );
  });

  const examine = Effect.fn("NoteSync.examine")(function* (
    input: NoteSyncPreviewInput,
    newId: string,
  ) {
    const folder = yield* currentFolder;
    yield* checkFolder(folder);
    const old = store.get(folder.key);
    let linkId = newId;
    let url: string | null = null;
    let branch = DEFAULT_BRANCH;
    if (input.kind === "create") {
      if (!/^(?:[\w-]+\/)?(?!\.{1,2}$)[\w.-]{1,100}$/.test(input.name)) {
        return yield* new NoteSyncError({ reason: "address-invalid" });
      }
    } else {
      const address = noteRepositoryAddress(input.address, protocols);
      if ("reason" in address) return yield* new NoteSyncError({ reason: address.reason });
      yield* checkNotProject(address.url);
      url = address.url;
      if (old !== null && normalizeGitRemoteUrl(old.url) === normalizeGitRemoteUrl(url)) {
        linkId = old.id;
      }
    }
    const repository = yield* openRepository(linkId);
    let tree = EMPTY_TREE;
    if (url !== null) {
      const reached = yield* eitherWay(url, repository.remoteBranch);
      url = reached.url;
      branch = reached.value ?? DEFAULT_BRANCH;
      const tip = reached.value === null ? null : yield* repository.fetch(url, branch);
      if (tip !== null) tree = yield* repository.tree(tip);
      if (
        linkId !== old?.id &&
        !holdsNotes([...tree.files.map((file) => file.path), ...tree.others])
      ) {
        return yield* new NoteSyncError({ reason: "repository-is-code" });
      }
    }
    const remote = sortRemote(tree, platform);
    const known =
      url === null
        ? new Map<string, BaseFile>()
        : linkId === old?.id
          ? yield* store.readBase(linkId)
          : yield* vaultBase(folder, repository, url, branch);
    const local = yield* scanLocal(brain, folder, new Map(), known, remote.files);
    // Only what both sides still have: linking adds and joins, and never deletes.
    const base = new Map(
      [...known].filter(([key]) => local.files.has(key) && remote.files.has(key)),
    );
    const visibility = url === null ? ("private" as const) : yield* visibilityOf(url);
    const steps = planWith(local, remote, base);
    const isNote = ({ path: name }: { readonly path: string }) => isNoteName(name);
    let same = 0;
    let different = 0;
    let joined = 0;
    for (const [key, file] of local.files) {
      const there = remote.files.get(key);
      if (isNote(file) && file.oid !== null && there?.oid === file.oid) same += 1;
    }
    const withheldPaths: string[] = [];
    const skipped = [...remote.skipped, ...local.skipped];
    const outgoing = steps.flatMap((step) =>
      step.kind === "send" || step.kind === "join" ? [step] : [],
    );
    const ignored = yield* repository
      .ignored(
        folder.root,
        outgoing.flatMap((step) => (step.remote === null ? [step.local.path] : [])),
        yield* ignoreRules(repository, folder.root, tree),
      )
      .pipe(
        Effect.when(Effect.sync(() => folder.state === "ready")),
        Effect.map((found) => (found._tag === "Some" ? found.value : new Set<string>())),
      );
    for (const step of steps) {
      if (step.kind === "write" && step.expected !== null && isNote(step)) joined += 1;
    }
    for (const step of outgoing) {
      if (!isNote(step.local)) continue;
      if (ignored.has(step.local.path)) {
        skipped.push({ path: step.local.path, reason: "ignored" });
        continue;
      }
      if (step.remote !== null && step.remote.oid === step.local.oid) continue;
      const here = yield* brain
        .readBytes(
          NodePath.join(folder.root, step.local.path),
          step.local.path,
          SYNCED_FILE_MAX_BYTES,
        )
        .pipe(
          Effect.map(noteText),
          Effect.orElseSucceed(() => null),
        );
      if (here === null) continue;
      if ([step.local.path, here].some(looksLikeSecret)) withheldPaths.push(step.local.path);
      if (step.remote === null) continue;
      const ids = [step.remote.oid, ...(base.get(step.key) ? [base.get(step.key)!.remote] : [])];
      const contents = yield* repository.read(
        ids.map((oid) => ({ oid, size: remote.sizes.get(oid) ?? SYNCED_FILE_MAX_BYTES })),
      );
      const [there, before] = ids.map((oid) => {
        const bytes = contents.get(oid);
        const text = bytes === undefined ? null : noteText(bytes);
        return text === null ? null : plainText(text);
      });
      if (there === null || there === undefined) continue;
      const ours = plainText(here);
      if (ours === there) same += 1;
      else if ((yield* joinTexts(repository, ours, before ?? null, there)) === null) different += 1;
      else joined += 1;
    }
    const found: Omit<NoteSyncPreview, "id"> = {
      kind: input.kind,
      repository: input.kind === "create" ? input.name : url!,
      visibility,
      directory: folder.directory,
      here: [...local.files.values()].filter(isNote).length,
      there: remote.notes,
      same,
      different,
      joined,
      withheld: withheldPaths.slice(0, NOTE_SYNC_LIST_LIMIT).map(withheldNote),
      withheldTotal: withheldPaths.length,
      ...listSkipped(skipped),
    };
    return {
      input,
      preview: { id: Buffer.from(yield* random.randomBytes(12)).toString("hex"), ...found },
      reviewed: { found, steps },
      key: folder.key,
      expiresAt: (yield* Clock.currentTimeMillis) + PREVIEW_LIFETIME_MS,
      linkId,
      url,
      branch,
      base,
      withheldKeys: new Map(
        withheldPaths.map((name) => [withheldId(nameKey(name)), nameKey(name)]),
      ),
    } satisfies Prepared;
  });

  const prepare = Effect.fn("NoteSync.prepare")(function* (input: NoteSyncPreviewInput) {
    const newId = Buffer.from(yield* random.randomBytes(12)).toString("hex");
    // Nothing would ever use what a refused preview downloaded, and code can be large.
    const next = yield* examine(input, newId).pipe(Effect.onError(() => discard(newId)));
    yield* forgetPrepared;
    prepared = next;
    return next.preview;
  });

  const preview: NoteSync["Service"]["preview"] = Effect.fn("NoteSync.preview")(
    function* (input) {
      return yield* preparing.withPermit(prepare(input));
    },
    Effect.catchTags({ SecondBrainOperationError: (error) => Effect.fail(folderError(error)) }),
  );

  const discard = (linkId: string) =>
    Effect.suspend(() => {
      if (repositoryOf?.id === linkId) repositoryOf = null;
      return store.discard(linkId);
    });

  /** Drops the download of a preview that led to no link. */
  const forgetPrepared = Effect.suspend(() => {
    const old = prepared;
    prepared = null;
    if (old === null || store.get(old.key)?.id === old.linkId) return Effect.void;
    return discard(old.linkId);
  });

  const create = Effect.fn("NoteSync.create")(function* (name: string) {
    const created = yield* providers.get(GITHUB).pipe(
      Effect.flatMap((provider) =>
        provider.createRepository({
          cwd: config.stateDir,
          repository: name,
          visibility: "private",
        }),
      ),
      Effect.mapError((cause) => new NoteSyncError({ reason: "create-failed", cause })),
    );
    const address = noteRepositoryAddress(created.url, protocols);
    if ("reason" in address) return yield* new NoteSyncError({ reason: "create-failed" });
    return address.url;
  });

  const connect: NoteSync["Service"]["connect"] = Effect.fn("NoteSync.connect")(function* (input) {
    yield* preparing.withPermit(
      Effect.gen(function* () {
        const chosen = prepared;
        const folder = yield* currentFolder;
        if (
          chosen === null ||
          chosen.preview.id !== input.previewId ||
          chosen.key !== folder.key ||
          chosen.expiresAt < (yield* Clock.currentTimeMillis)
        ) {
          return yield* new NoteSyncError({ reason: "preview-expired" });
        }
        const { visibility } = chosen.preview;
        if (visibility !== "private" && !input.acceptsVisibility) {
          return yield* new NoteSyncError({ reason: "needs-confirmation" });
        }
        // Looked at again: the notes, the repository and who can read it can all have changed since,
        // and what the user agreed to was only what the preview showed.
        const latest = yield* examine(chosen.input, chosen.linkId).pipe(
          Effect.catchTags({
            SecondBrainOperationError: (error) => Effect.fail(folderError(error)),
          }),
        );
        if (latest.key !== chosen.key || !Equal.equals(latest.reviewed, chosen.reviewed)) {
          yield* forgetPrepared;
          return yield* new NoteSyncError({ reason: "preview-expired" });
        }
        const isNew = chosen.url === null;
        const old = store.get(folder.key);
        yield* Effect.gen(function* () {
          const url = chosen.url ?? (yield* create(chosen.preview.repository));
          // A sync still going on would write what it knows over the new link's.
          if (running !== null) yield* Fiber.interrupt(running);
          yield* turn.withPermit(
            Effect.gen(function* () {
              yield* store.writeBase(chosen.linkId, chosen.base);
              yield* store.modify(folder.key, (link) => ({
                id: chosen.linkId,
                url,
                webUrl: webUrlOf(url),
                visibility,
                branch: chosen.branch,
                enabled: true,
                lastSyncedAt: null,
                conflicts: link?.id === chosen.linkId ? link.conflicts : [],
                released: input.released.flatMap((id) => chosen.withheldKeys.get(id) ?? []),
              }));
            }),
          );
        }).pipe(isNew ? Effect.uninterruptible : (effect) => effect);
        prepared = null;
        visibilityAt = yield* Clock.currentTimeMillis;
        failures = 0;
        if (old !== null && old.id !== chosen.linkId) yield* store.discard(old.id);
        yield* switchTo(folder.key);
        yield* update({ problem: null, retryAt: null, restored: false, syncing: true });
        yield* request;
      }),
    );
    return yield* state;
  });

  const disconnect = Effect.gen(function* () {
    const folder = yield* currentFolder;
    yield* store.modify(folder.key, (link) => (link === null ? null : { ...link, enabled: false }));
    if (running !== null) yield* Fiber.interrupt(running);
    yield* switchTo(folder.key);
    yield* SubscriptionRef.set(progress, { ...IDLE, key: folder.key });
    return yield* state;
  });

  const now: NoteSync["Service"]["now"] = Effect.fn("NoteSync.now")(function* (input) {
    if (input.ifStale === true) yield* requestIfStale;
    else yield* sync({ shown: true });
    return yield* state;
  });

  const release: NoteSync["Service"]["release"] = Effect.fn("NoteSync.release")(function* (input) {
    const folder = yield* currentFolder;
    const { withheld } = yield* SubscriptionRef.get(progress);
    const keys = withheld.map(nameKey).filter((key) => input.ids.includes(withheldId(key)));
    yield* store.modify(folder.key, (link) =>
      link === null ? null : { ...link, released: [...new Set([...link.released, ...keys])] },
    );
    yield* sync({ shown: true });
    return yield* state;
  });

  const dismiss: NoteSync["Service"]["dismiss"] = Effect.fn("NoteSync.dismiss")(function* (id) {
    const folder = yield* currentFolder;
    yield* store.modify(folder.key, (link) =>
      link === null
        ? null
        : { ...link, conflicts: link.conflicts.filter((conflict) => conflict.id !== id) },
    );
    // The link is no part of the progress, so this is what tells the other clients.
    yield* update({});
    return yield* state;
  });

  const repositories = providers.get(GITHUB).pipe(
    Effect.flatMap(
      (provider) => provider.listRepositories?.({ cwd: config.stateDir }) ?? Effect.succeed([]),
    ),
    Effect.map((found) => ({
      repositories: found.map((repository) => ({
        name: repository.nameWithOwner,
        address: repository.url,
        visibility: repository.visibility,
      })),
    })),
    Effect.mapError((cause) => new NoteSyncError({ reason: "accounts-unavailable", cause })),
  );

  // Before the loop, so it runs after the loop stopped: the last edits go up when the app closes.
  yield* Effect.addFinalizer(() =>
    Effect.suspend(() => (changedAt === null ? Effect.void : attempt({ shown: false }))).pipe(
      Effect.interruptible,
      Effect.timeoutOption("3 seconds"),
      Effect.asVoid,
    ),
  );

  yield* brain.activity.pipe(
    Stream.drop(1),
    Stream.runForEach(() =>
      Effect.gen(function* () {
        const at = yield* Clock.currentTimeMillis;
        changedAt ??= at;
        changeDueAt = Math.min(at + CHANGE_DELAY_MS, changedAt + CHANGE_LIMIT_MS);
        yield* Queue.offer(wake, undefined);
      }),
    ),
    Effect.forkScoped,
  );

  yield* Effect.gen(function* () {
    const at = yield* Clock.currentTimeMillis;
    const wait = Math.min(dueAt, changeDueAt) - at;
    if (wait > 0) {
      yield* Queue.take(wake).pipe(Effect.timeoutOption(Math.min(wait, INTERVAL_MS)));
      return;
    }
    if (dueAt > at) {
      changeDueAt = Number.POSITIVE_INFINITY;
      const pending = yield* countPending().pipe(Effect.orElseSucceed(() => 0));
      yield* update({ pending });
      if (pending === 0) changedAt = null;
      // A failed sync keeps its own pace, however often a note is saved.
      if (pending === 0 || failures > 0) return;
    }
    dueAt = at + INTERVAL_MS;
    yield* sync({ shown: false });
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("The notes sync stopped for a moment.", { cause }).pipe(
        Effect.andThen(Effect.sleep(INTERVAL_MS)),
      ),
    ),
    Effect.forever,
    Effect.forkScoped,
  );

  return NoteSync.of({
    state,
    changes: Stream.unwrap(
      requestIfStale.pipe(
        Effect.as(
          Stream.merge(
            SubscriptionRef.changes(progress).pipe(Stream.map(() => undefined)),
            brain.activity.pipe(Stream.map(() => undefined)),
          ).pipe(
            Stream.mapEffect(() => state),
            Stream.changesWith((left, right) => JSON.stringify(left) === JSON.stringify(right)),
          ),
        ),
      ),
    ),
    repositories,
    preview,
    connect,
    now,
    disconnect,
    release,
    dismiss,
  });
});

const listSkipped = (skipped: ReadonlyArray<NoteSyncSkipped>) => ({
  skipped: skipped
    .slice(0, NOTE_SYNC_LIST_LIMIT)
    .map(({ path, reason }) => ({ path: safePath(path), reason })),
  skippedTotal: skipped.length,
});

export const layer = Layer.effect(NoteSync, make);
