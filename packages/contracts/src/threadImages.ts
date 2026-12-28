import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const THREAD_IMAGES_PAGE_SIZE = 24;

/** Where the next page starts. Only the server that made one can read it. */
const ThreadImagesCursor = TrimmedNonEmptyString.check(Schema.isMaxLength(400));

export const ThreadImagesListInput = Schema.Struct({
  cursor: Schema.optionalKey(ThreadImagesCursor),
  limit: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(100)),
  ),
});
export type ThreadImagesListInput = typeof ThreadImagesListInput.Type;

export const ThreadImage = Schema.Struct({
  attachmentId: TrimmedNonEmptyString,
  threadId: ThreadId,
  threadTitle: Schema.String,
  /** With its dot, such as `.png`. */
  extension: TrimmedNonEmptyString,
  sizeBytes: NonNegativeInt,
  addedAt: IsoDateTime,
});
export type ThreadImage = typeof ThreadImage.Type;

export const ThreadImagesListResult = Schema.Struct({
  images: Schema.Array(ThreadImage),
  nextCursor: Schema.NullOr(ThreadImagesCursor),
});
export type ThreadImagesListResult = typeof ThreadImagesListResult.Type;

export class ThreadImagesError extends Schema.TaggedError<ThreadImagesError>()(
  "ThreadImagesError",
  { cause: Schema.optionalKey(Schema.Defect()) },
) {
  override get message(): string {
    return "The stored images could not be listed.";
  }
}
