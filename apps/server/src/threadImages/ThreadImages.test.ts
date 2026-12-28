import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ThreadImages from "./ThreadImages.ts";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const layerTest = ThreadImages.layer.pipe(
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-thread-images-" })),
  Layer.provideMerge(NodeServices.layer),
);

it.effect("pages the images of threads that still exist, newest first", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { attachmentsDir } = yield* ServerConfig.ServerConfig;
    const images = yield* ThreadImages.ThreadImages;
    for (const [id, deletedAt] of [
      ["Thread-A", null],
      ["gone", "2026-11-05T00:00:00.000Z"],
    ] as const) {
      yield* sql`
        INSERT INTO orchestration_v2_projection_threads (
          thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
          created_at, updated_at, archived_at, deleted_at, payload_json
        ) VALUES (
          ${id}, 'project-1', ${`Title of ${id}`}, 'codex', 'full-access', 'default',
          '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', null, ${deletedAt}, '{}'
        )
      `;
    }
    yield* fileSystem.makeDirectory(attachmentsDir, { recursive: true });
    const write = (name: string, second: number) =>
      Effect.gen(function* () {
        const file = path.join(attachmentsDir, name);
        yield* fileSystem.writeFileString(file, "12345");
        yield* fileSystem.utimes(file, second, second);
      });
    // Two files of one moment, so a page boundary between them must neither skip nor repeat one.
    yield* write(`thread-a-${uuid(1)}.png`, 100);
    yield* write(`thread-a-${uuid(2)}.png`, 200);
    yield* write(`thread-a-${uuid(3)}.webp`, 200);
    yield* write(`thread-a-${uuid(4)}-pdf.pdf`, 300);
    yield* write(`gone-${uuid(5)}.png`, 300);
    yield* write(`pending-${uuid(6)}.png`, 300);
    yield* write(`thread-a-${uuid(7)}.png.part`, 300);

    const first = yield* images.list({ limit: 2 });
    expect(first.images.map((image) => image.attachmentId)).toEqual([
      `thread-a-${uuid(3)}`,
      `thread-a-${uuid(2)}`,
    ]);
    expect(first.images[0]).toMatchObject({
      threadId: "Thread-A",
      threadTitle: "Title of Thread-A",
      extension: ".webp",
      sizeBytes: 5,
      addedAt: "1970-01-01T00:03:20.000Z",
    });
    const next = yield* images.list({ limit: 1, cursor: first.nextCursor! });
    expect(next.images.map((image) => image.attachmentId)).toEqual([`thread-a-${uuid(1)}`]);
    expect(next.nextCursor).toBeNull();

    // Files of threads that are gone fill whole batches before the next image that still has one.
    for (let n = 10; n < 16; n++) yield* write(`gone-${uuid(n)}.png`, 150);
    const past = yield* images.list({ limit: 2 });
    expect(past.nextCursor).not.toBeNull();
    const last = yield* images.list({ limit: 2, cursor: past.nextCursor! });
    expect(last.images.map((image) => image.attachmentId)).toEqual([`thread-a-${uuid(1)}`]);
    expect(last.nextCursor).toBeNull();

    yield* fileSystem.remove(path.join(attachmentsDir, `thread-a-${uuid(3)}.webp`));
    expect((yield* images.list({})).images).toHaveLength(2);
  }).pipe(Effect.provide(layerTest)),
);
