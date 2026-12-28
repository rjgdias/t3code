import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import { withEmptyThreadWorkspace } from "./emptyThreadWorkspace";

it("adds to a thread's choice and keeps only the latest threads", () => {
  const first = ThreadId.make("thread-0");
  let workspaces = withEmptyThreadWorkspace({}, first, {
    mode: "worktree",
    branch: "main",
    startFromOrigin: true,
  });
  workspaces = withEmptyThreadWorkspace(workspaces, first, { branch: null });
  expect(workspaces[first]).toEqual({ mode: "worktree", branch: null, startFromOrigin: true });
  for (let index = 1; index <= 50; index += 1) {
    workspaces = withEmptyThreadWorkspace(workspaces, ThreadId.make(`thread-${index}`), {
      mode: "local",
    });
  }
  expect(Object.keys(workspaces)).toHaveLength(50);
  expect(workspaces[first]).toBeUndefined();
});
