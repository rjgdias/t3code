/** Reads skills from public GitHub repositories, pinned to one commit. Nothing it reads is run. */
import {
  type GitHubSkillFile,
  type GitHubSkillFileContents,
  type GitHubSkillFileInput,
  type GitHubSkillLocation,
  type GitHubSkillPreview,
  SkillsError,
  type SkillsErrorReason,
} from "@t3tools/contracts/agentSkills";
import * as Effect from "effect/Effect";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import {
  areSafeSkillPaths,
  isRunnableFile,
  isSkillDescription,
  isSkillName,
  readSkillDocument,
  skillRisks,
} from "./skillDocument.ts";

const MAX_FILES = 100;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_SKILL_BYTES = 2 * 1024 * 1024;
const MAX_TREE_BYTES = 12 * 1024 * 1024;
const MAX_CHOICES = 100;
/** A branch name can hold slashes, so a link's first parts are tried as one, up to this many. */
const MAX_REF_SEGMENTS = 5;
const REQUEST_TIMEOUT = "10 seconds";
const COMMIT = /^[0-9a-f]{40}$/;
const REPOSITORY_PART = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;

const GitTree = Schema.fromJsonString(
  Schema.Struct({
    truncated: Schema.Boolean,
    tree: Schema.Array(
      Schema.Struct({
        path: Schema.String,
        mode: Schema.String,
        type: Schema.String,
        sha: Schema.String,
        size: Schema.optionalKey(Schema.Number),
      }),
    ),
  }),
);
const decodeGitTree = Schema.decodeUnknownOption(GitTree);

const fail = (reason: SkillsErrorReason) => Effect.fail(new SkillsError({ reason }));

interface SkillLink {
  readonly owner: string;
  readonly repo: string;
  /** The branch, tag or commit and the folder, still joined. Empty for the repository's root. */
  readonly refAndPath: ReadonlyArray<string>;
}

function parseSkillLink(link: string): SkillLink | undefined {
  let url: URL;
  let segments: ReadonlyArray<string>;
  try {
    url = new URL(link.trim());
    segments = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    return undefined;
  }
  if (
    url.protocol !== "https:" ||
    (url.hostname !== "github.com" && url.hostname !== "www.github.com") ||
    url.port !== "" ||
    url.username !== "" ||
    url.password !== ""
  ) {
    return undefined;
  }
  const [owner = "", repoName = "", kind, ...rest] = segments;
  const repo = repoName.replace(/\.git$/, "");
  if (!REPOSITORY_PART.test(owner) || !REPOSITORY_PART.test(repo)) return undefined;
  if (rest.some((segment) => segment === "." || segment === ".." || /[\\/]/.test(segment))) {
    return undefined;
  }
  if (kind === undefined) return { owner, repo, refAndPath: [] };
  if (kind === "tree" && rest.length > 0) return { owner, repo, refAndPath: rest };
  if (kind === "blob" && rest.length > 1 && rest.at(-1) === "SKILL.md") {
    return { owner, repo, refAndPath: rest.slice(0, -1) };
  }
  return undefined;
}

const isLocation = ({ owner, repo, commit, path }: GitHubSkillLocation) =>
  REPOSITORY_PART.test(owner) &&
  REPOSITORY_PART.test(repo) &&
  COMMIT.test(commit) &&
  (path === "" || areSafeSkillPaths([path]));

const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");
const joinPath = (folder: string, file: string) => (folder === "" ? file : `${folder}/${file}`);

/** The body, or undefined once it passes `limit`; it is read no further. */
const readCapped = <E>(body: Stream.Stream<Uint8Array, E>, limit: number) =>
  Effect.suspend(() => {
    const chunks: Array<Uint8Array> = [];
    let size = 0;
    return body.pipe(
      Stream.takeWhile((chunk) => {
        size += chunk.byteLength;
        if (size <= limit) chunks.push(chunk);
        return size <= limit;
      }),
      Stream.runDrain,
      Effect.map(() => {
        if (size > limit) return undefined;
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.byteLength;
        }
        return bytes;
      }),
    );
  });

const textOf = (bytes: Uint8Array): string | undefined => {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text.includes("\0") ? undefined : text;
  } catch {
    return undefined;
  }
};

