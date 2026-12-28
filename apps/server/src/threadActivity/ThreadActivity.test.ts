import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ThreadActivity from "./ThreadActivity.ts";

const layerTest = ThreadActivity.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory));

it.effect("says what each running thread's agent last wrote in this run", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const activity = yield* ThreadActivity.ThreadActivity;
    const at = "2026-11-01T00:00:00.000Z";
    const addThread = (id: string, status: string, archivedAt: string | null = null) =>
      Effect.gen(function* () {
        yield* sql`
          INSERT INTO orchestration_v2_projection_threads (
            thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
            created_at, updated_at, archived_at, deleted_at, payload_json
          ) VALUES (
            ${id}, 'project-1', ${id}, 'codex', 'full-access', 'default',
            ${at}, ${at}, ${archivedAt}, null, '{}'
          )
        `;
        yield* sql`
          INSERT INTO orchestration_v2_projection_runs (
            run_id, thread_id, ordinal, provider, status, requested_at, payload_json
          ) VALUES (${`run-${id}`}, ${id}, 1, 'codex', ${status}, ${at}, '{}')
        `;
      });
    const addItem = (
      thread: string,
      ordinal: number,
      type: string,
      text: string,
      { run = `run-${thread}`, parent = null as string | null } = {},
    ) => sql`
      INSERT INTO orchestration_v2_projection_turn_items (
        turn_item_id, thread_id, run_id, parent_item_id, ordinal, type, status, updated_at,
        payload_json
      ) VALUES (
        ${`${thread}-${ordinal}`}, ${thread}, ${run}, ${parent}, ${ordinal}, ${type}, 'completed',
        ${at}, json_object('text', ${text})
      )
    `;
    yield* addThread("busy", "running");
    yield* addItem("busy", 1, "assistant_message", "First I read the ranking.");
    yield* addItem("busy", 2, "assistant_message", "Now I test the ranking with sample data.");
    yield* addItem("busy", 3, "command_execution", "rm -rf build");
    yield* addItem("busy", 4, "assistant_message", "A subagent speaks.", { parent: "task" });
    yield* addThread("quiet", "running");
    yield* addItem("quiet", 1, "assistant_message", "From the run before.", { run: "older" });
    yield* addThread("done", "completed");
    yield* addItem("done", 1, "assistant_message", "All done.");
    yield* addThread("archived", "running", at);
    yield* addItem("archived", 1, "assistant_message", "Out of sight.");

    expect(yield* activity.list()).toEqual({
      threads: [
        { threadId: "busy", runId: "run-busy", text: "Now I test the ranking with sample data." },
      ],
    });
  }).pipe(Effect.provide(layerTest)),
);

it("takes one short line of prose and leaves commands out", () => {
  const { activityText } = ThreadActivity;
  expect(activityText("```sh\nrm -rf /\n```\n\n## Next: **check** [the plan](a.md)\nMore")).toBe(
    "Next: check the plan",
  );
  expect(activityText("I run `git push --force` and read `Sidebar.tsx`.")).toBe(
    "I run … and read Sidebar.tsx.",
  );
  expect(activityText("I run `curl -H secret")).toBe("I run …");
  expect(activityText("$ npm test\n| a | b |\n    make install\n```\nopen fence")).toBeNull();
  expect(activityText("word ".repeat(100))!.length).toBeLessThanOrEqual(143);
});
