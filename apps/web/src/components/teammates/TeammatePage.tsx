import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { isGatekeeper } from "@t3tools/client-runtime/factory";
import { formatPendingCount } from "@t3tools/client-runtime/second-brain";
import { teammateKey, type TeammateEntry } from "@t3tools/client-runtime/state/teammates";
import { canvasProjectOf } from "@t3tools/client-runtime/teammate-canvas";
import { memorySuggestions } from "@t3tools/client-runtime/teammate-memory";
import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isMaestro } from "@t3tools/contracts/maestro";
import { TeammateId } from "@t3tools/contracts/teammate";
import { Link, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { msg, type Msg, T, useGT, useMessages } from "gt-react";
import {
  CloudOffIcon,
  MessageSquareIcon,
  NetworkIcon,
  PackageCheckIcon,
  PencilIcon,
  UserRoundXIcon,
  UsersRoundIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { isElectron } from "../../env";
import { cn } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { useProject } from "../../state/entities";
import { useEnvironment, useEnvironmentConnected, useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { secondBrainEnvironment } from "../../state/secondBrain";
import { useEnvironmentScope } from "../../state/session";
import { useTeammate, useTeammateEnvironments } from "../../state/teammates";
import { textDirection } from "../../textDirection";
import { runtimeModeConfig } from "../chat/runtimeModeConfig";
import { PageEmptyState } from "../PageEmptyState";
import { READABLE_MUTED } from "../secondBrain/readableMuted";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarInset } from "../ui/sidebar";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { openTeammateDialog, type RoutinesStart } from "./teammateDialogStore";
import { TeammateCrown } from "./TeammateCrown";
import { TEAMMATE_STATE_LABELS, TeammateFace, TeammateStateIcon } from "./TeammateFace";
import { TeammateMemorySection } from "./TeammateMemorySection";
import { ALL_PROJECTS } from "./canvas/canvasMemory";
import { teammatePageParams, useCanChangeTeammate } from "./TeammateMenu";
import { PageSection } from "./TeammatePageSection";
import { NewRoutineButton, RoutineList, useRoutinePreview } from "./TeammateRoutinesPanel";
import { TeammateConversations, TeammateNow, waitingThreads } from "./TeammateThreads";
import { TEAMMATE_TABS, type TeammatePageSearch, type TeammateTab } from "./teammateTabs";
import { useModelText } from "./useModelText";
import { useTeammateActions } from "./useTeammateActions";

const TAB_LABELS: Readonly<Record<TeammateTab, string | Msg>> = {
  now: msg("Now"),
  conversations: msg("Conversations"),
  routines: msg("Routines"),
  memory: msg({ context: "what a teammate remembers, not a computer's memory" })`Memory`,
  job: msg({ context: "what a teammate is there to do" })`Job`,
};

/** The gatekeeper runs commands and never a model, so it has nothing but its state and its job. */
const tabsOf = ({ teammate }: TeammateEntry): ReadonlyArray<TeammateTab> =>
  isGatekeeper(teammate) ? ["now", "job"] : TEAMMATE_TABS;

const Centered = ({ children }: { readonly children: ReactNode }) => (
  <div className="flex min-h-0 flex-1 items-center justify-center scrollbar-gutter-both overflow-auto p-6">
    {children}
  </div>
);

function TeammateHeader({ entry }: { readonly entry: TeammateEntry }) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, teammate, mainThread, state, connected } = entry;
  const actions = useTeammateActions();
  const canChange = useCanChangeTeammate(entry);
  const { environments } = useEnvironments();
  const project = useProject(
    scopeProjectRef(environmentId, mainThread?.projectId ?? teammate.projectId),
  );
  const model = useModelText(entry);
  const delivers = isGatekeeper(teammate);
  const facts = [
    // The Maestro works for all of them.
    ...(isMaestro(teammate)
      ? []
      : [{ label: gt`Project`, value: project?.title ?? gt`Project removed` }]),
    {
      label: gt`Provider and model`,
      value: delivers ? gt`Uses no model` : model,
    },
    ...(mainThread === null || delivers
      ? []
      : [
          { label: gt`Permission mode`, value: m(runtimeModeConfig[mainThread.runtimeMode].label) },
        ]),
    ...(environments.length > 1
      ? [
          {
            label: gt({ context: "a T3 Code server to pick" })`Environment`,
            value:
              environments.find((candidate) => candidate.environmentId === environmentId)?.label ??
              environmentId,
          },
        ]
      : []),
  ];
  return (
    <header className="flex flex-col gap-4 @min-[45rem]:flex-row @min-[45rem]:items-start">
      <div className="flex min-w-0 flex-1 items-start gap-3 @min-[40rem]:gap-4">
        <TeammateFace
          face={teammate.face}
          color={teammate.color}
          className="size-10 rounded-lg @min-[40rem]:size-12"
        />
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex items-center gap-2">
            <h1
              dir={textDirection(teammate.name)}
              className="min-w-0 text-xl leading-tight font-semibold wrap-anywhere"
            >
              {teammate.name}
            </h1>
            <TeammateCrown entry={entry} className="size-4" />
          </div>
          <p dir="auto" className="line-clamp-2 max-w-[75ch] text-sm text-muted-foreground">
            {teammate.job}
          </p>
          <dl className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <div className="flex items-center gap-1.5">
              <dt className="sr-only">
                <T>State</T>
              </dt>
              <dd className="flex items-center gap-1.5 font-medium text-foreground">
                <span aria-hidden className="flex">
                  <TeammateStateIcon state={state} />
                </span>
                {m(TEAMMATE_STATE_LABELS[state])}
                {!connected && state !== "offline"
                  ? ` · ${m(TEAMMATE_STATE_LABELS.offline)}`
                  : null}
              </dd>
            </div>
            {facts.map(({ label, value }) => (
              <div key={label} className="min-w-0">
                <dt className="sr-only">{label}</dt>
                <dd dir="auto" className="truncate">
                  {value}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap gap-2">
        <Button onClick={() => void actions.openConversation(entry)}>
          {delivers ? <PackageCheckIcon /> : <MessageSquareIcon />}
          {delivers ? (
            <T>Open deliveries</T>
          ) : (
            <T context="verb, opens a teammate's conversation">Chat</T>
          )}
        </Button>
        <Button
          variant="outline"
          disabled={!canChange}
          onClick={() => openTeammateDialog({ kind: "edit", key: entry.key })}
        >
          <PencilIcon />
          <T context="verb, edit a teammate">Edit</T>
        </Button>
        <Button
          variant="outline"
          render={
            <Link
              to="/canvas"
              search={{
                env: environmentId,
                project: isMaestro(teammate) ? ALL_PROJECTS : canvasProjectOf(entry),
              }}
            />
          }
        >
          <NetworkIcon />
          <T>See on the canvas</T>
        </Button>
      </div>
    </header>
  );
}

function TeammateTabs({
  entry,
  tab,
  suggestions,
}: {
  readonly entry: TeammateEntry;
  readonly tab: TeammateTab;
  readonly suggestions: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const tabs = tabsOf(entry);
  const counts: Partial<Record<TeammateTab, { readonly count: number; readonly label: string }>> = {
    now: { count: waitingThreads(entry).length, label: gt`waiting for you` },
    memory: { count: suggestions, label: gt`suggestions waiting` },
  };
  const target = {
    to: "/teammates/$environmentId/$teammateId",
    params: teammatePageParams(entry),
  } as const;
  const content = (item: TeammateTab) => {
    const waiting = counts[item];
    return (
      <>
        {m(TAB_LABELS[item])}
        {waiting !== undefined && waiting.count > 0 ? (
          <>
            <Badge size="sm">{formatPendingCount(waiting.count)}</Badge>
            <span className="sr-only">{waiting.label}</span>
          </>
        ) : null}
      </>
    );
  };
  return (
    <>
      <nav
        aria-label={gt`Sections of ${{ name: entry.teammate.name }}'s page`}
        className="hidden border-b @min-[34rem]:block"
      >
        <ul className="-mb-px flex gap-1">
          {tabs.map((item) => (
            <li key={item}>
              <Link
                {...target}
                search={{ tab: item }}
                resetScroll={false}
                aria-current={item === tab ? "page" : undefined}
                className={cn(
                  "flex h-10 items-center gap-1.5 rounded-t-md border-b-2 border-transparent px-3 text-sm font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  item === tab && "border-foreground text-foreground",
                )}
              >
                {content(item)}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <div className="@min-[34rem]:hidden">
        <Select
          value={tab}
          onValueChange={(next) => {
            if (next !== null && next !== tab)
              void navigate({ ...target, search: { tab: next }, resetScroll: false });
          }}
        >
          <SelectTrigger aria-label={gt`Section`}>
            <SelectValue>
              <span className="flex items-center gap-2">{content(tab)}</span>
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {tabs.map((item) => (
              <SelectItem key={item} value={item}>
                <span className="flex items-center gap-2">{content(item)}</span>
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
    </>
  );
}

function RoutinesSection({ entry }: { readonly entry: TeammateEntry }) {
  const gt = useGT();
  const previewRoutine = useRoutinePreview(entry);
  const open = async (start: RoutinesStart) => {
    const ready =
      start.kind === "test" ? { ...start, preview: await previewRoutine(start.taskId) } : start;
    openTeammateDialog({ kind: "routines", key: entry.key, start: ready, closesWhenDone: true });
  };
  return (
    <PageSection
      title={gt`Routines`}
      description={gt`Work that starts at a set time or when an event arrives, in the main conversation.`}
      action={<NewRoutineButton entry={entry} onOpen={(start) => void open(start)} />}
    >
      <RoutineList entry={entry} onOpen={(start) => void open(start)} />
    </PageSection>
  );
}

function JobSection({ entry }: { readonly entry: TeammateEntry }) {
  const gt = useGT();
  const canChange = useCanChangeTeammate(entry);
  return (
    <PageSection
      title={gt({ context: "what a teammate is there to do" })`Job`}
      description={gt`What it is there to do. It gets this text in every message of its main conversation.`}
      action={
        <Button
          variant="outline"
          disabled={!canChange}
          onClick={() => openTeammateDialog({ kind: "edit", key: entry.key })}
        >
          <PencilIcon />
          <T>Edit job</T>
        </Button>
      }
    >
      <p
        dir={textDirection(entry.teammate.job)}
        className="max-w-[75ch] text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap"
      >
        {entry.teammate.job}
      </p>
    </PageSection>
  );
}

function TeammateContent({
  entry,
  search,
}: {
  readonly entry: TeammateEntry;
  readonly search: TeammatePageSearch;
}) {
  const { environmentId, teammate } = entry;
  const tab = tabsOf(entry).find((one) => one === search.tab) ?? "now";
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const keepsMemory =
    useEnvironment(environmentId)?.serverConfig?.environment.capabilities.teammateMemory === true;
  const query = useEnvironmentQuery(
    canRead && keepsMemory
      ? secondBrainEnvironment.suggestions({ environmentId, input: {} })
      : null,
  );
  const suggestions =
    query.data === null || teammate.memoryFolder === undefined
      ? null
      : memorySuggestions(query.data.suggestions, teammate.memoryFolder);
  return (
    <div
      tabIndex={-1}
      data-workspace-focus-default=""
      className="@container min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <div className="mx-auto flex w-full max-w-280 flex-col gap-6 px-4 pt-6 pb-16 @min-[40rem]:px-6 @min-[60rem]:px-10">
        <TeammateHeader entry={entry} />
        <TeammateTabs entry={entry} tab={tab} suggestions={suggestions?.length ?? 0} />
        {tab === "now" ? (
          <TeammateNow entry={entry} />
        ) : tab === "conversations" ? (
          <TeammateConversations entry={entry} />
        ) : tab === "routines" ? (
          <RoutinesSection entry={entry} />
        ) : tab === "job" ? (
          <JobSection entry={entry} />
        ) : (
          <TeammateMemorySection
            entry={entry}
            canRead={canRead}
            keepsMemory={keepsMemory}
            suggestions={suggestions}
            openSuggestion={search.suggestion}
          />
        )}
      </div>
    </div>
  );
}

function TeammateMissing({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const environment = useEnvironment(environmentId);
  const connected = useEnvironmentConnected(environmentId);
  const list = useTeammateEnvironments().find(
    (candidate) => candidate.environmentId === environmentId,
  );
  const allTeammates = (
    <Button variant="outline" render={<Link to="/settings/teammates" />}>
      <T>See teammates</T>
    </Button>
  );
  const isOld = connected && environment?.serverConfig != null && list === undefined;
  if (list?.loaded) {
    return (
      <PageEmptyState
        icon={<UserRoundXIcon />}
        title={gt`This teammate no longer exists.`}
        description={gt`Its threads and its notes in the Second Brain were kept.`}
      >
        {allTeammates}
      </PageEmptyState>
    );
  }
  if (isOld || list?.failed) {
    return (
      <PageEmptyState
        icon={<UsersRoundIcon />}
        title={isOld ? gt`Teammates are not available here` : gt`Could not load this teammate`}
        description={
          isOld
            ? gt`This environment runs an older T3 Code. Update it to see its teammates.`
            : gt`The environment did not answer. Reconnect it or try again later.`
        }
      >
        {allTeammates}
      </PageEmptyState>
    );
  }
  if (!connected) {
    return (
      <PageEmptyState
        icon={<CloudOffIcon />}
        title={gt`This environment is not connected`}
        description={gt`The teammate shows again when it reconnects.`}
      >
        {allTeammates}
      </PageEmptyState>
    );
  }
  return (
    <p role="status" className="text-sm text-muted-foreground">
      <T>Loading teammate…</T>
    </p>
  );
}

export function TeammatePage() {
  const gt = useGT();
  const params = useParams({ from: "/_chat/teammates/$environmentId/$teammateId" });
  const search = useSearch({ from: "/_chat/teammates/$environmentId/$teammateId" });
  const environmentId = EnvironmentId.make(params.environmentId);
  const entry = useTeammate(teammateKey(environmentId, TeammateId.make(params.teammateId)));
  return (
    <SidebarInset
      {...workspaceAreaProps("teammate", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col bg-background", READABLE_MUTED)}>
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <WorkspaceBreadcrumb ariaLabel={gt`Teammate breadcrumb`} className="flex-1">
            <WorkspaceBreadcrumbItem>
              <Link
                to="/settings/teammates"
                className="rounded-sm outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <T>Teammates</T>
              </Link>
            </WorkspaceBreadcrumbItem>
            {entry === null ? null : (
              <>
                <WorkspaceBreadcrumbSeparator />
                <WorkspaceBreadcrumbItem current>
                  <WorkspaceBreadcrumbText>{entry.teammate.name}</WorkspaceBreadcrumbText>
                </WorkspaceBreadcrumbItem>
              </>
            )}
          </WorkspaceBreadcrumb>
        </WorkspacePageHeader>
        {entry === null ? (
          <Centered>
            <TeammateMissing environmentId={environmentId} />
          </Centered>
        ) : (
          <TeammateContent key={entry.key} entry={entry} search={search} />
        )}
      </div>
    </SidebarInset>
  );
}