export const makeGitHubSkills = Effect.gen(function* () {
  const http = yield* HttpClient.HttpClient;
  const digest = yield* Digest.Digest;

  const get = (url: string, limit: number, accept?: string) => {
    const request = HttpClientRequest.get(url);
    return http
      .execute(
        accept === undefined ? request : HttpClientRequest.setHeader(request, "Accept", accept),
      )
      .pipe(
        // A redirect could leave GitHub, or name a repository other than the one shown.
        Effect.provideService(FetchHttpClient.RequestInit, {
          redirect: "manual",
          credentials: "omit",
        }),
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
        Effect.flatMap((response) =>
          response.status === 200
            ? readCapped(response.stream, limit).pipe(
                Effect.map((body) => ({ status: 200, limited: false, body })),
              )
            : Effect.succeed({
                status: response.status,
                limited:
                  response.status === 429 ||
                  (response.status === 403 && response.headers["x-ratelimit-remaining"] === "0"),
                body: undefined,
              }),
        ),
        Effect.timeout(REQUEST_TIMEOUT),
        Effect.tapError((cause) => Effect.logDebug("GitHub request failed", { cause })),
        Effect.mapError(() => new SkillsError({ reason: "github-offline" })),
        Effect.flatMap((response) =>
          response.limited
            ? fail("github-rate-limited")
            : response.status >= 500
              ? fail("github-offline")
              : Effect.succeed(response),
        ),
      );
  };

  const api = (location: { readonly owner: string; readonly repo: string }, path: string) =>
    `https://api.github.com/repos/${location.owner}/${location.repo}/${path}`;

  const resolveCommit = Effect.fnUntraced(function* (link: SkillLink) {
    const attempts =
      link.refAndPath.length === 0
        ? [{ ref: "HEAD", path: "" }]
        : link.refAndPath.slice(0, MAX_REF_SEGMENTS).map((_, index) => ({
            ref: link.refAndPath.slice(0, index + 1).join("/"),
            path: link.refAndPath.slice(index + 1).join("/"),
          }));
    for (const { ref, path } of attempts) {
      if (COMMIT.test(ref)) return { commit: ref, path };
      const response = yield* get(
        api(link, `commits/${encodePath(ref)}`),
        1024,
        "application/vnd.github.sha",
      );
      const commit = response.body && textOf(response.body)?.trim();
      if (commit && COMMIT.test(commit)) return { commit, path };
    }
    return yield* fail("github-not-found");
  });

  const readTree = Effect.fnUntraced(function* (location: GitHubSkillLocation) {
    const response = yield* get(
      api(location, `git/trees/${location.commit}?recursive=1`),
      MAX_TREE_BYTES,
      "application/vnd.github+json",
    );
    if (response.status !== 200) return yield* fail("github-not-found");
    const tree = response.body && decodeGitTree(new TextDecoder().decode(response.body));
    if (tree === undefined) return yield* fail("github-too-large");
    if (Option.isNone(tree)) return yield* fail("github-offline");
    // Part of a tree could leave out the very file that matters.
    if (tree.value.truncated) return yield* fail("github-too-large");
    return tree.value.tree;
  });
  type Tree = Effect.Success<ReturnType<typeof readTree>>;

  /** The folder's files, refused as a whole when one can't be written safely. */
  const folderFiles = Effect.fnUntraced(function* (tree: Tree, folder: string) {
    const prefix = folder === "" ? "" : `${folder}/`;
    const entries = tree.filter(({ path }) => path.startsWith(prefix));
    // Links (120000) and submodules (160000) point outside the files shown.
    if (
      entries.some(({ mode, type }) => type !== "tree" && mode !== "100644" && mode !== "100755")
    ) {
      return yield* fail("github-unsafe-files");
    }
    const files = entries
      .filter(({ type }) => type === "blob")
      .map(({ path, sha, size, mode }): GitHubSkillFile => ({
        path: path.slice(prefix.length),
        sha,
        size: size ?? 0,
        runnable: isRunnableFile(path, mode),
      }));
    if (!areSafeSkillPaths(files.map(({ path }) => path))) {
      return yield* fail("github-unsafe-files");
    }
    if (
      files.length > MAX_FILES ||
      files.some(({ size }) => size > MAX_FILE_BYTES) ||
      files.reduce((total, { size }) => total + size, 0) > MAX_SKILL_BYTES
    ) {
      return yield* fail("github-too-large");
    }
    return files;
  });

  const download = Effect.fnUntraced(function* (
    location: GitHubSkillLocation,
    file: { readonly path: string; readonly sha: string },
  ) {
    const path = encodePath(joinPath(location.path, file.path));
    const response = yield* get(
      `https://raw.githubusercontent.com/${location.owner}/${location.repo}/${location.commit}/${path}`,
      MAX_FILE_BYTES,
    );
    if (response.status !== 200) return yield* fail("github-not-found");
    if (response.body === undefined) return yield* fail("github-too-large");
    const header = new TextEncoder().encode(`blob ${response.body.byteLength}\0`);
    const blob = new Uint8Array(header.byteLength + response.body.byteLength);
    blob.set(header);
    blob.set(response.body, header.byteLength);
    const sha = yield* digest.digest(Digest.sha1, blob).pipe(Effect.map(Hex.encode), Effect.orDie);
    return sha === file.sha ? response.body : yield* fail("github-changed");
  });

  const readDocument = Effect.fnUntraced(function* (bytes: Uint8Array) {
    const text = textOf(bytes);
    const document = text === undefined ? undefined : readSkillDocument(text);
    if (
      text === undefined ||
      document === undefined ||
      !isSkillName(document.name) ||
      !isSkillDescription(document.description)
    ) {
      return yield* fail("github-invalid-skill");
    }
    return { text, document, name: document.name, description: document.description };
  });

  const preview = Effect.fn("GitHubSkills.preview")(function* (url: string) {
    const link = parseSkillLink(url);
    if (link === undefined) return yield* fail("github-url");
    const { commit, path } = yield* resolveCommit(link);
    const requested = { owner: link.owner, repo: link.repo, commit, path };
    const tree = yield* readTree(requested);
    const prefix = path === "" ? "" : `${path}/`;
    const folders = tree
      .filter(
        (entry) =>
          entry.type === "blob" &&
          entry.path.startsWith(prefix) &&
          (entry.path === "SKILL.md" || entry.path.endsWith("/SKILL.md")),
      )
      .map((entry) => entry.path.slice(0, -"/SKILL.md".length));
    const [only] = folders;
    if (only === undefined) return yield* fail("github-no-skill");
    if (!folders.includes(path) && folders.length > 1) {
      return {
        type: "choose",
        ...requested,
        skills: folders.slice(0, MAX_CHOICES).map((folder) => ({
          path: folder,
          url: `https://github.com/${link.owner}/${link.repo}/tree/${commit}/${encodePath(folder)}`,
        })),
      } satisfies GitHubSkillPreview;
    }
    const location = { ...requested, path: folders.includes(path) ? path : only };
    const files = yield* folderFiles(tree, location.path);
    const skillFile = files.find((file) => file.path === "SKILL.md");
    if (skillFile === undefined) return yield* fail("github-no-skill");
    const { text, document, name, description } = yield* readDocument(
      yield* download(location, skillFile),
    );
    return {
      type: "skill",
      ...location,
      name,
      description,
      skillFile: text,
      files,
      risks: skillRisks(document, files),
      nameTaken: false,
    } satisfies GitHubSkillPreview;
  });

  const readFile = Effect.fn("GitHubSkills.readFile")(function* (input: GitHubSkillFileInput) {
    if (!isLocation(input) || !areSafeSkillPaths([input.file])) {
      return yield* fail("github-unsafe-files");
    }
    const text = textOf(yield* download(input, { path: input.file, sha: input.sha }));
    return (text === undefined ? {} : { text }) satisfies GitHubSkillFileContents;
  });

  /** Every file at the commit the user reviewed, read again and checked before any is written. */
  const downloadSkill = Effect.fn("GitHubSkills.downloadSkill")(function* (
    location: GitHubSkillLocation,
  ) {
    if (!isLocation(location)) return yield* fail("github-url");
    const files = yield* folderFiles(yield* readTree(location), location.path);
    const contents = yield* Effect.forEach(
      files,
      (file) => download(location, file).pipe(Effect.map((bytes) => ({ path: file.path, bytes }))),
      { concurrency: 6 },
    );
    const skillFile = contents.find((file) => file.path === "SKILL.md");
    if (skillFile === undefined) return yield* fail("github-no-skill");
    const { name } = yield* readDocument(skillFile.bytes);
    return { name, files: contents };
  });

  return { preview, readFile, downloadSkill };
});
