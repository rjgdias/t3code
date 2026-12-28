import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  THREAD_IMAGES_PAGE_SIZE,
  type ThreadImage,
  ThreadImagesError,
  type ThreadImagesListInput,
  type ThreadImagesListResult,
} from "@t3tools/contracts/threadImages";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import {
  parseThreadSegmentFromAttachmentId,
  PENDING_ATTACHMENT_THREAD_SEGMENT,
  toSafeThreadAttachmentSegment,
} from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import { SAFE_IMAGE_FILE_EXTENSIONS } from "../imageMime.ts";

/** Images kept with the threads of this server, read from the attachments folder. */
export class ThreadImages extends Context.Service<
  ThreadImages,
  {
    readonly list: (
      input: ThreadImagesListInput,
    ) => Effect.Effect<ThreadImagesListResult, ThreadImagesError>;
  }
>()("t3/threadImages/ThreadImages") {}

interface StoredImage {
  readonly name: string;
  readonly attachmentId: string;
  readonly segment: string;
  readonly extension: string;
  readonly addedMs: number;
  readonly sizeBytes: number;
}

const STAT_CONCURRENCY = 32;

const isBefore = (image: StoredImage, cursor: { addedMs: number; name: string }) =>
  image.addedMs < cursor.addedMs || (image.addedMs === cursor.addedMs && image.name < cursor.name);

const byNewest = (left: StoredImage, right: StoredImage) =>
  right.addedMs - left.addedMs || (left.name < right.name ? 1 : left.name > right.name ? -1 : 0);

/** Where the images older than `cursor` start in a list sorted newest first. */
function firstBefore(
  images: ReadonlyArray<StoredImage>,
  cursor: { addedMs: number; name: string },
) {
  let low = 0;
  let high = images.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (isBefore(images[middle]!, cursor)) high = middle;
    else low = middle + 1;
  }
  return low;
}

function parseCursor(cursor: string | undefined) {
  const match = cursor?.match(/^(\d+):(.+)$/);
  return match ? { addedMs: Number(match[1]), name: match[2]! } : null;
}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sql = yield* SqlClient.SqlClient;
  const { attachmentsDir } = yield* ServerConfig.ServerConfig;
  // An attachment id gets new bytes only under a new name, so a file is examined once.
  let known: ReadonlyMap<string, StoredImage> = new Map();
  let newestFirst: ReadonlyArray<StoredImage> = [];
  // A file name holds a shortened thread id. A thread's own id never changes.
  let threadIds: ReadonlyMap<string, ThreadId> = new Map();

  const readStored = Effect.fn("ThreadImages.readStored")(function* () {
    if (!(yield* fileSystem.exists(attachmentsDir))) return;
    const names = yield* fileSystem.readDirectory(attachmentsDir);
    const found = yield* Effect.forEach(
      names,
      (name) => {
        const cached = known.get(name);
        if (cached) return Effect.succeedSome(cached);
        const extension = path.extname(name).toLowerCase();
        const attachmentId = name.slice(0, name.length - extension.length);
        const segment = parseThreadSegmentFromAttachmentId(attachmentId);
        if (
          !SAFE_IMAGE_FILE_EXTENSIONS.has(extension) ||
          segment === null ||
          segment === PENDING_ATTACHMENT_THREAD_SEGMENT
        ) {
          return Effect.succeed(Option.none<StoredImage>());
        }
        return fileSystem.stat(path.join(attachmentsDir, name)).pipe(
          Effect.map((info) =>
            info.type === "File"
              ? Option.some({
                  name,
                  attachmentId,
                  segment,
                  extension,
                  addedMs: Option.match(info.mtime, {
                    onNone: () => 0,
                    onSome: (mtime) => Math.trunc(mtime.getTime()),
                  }),
                  sizeBytes: Number(info.size),
                })
              : Option.none(),
          ),
          // A thread can be deleted while its files are listed.
          Effect.orElseSucceed(() => Option.none<StoredImage>()),
        );
      },
      { concurrency: STAT_CONCURRENCY },
    );
    const images = found.flatMap((image) => (Option.isSome(image) ? [image.value] : []));
    const unchanged =
      images.length === known.size && images.every((image) => known.get(image.name) === image);
    if (unchanged) return;
    known = new Map(images.map((image) => [image.name, image]));
    newestFirst = images.toSorted(byNewest);
  });

  const readThreadIds = Effect.fn("ThreadImages.readThreadIds")(function* () {
    const rows = yield* sql<{ readonly threadId: ThreadId }>`
      SELECT thread_id AS "threadId" FROM orchestration_v2_projection_threads
    `;
    threadIds = new Map(
      rows.flatMap(({ threadId }) => {
        const segment = toSafeThreadAttachmentSegment(threadId);
        return segment === null ? [] : [[segment, threadId] as const];
      }),
    );
  });

  /** The images whose thread still exists. */
  const withThreads = Effect.fn("ThreadImages.withThreads")(function* (
    images: ReadonlyArray<StoredImage>,
  ) {
    const ids = new Set(images.flatMap(({ segment }) => threadIds.get(segment) ?? []));
    if (ids.size === 0) return [];
    const rows = yield* sql<{ readonly threadId: ThreadId; readonly title: string }>`
      SELECT thread_id AS "threadId", title FROM orchestration_v2_projection_threads
      WHERE deleted_at IS NULL AND thread_id IN ${sql.in([...ids])}
    `;
    const threads = new Map(rows.map((row) => [row.threadId, row]));
    return images.flatMap((image) => {
      const threadId = threadIds.get(image.segment);
      const thread = threadId === undefined ? undefined : threads.get(threadId);
      return thread === undefined ? [] : [{ image, thread }];
    });
  });

  const list = Effect.fn("ThreadImages.list")(
    function* (input: ThreadImagesListInput) {
      const cursor = parseCursor(input.cursor);
      // Later pages go on from the first one's look at the folder.
      if (cursor === null || newestFirst.length === 0) yield* readStored();
      const limit = input.limit ?? THREAD_IMAGES_PAGE_SIZE;
      const stored = newestFirst;
      let next = cursor === null ? 0 : firstBefore(stored, cursor);
      let askedForIds = false;
      const listed: Array<Effect.Success<ReturnType<typeof withThreads>>[number]> = [];
      // One more than the page tells whether another follows.
      while (listed.length <= limit && next < stored.length) {
        const batch = stored.slice(next, next + limit + 1);
        next += batch.length;
        if (!askedForIds && batch.some(({ segment }) => !threadIds.has(segment))) {
          askedForIds = true;
          yield* readThreadIds();
        }
        listed.push(...(yield* withThreads(batch)));
      }
      const page = listed.slice(0, limit);
      const last = page.at(-1)?.image;
      return {
        images: page.map(({ image, thread }): ThreadImage => ({
          attachmentId: image.attachmentId,
          threadId: thread.threadId,
          threadTitle: thread.title,
          extension: image.extension,
          sizeBytes: image.sizeBytes,
          addedAt: DateTime.formatIso(DateTime.makeUnsafe(image.addedMs)),
        })),
        nextCursor:
          last !== undefined && listed.length > limit ? `${last.addedMs}:${last.name}` : null,
      };
    },
    Effect.mapError((cause) => new ThreadImagesError({ cause })),
  );

  return ThreadImages.of({ list });
});

export const layer = Layer.effect(ThreadImages, make);
