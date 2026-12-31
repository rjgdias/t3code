import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ReviewDiffPreviewInput, ReviewDiffPreviewResult } from "@t3tools/contracts/review";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { reviewEnvironment } from "../../state/review";
import { CodeChanges } from "./CodeChanges";

type Preview = AsyncResult.AsyncResult<ReviewDiffPreviewResult, Error>;

const environmentId = EnvironmentId.make("local");
const ignoreWhitespace = DEFAULT_CLIENT_SETTINGS.diffIgnoreWhitespace;
const input: ReviewDiffPreviewInput = {
  cwd: "/project",
  sourceKind: "working-tree",
  ignoreWhitespace,
  metadataOnly: true,
  localOnly: true,
};

const patchOf = (path: string) =>
  `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n+line of ${path}\n`;
const preview = (paths: ReadonlyArray<string>, incomplete = false): ReviewDiffPreviewResult => ({
  cwd: input.cwd,
  generatedAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
  sources: [
    {
      id: "working-tree",
      kind: "working-tree",
      title: "Uncommitted",
      baseRef: "HEAD",
      headRef: null,
      diff: paths.map(patchOf).join(""),
      diffHash: paths.join(),
      truncated: false,
      files: paths.map((path) => ({ path, previousPath: null, additions: 1, deletions: 0 })),
    },
  ],
  ...(incomplete ? { incomplete } : {}),
});
const waiting = (value: ReviewDiffPreviewResult): Preview =>
  AsyncResult.success(value, { waiting: true });
const failedAfter = (value: ReviewDiffPreviewResult): Preview =>
  AsyncResult.fail(new Error("git stopped"), {
    previousSuccess: Option.some(AsyncResult.success(value)),
  });

/** The lines of one file, as the diff asks for them. */
const patchQuery = (path: string) =>
  reviewEnvironment.diffFilePatch({
    environmentId,
    input: {
      cacheKey: JSON.stringify([
        environmentId,
        input.cwd,
        "working-tree",
        "HEAD",
        null,
        "HEAD",
        ignoreWhitespace,
      ]),
      preview: input,
      request: {
        cwd: input.cwd,
        baseRef: "HEAD",
        ignoreWhitespace,
        localOnly: true,
        file: { path, previousPath: null, sourceKind: "working-tree" },
      },
    },
  });

async function mount(initial: Preview, file: string | null = null) {
  const registries: Array<AtomRegistry.AtomRegistry> = [];
  // Each answer is a registry of its own, so nothing asks a server.
  const view = (answer: Preview) => {
    const registry = AtomRegistry.make({
      initialValues: [
        [reviewEnvironment.diffPreview({ environmentId, input }), answer],
        ...["new.txt", "tracked.txt"].map(
          (path) => [patchQuery(path), AsyncResult.success(preview([path]).sources[0]!)] as const,
        ),
      ],
    });
    registries.push(registry);
    return (
      <RegistryContext.Provider value={registry}>
        <div className="flex h-150 w-250 flex-col">
          <CodeChanges
            target={{ environmentId, cwd: input.cwd, commit: null }}
            size="medium"
            file={file}
            onFile={() => {}}
            onHistory={() => {}}
            onEditor={null}
          />
        </div>
      </RegistryContext.Provider>
    );
  };
  const screen = await render(view(initial));
  return {
    screen,
    set: (next: Preview) => screen.rerender(view(next)),
    [Symbol.asyncDispose]: async () => {
      await screen[Symbol.asyncDispose]();
      for (const registry of registries) registry.dispose();
    },
  };
}

it("says everything is committed only once new files were looked for", async () => {
  await using view = await mount(waiting(preview([], true)));
  const { screen } = view;
  const committed = screen.getByText("Everything is committed");
  await expect.element(screen.getByText("Reading the changes…")).toBeVisible();
  expect(committed.query()).toBeNull();

  await view.set(failedAfter(preview([], true)));
  await expect.element(screen.getByText("The repository could not be read")).toBeVisible();
  expect(committed.query()).toBeNull();

  await view.set(failedAfter(preview([])));
  await expect.element(screen.getByText("The repository could not be read")).toBeVisible();
  expect(committed.query()).toBeNull();

  await view.set(AsyncResult.success(preview([])));
  await expect.element(committed).toBeVisible();
});

it("says that a list still lacks the new files, or that they could not be read", async () => {
  await using view = await mount(waiting(preview(["tracked.txt"], true)));
  const { screen } = view;
  const looking = screen.getByText("Looking for new files…");
  const failed = screen.getByText("New files could not be read. Refresh to try again.");
  await expect.element(looking).toBeVisible();

  await view.set(failedAfter(preview(["tracked.txt"], true)));
  await expect.element(failed).toBeVisible();
  expect(looking.query()).toBeNull();

  await view.set(AsyncResult.success(preview(["new.txt", "tracked.txt"])));
  await expect.element(failed).not.toBeInTheDocument();
  expect(looking.query()).toBeNull();
});

it("opens the new file of the address when the list that holds it arrives", async () => {
  await using view = await mount(waiting(preview(["tracked.txt"], true)), "new.txt");
  const { screen } = view;
  const toggleOf = (name: RegExp) => screen.getByRole("button", { name });
  await expect.element(toggleOf(/tracked\.txt/).first()).toBeVisible();

  await view.set(AsyncResult.success(preview(["new.txt", "tracked.txt"])));
  await expect.element(screen.getByText("line of new.txt")).toBeVisible();
  expect(screen.getByText("line of tracked.txt").query()).toBeNull();
});
