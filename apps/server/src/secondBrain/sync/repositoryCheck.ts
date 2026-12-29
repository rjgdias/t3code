import type { NoteSyncErrorReason, NoteSyncProblem } from "@t3tools/contracts/secondBrainSync";

import { isNoteName } from "../notePaths.ts";

/** Files besides notes that a vault keeps next to them. Only versioned ones are synced. */
const ATTACHMENT =
  /\.(?:png|jpe?g|gif|webp|svg|bmp|avif|heic|pdf|mp3|m4a|ogg|wav|flac|webm|mp4|mov|mkv|canvas|base)$/i;
const PROJECT_FILE =
  /^(?:package\.json|cargo\.toml|go\.mod|pyproject\.toml|pom\.xml|composer\.json|gemfile|cmakelists\.txt|build\.gradle(?:\.kts)?|.*\.(?:sln|csproj|xcodeproj))$/i;
const ABOUT_FILE = /^(?:readme|licen[cs]e|copying)(?:\.\w+)?$/i;

export const isHiddenPath = (path: string) => path.split("/").some((name) => name.startsWith("."));
export const isAttachment = (path: string) => ATTACHMENT.test(path) && !isHiddenPath(path);

/**
 * Whether a repository can be one of notes: an empty one, one that only says what it is, a vault,
 * or one where notes and what goes with them are at least half of the files.
 */
export function holdsNotes(paths: ReadonlyArray<string>): boolean {
  if (paths.some((path) => path.startsWith(".obsidian/"))) return true;
  if (paths.some((path) => PROJECT_FILE.test(path))) return false;
  const visible = paths.filter((path) => !isHiddenPath(path));
  if (visible.every((path) => ABOUT_FILE.test(path))) return true;
  const kept = visible.filter((path) => isNoteName(path) || isAttachment(path));
  return kept.length * 2 >= visible.length;
}

/**
 * The address as it is kept and shown, or why it cannot be used. Remote helpers (`ext::`), local
 * paths and anything git would read as an option run programs or leave the network, so they never
 * get as far as git. `protocols` is what git itself is told to allow.
 */
export function noteRepositoryAddress(
  input: string,
  protocols: string,
): { readonly url: string } | { readonly reason: NoteSyncErrorReason } {
  const address = input.trim();
  const invalid = { reason: "address-invalid" } as const;
  if (address === "" || /^-|[\s\p{Cc}]/u.test(address)) return invalid;
  const allowed = protocols.split(":");
  if (/^https:\/\//i.test(address) || /^ssh:\/\//i.test(address)) {
    const url = URL.parse(address);
    if (url === null || url.hostname === "" || url.hostname.startsWith("-")) return invalid;
    if (url.pathname.replaceAll("/", "") === "") return invalid;
    const isSsh = url.protocol === "ssh:";
    if (url.password !== "" || url.search !== "" || (!isSsh && url.username !== "")) {
      return { reason: "address-has-login" };
    }
    if (url.hash !== "" || url.username.startsWith("-")) return invalid;
    return { url: address };
  }
  if (/^https?:\/\/[^/]*@/i.test(address)) return { reason: "address-has-login" };
  if (/^file:\/\//i.test(address)) return allowed.includes("file") ? { url: address } : invalid;
  if (/^[\w.][\w.-]*@[A-Za-z0-9[][\w.:[\]-]*:(?![:/]{2})[^\s:][^\s]*$/.test(address)) {
    return { url: address };
  }
  return invalid;
}

const PATTERNS: ReadonlyArray<readonly [RegExp, NoteSyncProblem]> = [
  [/host key verification failed|no \S+ host key is known/i, "host-key"],
  [
    /could not resolve (?:host|proxy)|couldn't connect|failed to connect|could not connect|connection (?:was )?(?:timed out|refused|reset|closed|aborted)|network is (?:unreachable|down)|no route to host|temporary failure in name|name or service not known|operation (?:timed out|too slow)|recv failure|early eof|unexpected disconnect|returned error: 5\d\d/i,
    "offline",
  ],
  [
    /returned error: 403|permission to \S+ denied|write access to repository not granted|denied to|protected branch|GH0\d\d|not allowed to push|hook declined|read[- ]only/i,
    "no-access",
  ],
  [
    /authentication failed|could not read (?:username|password)|terminal prompts disabled|permission denied|invalid (?:credentials|username)|returned error: 401|no supported authentication/i,
    "sign-in",
  ],
  [/repository \S* ?not found|returned error: 404|not appear to be a git repo/i, "not-found"],
];

/** What git's own message means for the user. The message itself is never kept: it can hold a login. */
export const problemOf = (stderr: string): NoteSyncProblem =>
  PATTERNS.find(([pattern]) => pattern.test(stderr))?.[1] ?? "failed";
