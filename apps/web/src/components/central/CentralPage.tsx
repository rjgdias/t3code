import {
  centralBoardWaiting,
  type CentralJob,
  centralJobs,
  centralSummary,
  type DeliverySummary,
  deliverySummary,
  qualitySummary,
} from "@t3tools/client-runtime/central";
import type { FactoryState } from "@t3tools/client-runtime/factory";
import { maestroOf } from "@t3tools/client-runtime/maestro";
import type { TeammateEntry } from "@t3tools/client-runtime/state/teammates";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProjectRuleKind } from "@t3tools/contracts/projectRules";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { Num, part, Plural, plural, T, useGT, useMessages, Var } from "gt-react";
import {
  CloudOffIcon,
  CrownIcon,
  MessageSquareIcon,
  PanelRightIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { type ReactNode, useId, useState } from "react";

import { isElectron } from "../../env";
import { useNowMinute } from "../../hooks/useNowMinute";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { useProjects } from "../../state/entities";
import { useCentralInput } from "../../state/central";
import { useEnvironmentConnected, useEnvironments } from "../../state/environments";
import { useWaitingJobThreads } from "../../state/maestro";
import { useTeammateCanvas } from "../../state/teammateCanvas";
import { useTeammateEnvironments, useTeammates } from "../../state/teammates";
import { useMaestroRevision } from "../chat/maestroRevision";
import { PageEmptyState } from "../PageEmptyState";
import { READABLE_MUTED } from "../secondBrain/readableMuted";
import { SIDEBAR_NAVIGATION_LABELS } from "../sidebar/navigationEntries";
import { useUserName } from "../sidebar/sidebarExtras";
import { openTeammateDialog } from "../teammates/teammateDialogStore";
import { TeammateFace } from "../teammates/TeammateFace";
import { useCanChangeTeammate } from "../teammates/TeammateMenu";
import { useCreateMaestro } from "../teammates/useCreateMaestro";
import { useTeammateActions } from "../teammates/useTeammateActions";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Sheet, SheetPopup, SheetTitle } from "../ui/sheet";
import { SidebarInset } from "../ui/sidebar";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { CentralComposer } from "./CentralComposer";
import { CentralNeeds } from "./CentralNeeds";
import { CentralPanel, type CentralStep, type CentralTab } from "./CentralPanel";
import { CentralTeamMap } from "./CentralTeamMap";
import { RulesPanel } from "./RulesPanel";

export interface CentralSearch {
  readonly environmentId?: EnvironmentId | undefined;
  /** The board when unset. Set, it also opens the panel where the window is too narrow for it. */
  readonly panel?: CentralTab | undefined;
  /** Whose rules show. */
  readonly project?: string | undefined;
  /** The one that is unfolded. */
  readonly rule?: ProjectRuleKind | undefined;
  /** The row of what waits that opens, scrolls into view and gets the focus. */
  readonly need?: string | undefined;
  /** The step of the board that does the same. */
  readonly step?: CentralStep | undefined;
}

