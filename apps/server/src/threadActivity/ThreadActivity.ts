import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  THREAD_ACTIVITY_MAX_THREADS,
  ThreadActivityError,
  type ThreadActivityListResult,
} from "@t3tools/contracts/threadActivity";
import { truncate } from "@t3tools/shared/String";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * What working threads do now. Thread shells carry no message text, so that streaming never
 * rewrites them; clients that show this line ask for it every few seconds instead.
 */
export class ThreadActivity extends Context.Service<
  ThreadActivity,
  { readonly list: () => Effect.Effect<ThreadActivityListResult, ThreadActivityError> }
>()("t3/threadActivity/ThreadActivity") {}

const READ_CHARACTERS = 2_000;
const MAX_CHARACTERS = 140;

/** The first line of prose in a message. Code is left out, as it can hold a command. */
export function activityText(markdown: string): string | null {
  let fenced = false;
  for (const line of markdown.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced || /^( {4}|\t|\s*(\$ |[|<>]|::))/.test(line)) continue;
    const text = line
      .replace(/^\s*(#{1,6}|[-*+]|\d+[.)])\s+/, "")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/(`+)(.*?)\1/g, (_match, _ticks, code: string) =>
        /\s/.test(code.trim()) ? "…" : code,
      )
      // Still streaming: the rest of the line is code whose end has not come yet.
      .replace(/`.*$/, "…")
      .replace(/\*\*|__/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (/\p{L}/u.test(text)) return truncate(text, MAX_CHARACTERS);
  }
  return null;
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const list = Effect.fn("ThreadActivity.list")(
    function* () {
      // The status and type lists are spelled as in the partial indexes, which SQLite needs to use
      // them. The conversation index steps over the run's tool calls.
      const rows = yield* sql<{
        readonly threadId: ThreadId;
        readonly runId: RunId;
        readonly text: string | null;
      }>`
        SELECT run.thread_id AS "threadId", run.run_id AS "runId", (
          SELECT substr(json_extract(item.payload_json, '$.text'), 1, ${READ_CHARACTERS})
          FROM orchestration_v2_projection_turn_items AS item
            INDEXED BY orchestration_v2_projection_turn_items_conversation_idx
          WHERE item.thread_id = run.thread_id AND item.run_id = run.run_id
            AND item.type NOT IN (
              'command_execution', 'reasoning', 'file_change', 'file_search', 'web_search', 'dynamic_tool'
            )
            AND item.type = 'assistant_message' AND item.parent_item_id IS NULL
          ORDER BY item.ordinal DESC
          LIMIT 1
        ) AS text
        FROM orchestration_v2_projection_runs AS run
          INDEXED BY orchestration_v2_projection_runs_recovery_idx
        CROSS JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = run.thread_id
        WHERE run.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
          AND run.status IN ('starting', 'running', 'waiting')
          AND thread.deleted_at IS NULL AND thread.archived_at IS NULL
        LIMIT ${THREAD_ACTIVITY_MAX_THREADS}
      `;
      return {
        threads: rows.flatMap(({ threadId, runId, text }) => {
          const line = text === null ? null : activityText(text);
          return line === null ? [] : [{ threadId, runId, text: line }];
        }),
      };
    },
    Effect.mapError((cause) => new ThreadActivityError({ cause })),
  );

  return ThreadActivity.of({ list });
});

export const layer = Layer.effect(ThreadActivity, make);
