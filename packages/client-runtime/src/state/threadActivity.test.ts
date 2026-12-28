import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import { threadActivityText } from "./threadActivity.ts";

it("does not show what an earlier run said while a new one starts", () => {
  const threadId = ThreadId.make("thread");
  const result = { threads: [{ threadId, runId: RunId.make("run-1"), text: "Reading the plan." }] };
  expect(threadActivityText(result, threadId, RunId.make("run-1"))).toBe("Reading the plan.");
  expect(threadActivityText(result, threadId, RunId.make("run-2"))).toBeNull();
  expect(threadActivityText(result, threadId, null)).toBeNull();
  expect(threadActivityText(null, threadId, RunId.make("run-1"))).toBeNull();
});