export function CentralPage() {
  const search = useSearch({ from: "/_chat/central" });
  const entries = useTeammates();
  const environments = useTeammateEnvironments();
  const maestros = environments.flatMap(
    ({ environmentId }) => maestroOf(entries, environmentId) ?? [],
  );
  const maestro =
    search.environmentId === undefined
      ? maestros[0]
      : maestros.find(({ environmentId }) => environmentId === search.environmentId);
  return (
    <SidebarInset
      {...workspaceAreaProps("central", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div
        className={cn(
          "@container/area flex min-h-0 min-w-0 flex-1 flex-col bg-background",
          READABLE_MUTED,
        )}
      >
        {maestro === undefined ? (
          <NoMaestro chosen={search.environmentId} hasOthers={maestros.length > 0} />
        ) : (
          <Central key={maestro.key} maestro={maestro} maestros={maestros} search={search} />
        )}
      </div>
    </SidebarInset>
  );
}

const Centered = ({ children }: { readonly children: ReactNode }) => (
  <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto scrollbar-gutter-both p-6">
    {children}
  </div>
);

function NoMaestro(props: { readonly chosen: string | undefined; readonly hasOthers: boolean }) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const createMaestro = useCreateMaestro();
  const environments = useTeammateEnvironments();
  const concerned = environments.filter(
    ({ environmentId }) => props.chosen === undefined || environmentId === props.chosen,
  );
  const isLoading = concerned.some(({ loaded, failed }) => !loaded && !failed);
  const isDamaged = concerned.some(({ storageProblem }) => storageProblem !== null);
  return (
    <>
      <WorkspacePageHeader electron={isElectron}>
        <h1 className="text-sm font-semibold">{m(SIDEBAR_NAVIGATION_LABELS.central)}</h1>
      </WorkspacePageHeader>
      <Centered>
        {isLoading ? (
          <p role="status" className="text-sm text-muted-foreground">
            <T>Loading…</T>
          </p>
        ) : isDamaged ? (
          <PageEmptyState
            icon={<TriangleAlertIcon />}
            title={gt`The teammates file is damaged`}
            description={gt`Nothing was changed. Settings, Teammates says how to go on.`}
          >
            <Button variant="outline" onClick={() => void navigate({ to: "/settings/teammates" })}>
              <T>Manage teammates</T>
            </Button>
          </PageEmptyState>
        ) : props.hasOthers ? (
          <PageEmptyState
            icon={<CloudOffIcon />}
            title={gt`This environment has no Maestro`}
            description={gt`It was deleted, or the environment is not connected.`}
          >
            <Button variant="outline" onClick={() => void navigate({ to: "/central", search: {} })}>
              <T>Open the other one</T>
            </Button>
          </PageEmptyState>
        ) : (
          <PageEmptyState
            icon={<CrownIcon />}
            title={gt`No Maestro yet`}
            description={
              createMaestro === null
                ? gt`Connect an environment with a current T3 Code to create one.`
                : gt`It splits what you ask between your teammates, and here you follow it and answer what waits for you.`
            }
          >
            {createMaestro === null ? null : (
              <Button onClick={createMaestro}>
                <T context="title and button, makes the environment's Maestro">
                  Create the Maestro
                </T>
              </Button>
            )}
          </PageEmptyState>
        )}
      </Centered>
    </>
  );
}

function Central(props: {
  readonly maestro: TeammateEntry;
  readonly maestros: ReadonlyArray<TeammateEntry>;
  readonly search: CentralSearch;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { maestro, search } = props;
  const { environmentId } = maestro;
  const { openConversation } = useTeammateActions();
  const connected = useEnvironmentConnected(environmentId);
  const input = useCentralInput(environmentId);
  const { state, entries, factory } = input;
  const waitingThreads = useWaitingJobThreads(environmentId);
  const { canvas, status, retry } = useTeammateCanvas(environmentId, null);
  const jobs = state === null ? null : centralJobs(state, (id) => waitingThreads.has(id), factory);
  const [isNarrow, setIsNarrow] = useState(false);
  const drawer = isNarrow && search.panel !== undefined;
  const tab: CentralTab = search.panel ?? "board";
  const go = (next: Partial<CentralSearch>) =>
    void navigate({ to: "/central", search: { ...search, ...next }, replace: true });
  // The address says that the board was asked for, which is what the sidebar marks.
  const onTab = (next: CentralTab) => go({ panel: next });
  // In a narrow window the panel covers what waits.
  const onNeed = (need: string) => go({ need, ...(isNarrow ? { panel: undefined } : {}) });
  const waiting = jobs === null ? 0 : centralBoardWaiting(jobs);
  const storageProblem = state?.storageProblem ?? null;

  const panel = (
    <CentralPanel
      environmentId={environmentId}
      tab={tab}
      onTab={onTab}
      jobs={jobs}
      entries={entries}
      onNeed={onNeed}
      step={search.step ?? null}
      onStepShown={() => go({ step: undefined })}
      rules={
        <Rules
          maestro={maestro}
          entries={entries}
          projectId={search.project}
          onProject={(project) => go({ project, rule: undefined })}
          rule={search.rule ?? null}
          onRule={(rule) => go({ rule: rule ?? undefined })}
        />
      }
    />
  );
  return (
    <div className="flex min-h-0 flex-1">
      <div className="@container/central flex min-h-0 min-w-0 flex-1 flex-col">
        <WorkspacePageHeader
          electron={isElectron}
          className="justify-end @min-[58rem]/area:pr-(--workspace-gutter-end)!"
        >
          {props.maestros.length > 1 ? (
            <MaestroSelect maestros={props.maestros} maestro={maestro} />
          ) : null}
          <div className="ms-auto flex items-center gap-1 [-webkit-app-region:no-drag]">
            <Button size="sm" variant="ghost" onClick={() => void openConversation(maestro)}>
              <MessageSquareIcon />
              <T>Open conversation</T>
            </Button>
            <span className="@min-[58rem]/area:hidden">
              <Button
                size="sm"
                variant="outline"
                aria-haspopup="dialog"
                aria-expanded={drawer}
                onClick={() => go({ panel: tab })}
              >
                <PanelRightIcon className="rtl:-scale-x-100" />
                <T context="button, opens the panel with the jobs and the rules">Panel</T>
                {waiting > 0 ? (
                  <span className="text-warning-foreground tabular-nums">
                    <span aria-hidden>{waiting}</span>
                    <span className="sr-only">
                      {gt`${plural({ count: waiting }, { one: part`${{ count: waiting }} job waits for you`, other: part`${{ count: waiting }} jobs wait for you` })}`}
                    </span>
                  </span>
                ) : null}
              </Button>
            </span>
          </div>
        </WorkspacePageHeader>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="flex min-h-full flex-col gap-5.5 pt-2 pb-5">
            <div className="space-y-5.5 px-4 @min-[47.5rem]/central:px-7.5">
              <Greeting maestro={maestro} jobs={jobs} factory={factory} />
              {connected ? null : (
                <Notice icon={<CloudOffIcon />}>
                  <T>Not connected. This is the last data.</T>
                </Notice>
              )}
              {storageProblem === null ? null : (
                <Notice icon={<TriangleAlertIcon />}>
                  <T>The file with the plans has a problem, so some of them may be missing.</T>
                </Notice>
              )}
              {status === "failed" && connected ? (
                <Notice icon={<TriangleAlertIcon />}>
                  <T>Could not load the requests between teammates.</T>
                  <Button size="xs" variant="outline" onClick={retry}>
                    <T>Try again</T>
                  </Button>
                </Notice>
              ) : null}
              <CentralNeeds
                {...input}
                environmentId={environmentId}
                maestro={maestro}
                need={search.need ?? null}
                onNeedShown={() => go({ need: undefined })}
                onRevise={(plan) => {
                  useMaestroRevision.setState({ planId: plan.id });
                  void openConversation(maestro);
                }}
              />
            </div>
            <Team maestro={maestro} entries={entries}>
              <CentralTeamMap
                environmentId={environmentId}
                canvas={canvas}
                entries={entries}
                factory={factory}
                onNeed={onNeed}
              />
            </Team>
          </div>
        </div>
        <div className="shrink-0 px-4 pt-2 pb-5 @min-[47.5rem]/central:px-7.5">
          <CentralComposer maestro={maestro} threadId={maestro.teammate.mainThreadId} />
        </div>
      </div>
      <aside
        aria-label={gt`Work and rules`}
        // The width at which it shows is in its classes alone. Hidden, it has none.
        ref={(element) =>
          element === null
            ? undefined
            : observeResize(element, ([entry]) => setIsNarrow(entry?.contentRect.width === 0))
        }
        className="hidden w-100 shrink-0 flex-col border-s bg-card/40 @min-[58rem]/area:flex"
      >
        {isElectron ? <div className="drag-region h-(--workspace-topbar-height) shrink-0" /> : null}
        {panel}
      </aside>
      <Sheet
        open={drawer}
        onOpenChange={(open) => {
          if (!open) go({ panel: undefined, rule: undefined });
        }}
      >
        <SheetPopup>
          <SheetTitle className="sr-only">{gt`Work and rules`}</SheetTitle>
          {panel}
        </SheetPopup>
      </Sheet>
    </div>
  );
}

const Notice = (props: { readonly icon: ReactNode; readonly children: ReactNode }) => (
  <div
    role="status"
    className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground [&>svg]:size-4 [&>svg]:shrink-0"
  >
    {props.icon}
    {props.children}
  </div>
);

function MaestroSelect(props: {
  readonly maestros: ReadonlyArray<TeammateEntry>;
  readonly maestro: TeammateEntry;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { environments } = useEnvironments();
  const labelOf = (id: EnvironmentId) =>
    environments.find(({ environmentId }) => environmentId === id)?.label ?? id;
  const { environmentId } = props.maestro;
  return (
    <div className="w-52 min-w-0 [-webkit-app-region:no-drag]">
      <Select
        value={environmentId}
        onValueChange={(id) => {
          if (id !== null) void navigate({ to: "/central", search: { environmentId: id } });
        }}
      >
        <SelectTrigger size="sm" aria-label={gt`Environment`}>
          <SelectValue>{labelOf(environmentId)}</SelectValue>
        </SelectTrigger>
        <SelectPopup>
          {props.maestros.map((one) => (
            <SelectItem key={one.key} value={one.environmentId}>
              {labelOf(one.environmentId)}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}

const STRONG = "font-semibold text-foreground";

function Greeting(props: {
  readonly maestro: TeammateEntry;
  readonly jobs: ReadonlyArray<CentralJob> | null;
  readonly factory: FactoryState | null;
}) {
  const gt = useGT();
  const now = new Date(`${useNowMinute()}:00Z`);
  const hour = now.getHours();
  const { face, color } = props.maestro.teammate;
  const [name] = useUserName();
  const summary = props.jobs === null ? null : centralSummary(props.jobs, now.getTime());
  const delivery = deliverySummary(props.factory, now.getTime());
  const quality = qualitySummary(props.factory, now.getTime());
  const hasQuality = quality.planted !== null || quality.trials > 0;
  return (
    <header className="flex items-center gap-4.5">
      <span className="relative flex shrink-0">
        <TeammateFace
          face={face}
          color={color}
          className="size-14 rounded-2xl @min-[47.5rem]/central:size-18"
        />
        <span className="absolute -end-1.5 -top-2 flex rounded-full bg-background p-1">
          <CrownIcon aria-hidden className="size-4 text-warning-foreground" />
        </span>
      </span>
      <div className="min-w-0">
        <h1 className="text-xl leading-tight font-semibold tracking-tight">
          {hour >= 5 && hour < 12
            ? name
              ? gt`Good morning, ${{ name }}`
              : gt`Good morning`
            : hour >= 12 && hour < 18
              ? name
                ? gt`Good afternoon, ${{ name }}`
                : gt`Good afternoon`
              : name
                ? gt`Good evening, ${{ name }}`
                : gt`Good evening`}
        </h1>
        <p className="mt-1 max-w-[62ch] text-base text-muted-foreground">
          {summary === null ? (
            <T>Loading…</T>
          ) : (
            <>
              {delivery === null ? null : <Delivered {...delivery} />}{" "}
              {summary.done + summary.failed === 0 && delivery === null && !hasQuality ? (
                <T>Nothing finished in the last 24 hours.</T>
              ) : null}{" "}
              {summary.done === 0 ? null : (
                <T>
                  <Plural
                    n={summary.done}
                    one={
                      <>
                        <strong className={STRONG}>
                          <Num>{summary.done}</Num>
                        </strong>{" "}
                        job finished in the last 24 hours.
                      </>
                    }
                  >
                    <strong className={STRONG}>
                      <Num>{summary.done}</Num>
                    </strong>{" "}
                    jobs finished in the last 24 hours.
                  </Plural>
                </T>
              )}{" "}
              {summary.failed === 0 ? null : (
                <T>
                  <Plural
                    n={summary.failed}
                    one={
                      <>
                        <strong className={STRONG}>
                          <Num>{summary.failed}</Num>
                        </strong>{" "}
                        could not be finished.
                      </>
                    }
                  >
                    <strong className={STRONG}>
                      <Num>{summary.failed}</Num>
                    </strong>{" "}
                    could not be finished.
                  </Plural>
                </T>
              )}{" "}
              {summary.working === 0 ? null : (
                <T>
                  <Plural
                    n={summary.working}
                    one={
                      <>
                        <strong className={STRONG}>
                          <Num>{summary.working}</Num>
                        </strong>{" "}
                        is in progress.
                      </>
                    }
                  >
                    <strong className={STRONG}>
                      <Num>{summary.working}</Num>
                    </strong>{" "}
                    are in progress.
                  </Plural>
                </T>
              )}{" "}
              {quality.planted === null ? null : (
                <T>
                  The checks caught{" "}
                  <strong className={STRONG}>
                    <Num>{quality.planted.caught}</Num>
                  </strong>{" "}
                  of <Num>{quality.planted.decided}</Num> planted defects.
                </T>
              )}{" "}
              {quality.trials === 0 ? null : (
                <T>
                  <Plural
                    n={quality.trials}
                    one={
                      <>
                        <strong className={STRONG}>
                          <Num>{quality.trials}</Num>
                        </strong>{" "}
                        rule was tried blind.
                      </>
                    }
                  >
                    <strong className={STRONG}>
                      <Num>{quality.trials}</Num>
                    </strong>{" "}
                    rules were tried blind.
                  </Plural>
                </T>
              )}
            </>
          )}
        </p>
      </div>
    </header>
  );
}

function Delivered({ entered, branch, returned }: DeliverySummary) {
  return (
    <>
      {branch === null ? (
        <T>
          <Plural
            n={entered}
            one={
              <>
                <strong className={STRONG}>
                  <Num>{entered}</Num>
                </strong>{" "}
                change entered its main branch
              </>
            }
          >
            <strong className={STRONG}>
              <Num>{entered}</Num>
            </strong>{" "}
            changes entered their main branch
          </Plural>{" "}
          in the last 24 hours.
        </T>
      ) : (
        <T>
          <Plural
            n={entered}
            one={
              <>
                <strong className={STRONG}>
                  <Num>{entered}</Num>
                </strong>{" "}
                change entered
              </>
            }
          >
            <strong className={STRONG}>
              <Num>{entered}</Num>
            </strong>{" "}
            changes entered
          </Plural>{" "}
          <Var>{branch}</Var> in the last 24 hours.
        </T>
      )}{" "}
      {returned === 0 ? null : (
        <T>
          <Plural
            n={returned}
            one={
              <>
                <strong className={STRONG}>
                  <Num>{returned}</Num>
                </strong>{" "}
                came back.
              </>
            }
          >
            <strong className={STRONG}>
              <Num>{returned}</Num>
            </strong>{" "}
            came back.
          </Plural>
        </T>
      )}
    </>
  );
}

function Team(props: {
  readonly maestro: TeammateEntry;
  readonly entries: ReadonlyArray<TeammateEntry>;
  readonly children: ReactNode;
}) {
  const headingId = useId();
  const canCreate = useCanChangeTeammate({ environmentId: props.maestro.environmentId });
  return (
    <section aria-labelledby={headingId} className="space-y-2.5">
      <h2 id={headingId} className="px-4 text-base font-semibold @min-[47.5rem]/central:px-7.5">
        <T>Your team now</T>
      </h2>
      {props.entries.length > 1 ? (
        props.children
      ) : (
        <div className="space-y-2.5 px-4 text-sm @min-[47.5rem]/central:px-7.5">
          <p className="text-muted-foreground">
            <T>Only the Maestro so far. It needs teammates to give the work to.</T>
          </p>
          {canCreate ? (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => openTeammateDialog({ kind: "create" })}>
                <T>New teammate</T>
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => openTeammateDialog({ kind: "team" })}
              >
                <T>Create a code team</T>
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}

function Rules(props: {
  readonly maestro: TeammateEntry;
  readonly entries: ReadonlyArray<TeammateEntry>;
  readonly projectId: string | undefined;
  readonly onProject: (id: ProjectId) => void;
  readonly rule: ProjectRuleKind | null;
  readonly onRule: (rule: ProjectRuleKind | null) => void;
}) {
  const { maestro, entries } = props;
  const staffed = new Set(
    entries.flatMap((entry) => (entry === maestro ? [] : [entry.teammate.projectId])),
  );
  const projects = useProjects()
    .filter(
      (project) =>
        project.environmentId === maestro.environmentId &&
        project.archivedAt == null &&
        project.isScratch !== true,
    )
    .toSorted((left, right) => Number(staffed.has(right.id)) - Number(staffed.has(left.id)));
  const project = projects.find(({ id }) => id === props.projectId) ?? projects[0];
  if (project === undefined) {
    return (
      <p className="py-4 text-sm text-muted-foreground">
        <T>Rules belong to a project. Add one to get started.</T>
      </p>
    );
  }
  return (
    <RulesPanel
      projects={projects}
      project={project}
      onProject={props.onProject}
      openKind={props.rule}
      onOpenKind={props.onRule}
      interviewer={
        entries.find(
          ({ teammate }) => teammate.projectId === project.id && teammate.role === "planner",
        ) ?? maestro
      }
    />
  );
}
