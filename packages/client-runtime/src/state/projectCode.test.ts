import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  ProjectCodeCommitsInput,
  ProjectCodeCommitsResult,
  ProjectCodeWorktree,
} from "@t3tools/contracts/projectCode";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentThreadShell } from "./models.ts";
import { codeWorktreeRows, joinCommitPages, pickCodeProject } from "./projectCode.ts";

const environmentId = EnvironmentId.make("env");
const projectId = ProjectId.make("p");

describe("pickCodeProject", () => {
  const project = (id: string, extra: object = {}) => ({
    environmentId,
    id: ProjectId.make(id),
    ...extra,
  });
  const projects = [
    project("chats", { isScratch: true }),
    project("old", { archivedAt: "2026-12-01T00:00:00Z" }),
    project("a"),
    project("b"),
    project("c"),
  ];
  const pick = (input: Partial<Parameters<typeof pickCodeProject>[0]>) =>
    pickCodeProject({
      projects,
      chosen: null,
      openThread: null,
      lastSeen: null,
      canRead: () => true,
      ...input,
    })?.id;

  it("goes from what the sidebar shows to the open thread, the last seen and the first", () => {
    const chosen = new Set(["env:b", "env:c"]);
    expect(pick({ chosen, openThread: "env:a", lastSeen: "env:a" })).toBe("b");
    expect(pick({ chosen, openThread: "env:c" })).toBe("c");
    expect(pick({ openThread: "env:b", lastSeen: "env:c" })).toBe("b");
    expect(pick({ openThread: "env:chats", lastSeen: "env:c" })).toBe("c");
    expect(pick({ lastSeen: "env:old" })).toBe("a");
    expect(pick({ chosen: new Set(["env:chats"]) })).toBe("a");
    expect(pick({ projects: projects.slice(0, 2) })).toBeUndefined();
  });

  it("starts where the server can read code, and still offers the others", () => {
    const old = EnvironmentId.make("old-server");
    const mixed = [{ environmentId: old, id: projectId }, project("a")];
    const canRead = (id: EnvironmentId) => id !== old;
    expect(pick({ projects: mixed, canRead })).toBe("a");
    expect(pick({ projects: mixed.slice(0, 1), canRead })).toBe("p");
  });
});

describe("joinCommitPages", () => {
  type Page = ProjectCodeCommitsResult;
  // A page of two, from the newest commit of `head`.
  const page = (head: number, offset: number) => {
    const rest = head - offset;
    return AsyncResult.success({
      commits: [rest, rest - 1]
        .filter((id) => id > 0)
        .map((id) => ({ sha: `${id}`, subject: "", author: "", committedAt: "", isMerge: false })),
      nextCursor: rest > 2 ? `${head}:${offset + 2}` : null,
    } as Page);
  };
  const reader =
    (head: number, missing: (cursor: string) => boolean = () => false) =>
    ({ cursor }: ProjectCodeCommitsInput) => {
      if (cursor === undefined) return page(head, 0);
      if (missing(cursor)) return AsyncResult.initial<Page>(true);
      const [from, offset] = cursor.split(":").map(Number);
      return page(from!, offset!);
    };
  const shas = (joined: ReturnType<typeof joinCommitPages>) =>
    joined.commits.map(({ sha }) => Number(sha));

  it("lists each commit once, also after new ones", () => {
    expect(shas(joinCommitPages(projectId, 2, reader(5)))).toEqual([5, 4, 3, 2]);
    const all = joinCommitPages(projectId, 9, reader(5));
    expect([shas(all), all.nextCursor]).toEqual([[5, 4, 3, 2, 1], null]);
    expect(shas(joinCommitPages(projectId, 3, reader(6)))).toEqual([6, 5, 4, 3, 2, 1]);
  });

  it("stops at a page on its way, and names one that failed", () => {
    const waiting = joinCommitPages(
      projectId,
      3,
      reader(9, (cursor) => cursor === "9:2"),
    );
    expect(waiting).toMatchObject({ isComplete: false, failed: null, nextCursor: "9:2" });
    expect(shas(waiting)).toEqual([9, 8]);
    const failed = joinCommitPages(projectId, 1, () => AsyncResult.failure(Cause.fail("no")));
    expect(failed).toMatchObject({ isComplete: false, failed: { projectId } });
  });
});

describe("codeWorktreeRows", () => {
  const worktree = (path: string, extra: Partial<ProjectCodeWorktree> = {}) =>
    ({
      path,
      branch: path,
      isProjectFolder: false,
      exists: true,
      changedFiles: 0,
      canReadChanges: true,
      threads: [],
      threadCount: 0,
      ...extra,
    }) as ProjectCodeWorktree;
  const shell = (id: string, extra: object = {}) =>
    ({
      environmentId,
      id: ThreadId.make(id),
      projectId,
      title: `${id} now`,
      worktreePath: `/w/${id}`,
      archivedAt: null,
      settledOverride: null,
      lineage: { relationshipToParent: null },
      latestRun: null,
      latestUserMessageAt: null,
      updatedAt: "2026-12-28T10:00:00Z",
      runtime: null,
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      ...extra,
    }) as unknown as EnvironmentThreadShell;
  const listed = (...ids: string[]) => ({
    threads: ids.map((id) => ({ id: ThreadId.make(id), title: `${id} before` })),
    threadCount: ids.length,
  });

  it("puts the project's folder first, then who needs the user, works or changed files", () => {
    const rows = codeWorktreeRows({
      projectId,
      worktrees: [
        worktree("gone", { exists: false, changedFiles: null }),
        worktree("clean"),
        worktree("unknown", { changedFiles: null }),
        worktree("works", listed("busy")),
        worktree("asks", listed("idle", "asking")),
        worktree("root", { isProjectFolder: true }),
      ],
      threads: [
        shell("busy", { runtime: { status: "running" } }),
        shell("idle"),
        shell("asking", { hasPendingApprovals: true }),
      ],
      people: new Map([[ThreadId.make("busy"), { name: "Ana", face: "f", color: "c" }]]),
    });
    expect(rows.map((row) => row.worktree.path)).toEqual([
      "root",
      "asks",
      "works",
      "unknown",
      "clean",
      "gone",
    ]);
    expect(rows[1]).toMatchObject({ state: "waiting", threadCount: 2 });
    expect(rows[1]!.threads.map(({ title }) => title)).toEqual(["asking now", "idle now"]);
    expect(rows[2]!.threads[0]).toMatchObject({ state: "working", person: { name: "Ana" } });
  });

  it("finds who works in the project's folder among the loaded threads", () => {
    const [root] = codeWorktreeRows({
      projectId,
      worktrees: [worktree("root", { isProjectFolder: true })],
      threads: [
        shell("old", { worktreePath: null }),
        shell("new", { worktreePath: null, updatedAt: "2026-12-29T10:00:00Z" }),
        shell("settled", { worktreePath: null, settledOverride: "settled" }),
        shell("elsewhere"),
        shell("other", { worktreePath: null, projectId: ProjectId.make("other") }),
      ],
      people: new Map(),
    });
    expect(root!.threads.map(({ id }) => id)).toEqual(["new", "old"]);
    expect(root!.threadCount).toBe(2);
  });
});
