import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";

import { useLocalStorage } from "../../hooks/useLocalStorage";

const EmptyThreadWorkspace = Schema.Struct({
  mode: Schema.optionalKey(Schema.Literals(["local", "worktree"])),
  branch: Schema.optionalKey(Schema.NullOr(Schema.String)),
  startFromOrigin: Schema.optionalKey(Schema.Boolean),
});
/** Where a thread's first turn will run, chosen while the thread had no messages. */
export type EmptyThreadWorkspace = typeof EmptyThreadWorkspace.Type;

const EmptyThreadWorkspaces = Schema.Record(Schema.String, EmptyThreadWorkspace);
type EmptyThreadWorkspaces = typeof EmptyThreadWorkspaces.Type;

const STORAGE_KEY = "t3code:empty-thread-workspaces:v1";
const MAX_THREADS = 50;
const NONE: EmptyThreadWorkspaces = {};

/** Adds to a thread's choice and forgets the threads left alone the longest. */
export function withEmptyThreadWorkspace(
  workspaces: EmptyThreadWorkspaces,
  threadId: ThreadId,
  choice: EmptyThreadWorkspace,
): EmptyThreadWorkspaces {
  const { [threadId]: current, ...others } = workspaces;
  return Object.fromEntries([
    ...Object.entries(others).slice(1 - MAX_THREADS),
    [threadId, { ...current, ...choice }],
  ]);
}

/** Saved, since a reload would otherwise run the first turn in the project's own folder. */
export function useEmptyThreadWorkspaces() {
  const [workspaces, setWorkspaces] = useLocalStorage(STORAGE_KEY, NONE, EmptyThreadWorkspaces);
  return [
    workspaces,
    (threadId: ThreadId, choice: EmptyThreadWorkspace) =>
      setWorkspaces((current) => withEmptyThreadWorkspace(current, threadId, choice)),
  ] as const;
}
