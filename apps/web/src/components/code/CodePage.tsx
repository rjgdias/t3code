import { useAtomValue } from "@effect/atom-react";
import { codeProjectKey, isCodeProject } from "@t3tools/client-runtime/state/project-code";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { type Msg, msg, T, useGT, useMessages } from "gt-react";
import {
  ArrowUpCircleIcon,
  CloudOffIcon,
  CodeIcon,
  FolderXIcon,
  GitBranchIcon,
  LockIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useId, useState } from "react";

import { openCommandPalette } from "../../commandPaletteBus";
import { ComposerHandleContext } from "../../composerHandleContext";
import { useOpenInPreferredEditor } from "../../editorPreferences";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useLiveRefresh } from "../../hooks/useLiveRefresh";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { useAllEnvironmentProjectSnapshotsReady, useProjects } from "../../state/entities";
import { useEnvironmentConnectedWithConfig, useEnvironmentLabel } from "../../state/environments";
import { useFilesystemReadAccess } from "../../state/filesystem";
import { projectCodeEnvironment, useProjectCodeEnvironmentIds } from "../../state/projectCode";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { joinHostPath } from "../files/filePath";
import { PageEmptyState } from "../PageEmptyState";
import { PageTabs } from "../PageTabs";
import { READABLE_MUTED } from "../secondBrain/readableMuted";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarInset } from "../ui/sidebar";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { CodeCentered } from "./CodeCentered";
import { CodeChanges } from "./CodeChanges";
import { useCodeDiffQuery } from "./CodeDiff";
import { CodeFiles } from "./CodeFiles";
import { CodeGitStatus, CodeHeader } from "./CodeHeader";
import { CodeHistory } from "./CodeHistory";
import { CODE_TABS, type CodeSearch, type CodeTab } from "./codeSearch";
import { CodeNote, type CodeSize, codeSizeOf, CodeStrip } from "./CodeSplit";
import { CodeWorktrees } from "./CodeWorktrees";
import { readCodeProject, rememberCodeProject } from "./useOpenCodePage";

const TAB_LABELS: Readonly<Record<CodeTab, string | Msg>> = {
  changes: msg({ context: "tab, files that are not in a commit yet" })`Changes`,
  history: msg({ context: "tab, the commits of a branch" })`History`,
  files: msg({ context: "tab, a project's folders and files" })`Files`,
  worktrees: msg({ context: "tab, the project's folders where work goes on" })`In progress`,
};

const NO_EDITORS: [] = [];

