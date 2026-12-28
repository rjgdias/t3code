import * as Schema from "effect/Schema";

import { RunId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const THREAD_ACTIVITY_MAX_THREADS = 100;

export const ThreadActivityListInput = Schema.Struct({});

export const ThreadActivity = Schema.Struct({
  threadId: ThreadId,
  runId: RunId,
  /** One short line of the agent's latest message in this run, without code. */
  text: TrimmedNonEmptyString,
});
export type ThreadActivity = typeof ThreadActivity.Type;

/** Only threads with a run in progress that has said something. */
export const ThreadActivityListResult = Schema.Struct({
  threads: Schema.Array(ThreadActivity),
});
export type ThreadActivityListResult = typeof ThreadActivityListResult.Type;

export class ThreadActivityError extends Schema.TaggedError<ThreadActivityError>()(
  "ThreadActivityError",
  { cause: Schema.optionalKey(Schema.Defect()) },
) {
  override get message(): string {
    return "What the working threads do could not be read.";
  }
}
