import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import {
  activeTeammateCanvas,
  canvasProjectOf,
  type TeammateCanvas,
  teammateIdOfCard,
} from "@t3tools/client-runtime/teammate-canvas";
import { placeTeammateCards } from "@t3tools/client-runtime/teammate-canvas-layout";
import type { TeammateRequest } from "@t3tools/contracts/teammateRequest";
import { Navigate, useNavigate, useSearch } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { CloudOffIcon, FolderXIcon, NetworkIcon, TriangleAlertIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { isElectron } from "../../../env";
import { useStableCallback } from "../../../hooks/useStableCallback";
import { cn } from "../../../lib/utils";
import { workspaceAreaProps } from "../../../lib/workspaceFocus";
import { useProjects } from "../../../state/entities";
import { useEnvironmentConnected, useEnvironments } from "../../../state/environments";
import {
  type CanvasRequestsStatus,
  useCanvasProjectsReady,
  useRetryTeammates,
  useTeammateCanvas,
} from "../../../state/teammateCanvas";
import { useTeammateEnvironments, useTeammates } from "../../../state/teammates";
import { textDirection } from "../../../textDirection";
import { PageEmptyState } from "../../PageEmptyState";
import { READABLE_MUTED } from "../../secondBrain/readableMuted";
import { SIDEBAR_NAVIGATION_LABELS } from "../../sidebar/navigationEntries";
import { Button } from "../../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { SidebarInset } from "../../ui/sidebar";
import { Toggle } from "../../ui/toggle";
import { WorkspacePageHeader } from "../../WorkspacePageHeader";
import { projectKeyOf } from "../teammateDraft";
import { openTeammateDialog } from "../teammateDialogStore";
import { useCanChangeTeammate } from "../TeammateMenu";
import { CanvasDetail, type CanvasSelection } from "./CanvasDetail";
import {
  readCanvasPlaces,
  readLastCanvas,
  rememberCanvasPlaces,
  rememberLastCanvas,
} from "./canvasMemory";
import { CanvasStage } from "./CanvasStage";

export interface TeammateCanvasSearch {
  readonly env?: string | undefined;
  readonly project?: string | undefined;
}

const Centered = ({ children }: { readonly children: ReactNode }) => (
  <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto scrollbar-gutter-both p-6">
    {children}
  </div>
);

/** The projects that can have a canvas, those with teammates first. */
function useCanvasProjects() {
  const supporting = new Set(useTeammateEnvironments().map(({ environmentId }) => environmentId));
  const staffed = new Set(
    useTeammates().map((entry) =>
      projectKeyOf({ environmentId: entry.environmentId, id: canvasProjectOf(entry) }),
    ),
  );
  const rank = (project: EnvironmentProject) => (staffed.has(projectKeyOf(project)) ? 0 : 1);
  return useProjects()
    .filter(
      (project) =>
        supporting.has(project.environmentId) &&
        (rank(project) === 0 || (project.archivedAt == null && project.isScratch !== true)),
    )
    .toSorted((left, right) => rank(left) - rank(right));
}

function ProjectSelect(props: {
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly project: EnvironmentProject | undefined;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { environments } = useEnvironments();
  const { projects, project } = props;
  const severalEnvironments = new Set(projects.map((one) => one.environmentId)).size > 1;
  return (
    <Select
      value={project === undefined ? null : projectKeyOf(project)}
      onValueChange={(key) => {
        const next = projects.find((one) => projectKeyOf(one) === key);
        if (next) {
          void navigate({
            to: "/canvas",
            search: { env: next.environmentId, project: next.id },
          });
        }
      }}
    >
      <SelectTrigger size="sm" className="min-w-0" aria-label={gt`Project`}>
        <SelectValue dir={textDirection(project?.title ?? "")}>
          {project?.title ?? gt`Choose a project`}
        </SelectValue>
      </SelectTrigger>
      <SelectPopup>
        {projects.map((one) => (
          <SelectItem key={projectKeyOf(one)} value={projectKeyOf(one)} label={one.title}>
            <span className="block truncate" dir={textDirection(one.title)}>
              {one.title}
            </span>
            {severalEnvironments ? (
              <span className="block max-w-72 truncate text-xs text-muted-foreground">
                {
                  environments.find(({ environmentId }) => environmentId === one.environmentId)
                    ?.label
                }
              </span>
            ) : null}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function Invitation({ project }: { readonly project: EnvironmentProject }) {
  const gt = useGT();
  const canCreate = useCanChangeTeammate(project);
  const ref = scopeProjectRef(project.environmentId, project.id);
  return (
    <Centered>
      <PageEmptyState
        icon={<NetworkIcon />}
        title={gt`No teammates in this project yet`}
        description={gt`When there are some, you see here who is working and who asked whom for what.`}
      >
        {canCreate ? (
          <div className="flex flex-wrap justify-center gap-2">
            <Button onClick={() => openTeammateDialog({ kind: "create", project: ref })}>
              <T>New teammate</T>
            </Button>
            <Button
              variant="outline"
              onClick={() => openTeammateDialog({ kind: "team", project: ref })}
            >
              <T>Create a code team</T>
            </Button>
          </div>
        ) : null}
      </PageEmptyState>
    </Centered>
  );
}

const Notice = ({ children }: { readonly children: ReactNode }) => (
  <div
    role="status"
    className="flex flex-wrap items-center gap-2 border-b bg-card px-4 py-2 text-xs text-card-foreground"
  >
    {children}
  </div>
);

/** The drawing with its detail. Mounted once there is something to place, and once per project. */
function CanvasBoard(props: {
  readonly canvasKey: string;
  readonly project: EnvironmentProject;
  readonly canvas: TeammateCanvas;
  readonly requests: ReadonlyArray<TeammateRequest>;
  readonly onlyActive: boolean;
  readonly onShowAll: () => void;
}) {
  const gt = useGT();
  const { canvasKey, project, canvas } = props;
  const boardRef = useRef<HTMLDivElement>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [known, setKnown] = useState(() => readCanvasPlaces(canvasKey));
  const existing = new Set(
    useTeammates()
      .filter((entry) => entry.environmentId === project.environmentId)
      .map(({ teammate }) => teammate.id as string),
  );
  const places = placeTeammateCards({
    cards: canvas.cards,
    lines: canvas.lines,
    known,
    keeps: (cardId) => existing.has(teammateIdOfCard(cardId) ?? ""),
  });
  // A new card keeps the place it got, whatever arrives after it.
  if (places !== known) setKnown(places);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- writes the places to local storage
  useEffect(() => rememberCanvasPlaces(canvasKey, places), [canvasKey, places]);

  const shown = props.onlyActive ? activeTeammateCanvas(canvas) : canvas;
  const cardOf = (id: string) => shown.cards.find((card) => card.id === id);
  const line = shown.lines.find(({ id, kind }) => id === selectedId && kind === "request");
  const card = selectedId === null ? undefined : cardOf(selectedId);
  const selection: CanvasSelection | null =
    card !== undefined
      ? { kind: "card", card }
      : line !== undefined
        ? { kind: "line", line, from: cardOf(line.from)!, to: cardOf(line.to)! }
        : null;
  if (selection === null && selectedId !== null) setSelectedId(null);

  const lastSelected = useRef<string | null>(null);
  const select = (id: string) => {
    lastSelected.current = id;
    // A subagent's line has nothing of its own to tell, so it opens the subagent.
    const called = shown.lines.find((one) => one.id === id && one.kind === "subagent");
    setSelectedId(called?.to ?? id);
  };
  const returnFocus = useStableCallback(() => {
    const board = boardRef.current;
    if (board === null || document.activeElement !== document.body) return;
    const item = [...board.querySelectorAll<HTMLElement>("[data-canvas-item]")].find(
      (element) => element.dataset["canvasItem"] === lastSelected.current,
    );
    (item ?? board.querySelector<HTMLElement>("[data-canvas-stage]"))?.focus({
      preventScroll: true,
    });
  });
  const count = canvas.waitingRequests;
  return (
    <div
      ref={boardRef}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || selection === null) return;
        event.preventDefault();
        event.stopPropagation();
        setSelectedId(null);
      }}
      className="flex min-h-0 flex-1 flex-col @min-[60rem]:flex-row"
    >
      <p role="status" className="sr-only">
        {count === 0
          ? null
          : gt`${plural({ count }, { one: part`${{ count }} request needs you`, other: part`${{ count }} requests need you` })}`}
      </p>
      <CanvasStage
        label={gt`Teammates of ${{ project: project.title }}`}
        cards={shown.cards}
        lines={shown.lines}
        places={places}
        selectedId={selection === null ? null : selectedId}
        onSelect={select}
        onMove={(id, point) => setKnown((current) => ({ ...current, [id]: point }))}
        onArrange={() => {
          const arranged = placeTeammateCards({ ...canvas, known: {}, keeps: () => false });
          setKnown(arranged);
          return arranged;
        }}
      >
        {shown.cards.length === 0 ? (
          <div
            data-canvas-controls
            className="absolute inset-0 flex cursor-default flex-col items-center justify-center gap-3 p-6 text-center text-sm"
          >
            <p>
              <T>No requests are in progress.</T>
            </p>
            <Button size="sm" variant="outline" onClick={props.onShowAll}>
              <T>Show all</T>
            </Button>
          </div>
        ) : null}
      </CanvasStage>
      {selection === null ? null : (
        <CanvasDetail
          selection={selection}
          requests={props.requests}
          project={project}
          onClose={() => setSelectedId(null)}
          onClosed={returnFocus}
        />
      )}
    </div>
  );
}

function RequestsNotice(props: {
  readonly status: CanvasRequestsStatus;
  readonly connected: boolean;
  readonly onRetry: () => void;
}) {
  if (!props.connected) {
    return (
      <Notice>
        <CloudOffIcon aria-hidden className="size-3.5 shrink-0" />
        <T>Not connected. This is the last known state.</T>
      </Notice>
    );
  }
  if (props.status === "outdated") {
    return (
      <Notice>
        <T>Update T3 Code on the server to see the requests between teammates.</T>
      </Notice>
    );
  }
  return props.status === "failed" ? (
    <Notice>
      <T>Could not load the requests between teammates.</T>
      <Button size="xs" variant="outline" onClick={props.onRetry}>
        <T>Try again</T>
      </Button>
    </Notice>
  ) : null;
}

const Loading = () => (
  <Centered>
    <p role="status" className="text-sm text-muted-foreground">
      <T>Loading teammates…</T>
    </p>
  </Centered>
);

function ProjectCanvas(props: {
  readonly project: EnvironmentProject;
  readonly onlyActive: boolean;
  readonly onShowAll: () => void;
}) {
  const gt = useGT();
  const { project } = props;
  const { environmentId } = project;
  const canvasKey = projectKeyOf(project);
  const list = useTeammateEnvironments().find((one) => one.environmentId === environmentId);
  const connected = useEnvironmentConnected(environmentId);
  const retryTeammates = useRetryTeammates(environmentId);
  const { canvas, status, requests, retry } = useTeammateCanvas(environmentId, project.id);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- writes the open canvas to local storage
  useEffect(() => rememberLastCanvas(canvasKey), [canvasKey]);

  if (list?.failed) {
    return (
      <Centered>
        <PageEmptyState
          icon={<TriangleAlertIcon />}
          title={gt`Could not load the canvas`}
          description={gt`The environment did not answer. Reconnect it or try again later.`}
        >
          <Button variant="outline" onClick={retryTeammates}>
            <T>Try again</T>
          </Button>
        </PageEmptyState>
      </Centered>
    );
  }
  if (!list?.loaded) {
    return connected ? (
      <Loading />
    ) : (
      <Centered>
        <PageEmptyState
          icon={<CloudOffIcon />}
          title={gt`This environment is not connected`}
          description={gt`The canvas shows again when it reconnects.`}
        />
      </Centered>
    );
  }
  // Cards are placed around who asked whom, so the requests come first.
  if (status === "loading" && connected) return <Loading />;
  return (
    <>
      <RequestsNotice status={status} connected={connected} onRetry={retry} />
      {canvas.cards.length === 0 ? (
        <Invitation project={project} />
      ) : (
        <CanvasBoard
          canvasKey={canvasKey}
          project={project}
          canvas={canvas}
          requests={requests}
          onlyActive={props.onlyActive}
          onShowAll={props.onShowAll}
        />
      )}
    </>
  );
}

export function TeammateCanvasPage() {
  const gt = useGT();
  const m = useMessages();
  const search = useSearch({ from: "/_chat/canvas" });
  const projects = useCanvasProjects();
  const ready = useCanvasProjectsReady();
  const [onlyActive, setOnlyActive] = useState(false);
  const isChosen = search.env !== undefined && search.project !== undefined;
  const project = isChosen
    ? projects.find((one) => one.environmentId === search.env && one.id === search.project)
    : undefined;
  const last = isChosen ? null : readLastCanvas();
  const start = isChosen
    ? undefined
    : (projects.find((one) => projectKeyOf(one) === last) ?? (ready ? projects[0] : undefined));
  return (
    <SidebarInset
      {...workspaceAreaProps("teammate-canvas", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div
        className={cn(
          "@container flex min-h-0 min-w-0 flex-1 flex-col bg-background",
          READABLE_MUTED,
        )}
      >
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <h1 className="shrink-0 text-sm font-semibold">{m(SIDEBAR_NAVIGATION_LABELS.canvas)}</h1>
          <div className="w-52 min-w-0 shrink [-webkit-app-region:no-drag]">
            {projects.length > 0 ? <ProjectSelect projects={projects} project={project} /> : null}
          </div>
          {project === undefined ? null : (
            <div className="ms-auto shrink-0 [-webkit-app-region:no-drag]">
              <Toggle
                size="sm"
                variant="outline"
                pressed={onlyActive}
                onPressedChange={setOnlyActive}
              >
                <T>Only in progress</T>
              </Toggle>
            </div>
          )}
        </WorkspacePageHeader>
        {project !== undefined ? (
          <ProjectCanvas
            key={projectKeyOf(project)}
            project={project}
            onlyActive={onlyActive}
            onShowAll={() => setOnlyActive(false)}
          />
        ) : start !== undefined ? (
          <Navigate to="/canvas" search={{ env: start.environmentId, project: start.id }} replace />
        ) : !ready ? (
          <Loading />
        ) : (
          <Centered>
            {isChosen && projects.length > 0 ? (
              <PageEmptyState
                icon={<FolderXIcon />}
                title={gt`This project is not available`}
                description={gt`It was removed, or its environment is not connected. Choose another one above.`}
              />
            ) : (
              <PageEmptyState
                icon={<NetworkIcon />}
                title={gt`Nothing to draw yet`}
                description={gt`Add a project to get started.`}
              />
            )}
          </Centered>
        )}
      </div>
    </SidebarInset>
  );
}