export function CodePage() {
  const search = useSearch({ from: "/_chat/code" });
  const navigate = useNavigate();
  const [size, setSize] = useState<CodeSize>("medium");
  const allProjects = useProjects();
  const isReady = useAllEnvironmentProjectSnapshotsReady();
  const projects = allProjects.filter(isCodeProject);
  const asked = projects.find(
    ({ environmentId, id }) => environmentId === search.env && id === search.project,
  );
  // The one in the address may still be on its way.
  const isAwaited = asked === undefined && search.project !== undefined && !isReady;
  const project =
    asked ?? (isAwaited ? null : readCodeProject({ current: null, projects: allProjects }));
  const askedKey = asked === undefined ? null : codeProjectKey(asked);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps this device's storage in step with the address, which links and the Back button change too.
  useEffect(() => {
    if (askedKey !== null) rememberCodeProject(askedKey);
  }, [askedKey]);
  const go = (next: Partial<CodeSearch>) =>
    void navigate({
      to: "/code",
      search: {
        ...search,
        ...(project === null ? {} : { env: project.environmentId, project: project.id }),
        ...next,
      },
      // Going from file to file is reading, not a place to come back to.
      replace: Object.keys(next).every((key) => key === "file"),
    });
  const onProject = (next: EnvironmentProject) => {
    void navigate({
      to: "/code",
      search: { env: next.environmentId, project: next.id, tab: search.tab },
    });
  };
  return (
    <SidebarInset
      {...workspaceAreaProps("code", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div
        ref={(element) =>
          element === null
            ? undefined
            : observeResize(element, ([entry]) =>
                setSize(codeSizeOf(entry?.contentRect.width ?? 0)),
              )
        }
        className={cn("flex min-h-0 min-w-0 flex-1 flex-col bg-background", READABLE_MUTED)}
      >
        {project === null ? (
          <NoProject isLoading={isAwaited || !isReady} />
        ) : (
          <ProjectCode
            key={codeProjectKey(project)}
            project={project}
            projects={projects}
            search={asked === undefined ? { tab: search.tab } : search}
            size={size}
            go={go}
            onProject={onProject}
          />
        )}
      </div>
    </SidebarInset>
  );
}

function NoProject({ isLoading }: { readonly isLoading: boolean }) {
  const gt = useGT();
  return (
    <>
      <CodeHeader
        size="medium"
        projects={[]}
        project={null}
        isChoosing={false}
        onChoosing={() => {}}
        onProject={() => {}}
        isRefreshing={false}
        onRefresh={null}
        onEditor={null}
        onNewThread={null}
      />
      {isLoading ? (
        <CodeNote isLoading>
          <T>Loading…</T>
        </CodeNote>
      ) : (
        <CodeCentered>
          <PageEmptyState
            icon={<CodeIcon />}
            title={gt`No projects yet`}
            description={gt`Add one to see its changes, history and files here.`}
          >
            <Button variant="outline" onClick={() => openCommandPalette({ open: "add-project" })}>
              <T>Add project</T>
            </Button>
          </PageEmptyState>
        </CodeCentered>
      )}
    </>
  );
}

/** What keeps the whole project from showing, which every tab would only repeat. */
function useBlock(props: {
  readonly project: EnvironmentProject;
  readonly isConnected: boolean;
  readonly hasData: boolean;
  readonly onChooseProject: (() => void) | null;
}): ReactNode {
  const gt = useGT();
  const { project, isConnected, hasData, onChooseProject } = props;
  const isSupported = useProjectCodeEnvironmentIds().includes(project.environmentId);
  const access = useFilesystemReadAccess(project.environmentId);
  const label = useEnvironmentLabel(project.environmentId);
  if (!isConnected) {
    return hasData ? null : (
      <PageEmptyState
        icon={<CloudOffIcon />}
        title={gt`Not connected to ${{ environment: label ?? project.environmentId }}`}
        description={gt`The project's code is on that machine. It shows up here once it connects.`}
      >
        {onChooseProject === null ? null : (
          <Button variant="outline" onClick={onChooseProject}>
            <T>Choose another project</T>
          </Button>
        )}
      </PageEmptyState>
    );
  }
  if (!access.isPending && !access.canReadFiles) {
    return (
      <PageEmptyState
        icon={<LockIcon />}
        title={gt`Your access does not allow reading files here`}
        description={gt`Whoever runs this environment can change it.`}
      />
    );
  }
  if (!isSupported) {
    return (
      <PageEmptyState
        icon={<ArrowUpCircleIcon />}
        title={gt`Update this machine's server to see the code`}
        description={gt`The version that runs there cannot read it for this page yet.`}
      />
    );
  }
  return null;
}

function ProjectCode(props: {
  readonly project: EnvironmentProject;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly search: CodeSearch;
  readonly size: CodeSize;
  readonly go: (next: Partial<CodeSearch>) => void;
  readonly onProject: (project: EnvironmentProject) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const { project, search, size, go } = props;
  const { environmentId } = project;
  const input = { projectId: project.id };
  const tab = search.tab ?? "changes";
  const [isChoosing, setIsChoosing] = useState(false);
  const [filesRevision, setFilesRevision] = useState(0);
  const isConnected = useEnvironmentConnectedWithConfig(environmentId);
  const isSupported = useProjectCodeEnvironmentIds().includes(environmentId);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const editors = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.availableEditors,
  );
  const openInPreferredEditor = useOpenInPreferredEditor(environmentId, editors ?? NO_EDITORS);
  const handleNewThread = useNewThreadHandler();

  const overview = useEnvironmentQuery(
    isSupported ? projectCodeEnvironment.overview({ environmentId, input }) : null,
  );
  const ready = overview.data?._tag === "ready" ? overview.data : null;
  // The tabs read the same queries, so asking again here is what refreshes them.
  const commits = useEnvironmentQuery(
    ready !== null && tab === "history"
      ? projectCodeEnvironment.commits({ environmentId, input })
      : null,
  );
  const worktrees = useEnvironmentQuery(
    ready !== null && tab === "worktrees"
      ? projectCodeEnvironment.worktrees({ environmentId, input })
      : null,
  );
  const folder =
    ready === null
      ? null
      : tab === "changes"
        ? ready.workspaceRoot
        : tab === "worktrees" &&
            worktrees.data?.worktrees.some(
              ({ path, canReadChanges, exists }) =>
                path === search.worktree && canReadChanges && exists,
            )
          ? search.worktree!
          : null;
  const changes = useCodeDiffQuery(
    folder === null ? null : { environmentId, cwd: folder, commit: null },
  );
  const reads = [
    overview,
    ...(tab === "history" ? [commits] : tab === "worktrees" ? [worktrees] : []),
    ...(folder === null ? [] : [changes]),
  ];
  // A list that lacks only the new files says so itself, where it is shown.
  const isStale = reads.some(
    (read) =>
      read.error !== null &&
      read.data !== null &&
      !("incomplete" in read.data && read.data.incomplete === true),
  );
  const refresh = () => {
    for (const read of reads) read.refresh();
    setFilesRevision((current) => current + 1);
  };
  useLiveRefresh(refresh, {
    enabled: isConnected && isSupported,
    key: `code:${codeProjectKey(project)}`,
    intervalMs: null,
  });

  const openInEditor =
    canOperate && isConnected && (editors?.length ?? 0) > 0
      ? async (path: string) => {
          const result = await openInPreferredEditor(path);
          if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
          const error = squashAtomCommandFailure(result);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Could not open the editor`,
              description: error instanceof Error ? error.message : undefined,
            }),
          );
        }
      : null;
  const inEditor =
    openInEditor === null
      ? null
      : (path: string, base: string) => void openInEditor(joinHostPath(base, path));
  const inRepository =
    inEditor === null || ready === null
      ? null
      : (path: string) => inEditor(path, ready.repositoryRoot);
  const block = useBlock({
    project,
    isConnected,
    hasData: overview.data !== null,
    onChooseProject: props.projects.length > 1 ? () => setIsChoosing(true) : null,
  });
  const onTab = (next: CodeTab) =>
    go({ tab: next, commit: undefined, worktree: undefined, file: undefined });
  const git = ready === null ? null : <CodeGitStatus overview={ready} />;
  const file = search.file ?? null;

  const content = (() => {
    if (overview.data === null) {
      return overview.error === null ? (
        <CodeNote isLoading>
          <T>Reading the repository…</T>
        </CodeNote>
      ) : (
        <CodeCentered isError>
          <PageEmptyState
            icon={<TriangleAlertIcon />}
            title={gt`The repository could not be read`}
            description={gt`Nothing was changed in it.`}
          >
            <Button variant="outline" onClick={refresh}>
              <T>Try again</T>
            </Button>
          </PageEmptyState>
        </CodeCentered>
      );
    }
    if (overview.data._tag === "missing-folder") {
      return (
        <CodeCentered isError>
          <PageEmptyState
            icon={<FolderXIcon />}
            title={gt`The folder was not found`}
            description={
              <span dir="ltr" className="wrap-anywhere">
                {overview.data.workspaceRoot}
              </span>
            }
          >
            <Button variant="outline" onClick={refresh}>
              <T>Try again</T>
            </Button>
          </PageEmptyState>
        </CodeCentered>
      );
    }
    if (tab === "files") {
      return (
        // No conversation is on screen, so the files menu has none to add to.
        <ComposerHandleContext value={null}>
          <CodeFiles
            project={project}
            size={size}
            file={file}
            onFile={(path) => go({ file: path ?? undefined })}
            onEditor={inEditor === null ? null : (path) => inEditor(path, project.workspaceRoot)}
            revision={filesRevision}
          />
        </ComposerHandleContext>
      );
    }
    if (ready === null) {
      return (
        <CodeCentered>
          <PageEmptyState
            icon={<GitBranchIcon />}
            title={gt`This folder does not use git`}
            description={gt`Its files are still available.`}
          >
            <Button variant="outline" onClick={() => onTab("files")}>
              <T>See the files</T>
            </Button>
          </PageEmptyState>
        </CodeCentered>
      );
    }
    if (tab === "history") {
      return ready.headSha === null ? (
        <CodeCentered>
          <PageEmptyState
            icon={<GitBranchIcon />}
            title={gt`This branch has no commits yet`}
            description={gt`The first one shows up here.`}
          >
            <Button variant="outline" onClick={() => onTab("changes")}>
              <T>See the changes</T>
            </Button>
          </PageEmptyState>
        </CodeCentered>
      ) : (
        <CodeHistory
          environmentId={environmentId}
          projectId={project.id}
          overview={ready}
          size={size}
          commit={search.commit ?? null}
          file={file}
          onCommit={(sha) => go({ commit: sha ?? undefined, file: undefined })}
          onFile={(path) => go({ file: path })}
          onEditor={inRepository}
        />
      );
    }
    if (tab === "worktrees") {
      return (
        <CodeWorktrees
          project={project}
          size={size}
          worktree={search.worktree ?? null}
          file={file}
          onWorktree={(path) => go({ worktree: path ?? undefined, file: undefined })}
          onFile={(path) => go({ file: path })}
          repositoryRoot={ready.repositoryRoot}
          onEditor={inEditor}
        />
      );
    }
    return (
      <CodeChanges
        target={{ environmentId, cwd: ready.workspaceRoot, commit: null }}
        size={size}
        file={file}
        onFile={(path) => go({ file: path ?? undefined })}
        onHistory={() => onTab("history")}
        onEditor={inRepository}
      />
    );
  })();

  return (
    <>
      <CodeHeader
        size={size}
        projects={props.projects}
        project={project}
        isChoosing={isChoosing}
        onChoosing={setIsChoosing}
        onProject={props.onProject}
        isRefreshing={reads.some(({ isPending }) => isPending)}
        onRefresh={isConnected && isSupported ? refresh : null}
        onEditor={openInEditor === null ? null : () => void openInEditor(project.workspaceRoot)}
        onNewThread={
          canOperate && isConnected
            ? () => void handleNewThread(scopeProjectRef(environmentId, project.id))
            : null
        }
      />
      {block !== null ? (
        <CodeCentered>{block}</CodeCentered>
      ) : (
        <>
          {!isConnected ? (
            <CodeStrip>
              <T>Not connected. This is the last data.</T>
            </CodeStrip>
          ) : isStale ? (
            <CodeStrip>
              <T>Could not refresh. This is the last data.</T>
            </CodeStrip>
          ) : null}
          {size === "narrow" && git !== null ? (
            <div className="shrink-0 px-4 pt-2">{git}</div>
          ) : null}
          <div className="flex min-h-11 shrink-0 items-center gap-6 overflow-x-auto border-b border-border/60 px-3 scrollbar-none">
            <PageTabs
              id={id}
              label={gt`Code of ${{ project: project.title }}`}
              tabs={CODE_TABS}
              labels={TAB_LABELS}
              tab={tab}
              onTab={onTab}
            />
            {size === "narrow" ? null : <div className="ms-auto min-w-0 pe-1">{git}</div>}
          </div>
          {ready?.isSubfolder && tab !== "files" ? (
            <p className="flex shrink-0 gap-1 border-b border-border/60 px-4 py-1.5 text-xs text-muted-foreground">
              <span className="shrink-0">
                <T>Showing the whole repository:</T>
              </span>
              <SharedTooltipTrigger
                label={ready.repositoryRoot}
                render={<span dir="ltr" className="truncate" />}
              >
                {ready.repositoryRoot}
              </SharedTooltipTrigger>
            </p>
          ) : null}
          <div
            role="tabpanel"
            id={`${id}-panel`}
            aria-label={m(TAB_LABELS[tab])}
            className="flex min-h-0 min-w-0 flex-1 flex-col"
          >
            {content}
          </div>
        </>
      )}
    </>
  );
}
