import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  isTeamExpanded,
  limitTeammateRows,
  nextWaitingThread,
  resolveTeammateState,
  type TeamChoice,
  teamChoicesAfterRoute,
  type TeammateEntry,
  teammatesForScope,
  orderTeammates,
} from "@t3tools/client-runtime/state/teammates";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
} from "@t3tools/client-runtime/state/thread-status";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ContextMenuSource } from "@t3tools/contracts/ipc";
import { useNavigate } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages } from "gt-react";
import {
  ChevronDownIcon,
  CircleAlertIcon,
  CrownIcon,
  MoreHorizontalIcon,
  PlusIcon,
  Settings2Icon,
  UsersIcon,
} from "lucide-react";
import { memo, useEffect, useId, useState } from "react";
import { create } from "zustand";

import { contextMenuSourceOf, openContextMenuFromKeyboard } from "../../contextMenuSource";
import { cn } from "../../lib/utils";
import { readThreadShell } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentsWithScope } from "../../state/session";
import { useTeammateEnvironments, useTeammates } from "../../state/teammates";
import { textDirection } from "../../textDirection";
import { useUiStateStore } from "../../uiStateStore";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { SidebarLine } from "../sidebar/SidebarLine";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { Menu, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarGroup, useSidebarMobile } from "../ui/sidebar";
import {
  type SidebarTeammatesProps,
  useMissingTeam,
  useOpenTeammate,
  useOpenWaitingElsewhere,
} from "./sidebarTeammates";
import { openTeammateDialog, projectOfThread } from "./teammateDialogStore";
import { TeammateCrown } from "./TeammateCrown";
import { TeammateFace, TEAMMATE_STATE_LABELS, TeammateStateIcon } from "./TeammateFace";
import { TeammateMenuPopup } from "./TeammateMenu";
import { useCreateMaestro } from "./useCreateMaestro";
import { WaitingElsewhere } from "./WaitingElsewhere";

const COLLAPSED_TEAMMATES = 4;
const COLLAPSED_THREADS = 3;
const ROWS_PER_STEP = 20;

// Kept outside the component: a search or a page change unmounts the section.
const useTeammatesSection = create<{
  readonly limit: number;
  /** By teammate key. A team without a choice opens around the open thread. */
  readonly teams: Readonly<Record<string, TeamChoice>>;
}>(() => ({ limit: COLLAPSED_TEAMMATES, teams: {} }));

const threadKeyOf = (thread: EnvironmentThreadShell) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

const threadState = (thread: EnvironmentThreadShell) =>
  resolveTeammateState([resolveThreadListRowStatus(thread)]);

const rowButtonClassName =
  "flex min-w-0 flex-1 cursor-pointer items-center gap-2 self-stretch rounded-(--control-radius) text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

type ThreadContextMenuHandler = (
  ref: ScopedThreadRef,
  position: { x: number; y: number },
  source: ContextMenuSource,
) => void;

const TeamThreadRow = memo(function TeamThreadRow(props: {
  readonly thread: EnvironmentThreadShell;
  readonly active: boolean;
  readonly onOpen: (ref: ScopedThreadRef) => void;
  readonly onContextMenu: ThreadContextMenuHandler;
}) {
  const gt = useGT();
  const { thread, active } = props;
  const ref = scopeThreadRef(thread.environmentId, thread.id);
  const localLastVisitedAt = useUiStateStore(
    (state) => state.threadLastVisitedAtById[scopedThreadKey(ref)],
  );
  const state = threadState(thread);
  const unread =
    state === "idle" &&
    hasUnseenCompletion({
      ...thread,
      lastVisitedAt: resolveThreadLastVisitedAt(thread.lastVisitedAt, localLastVisitedAt),
    });
  return (
    <li
      className={cn(
        "flex h-7 list-none items-center rounded-(--control-radius) pe-2 hover:bg-sidebar-row-hover",
        active && "bg-sidebar-row-active",
      )}
    >
      <button
        type="button"
        aria-current={active ? "page" : undefined}
        onClick={() => props.onOpen(ref)}
        onKeyDown={openContextMenuFromKeyboard}
        onContextMenu={(event) => {
          event.preventDefault();
          props.onContextMenu(
            ref,
            { x: event.clientX, y: event.clientY },
            contextMenuSourceOf(event),
          );
        }}
        className={cn(
          rowButtonClassName,
          "ps-7.5 text-xs",
          active || unread ? "text-sidebar-foreground" : "text-sidebar-muted-foreground",
          unread && "font-medium",
        )}
      >
        <span className="min-w-0 flex-1 truncate" dir={textDirection(thread.title)}>
          {thread.title || gt`Untitled thread`}
        </span>
        {unread ? (
          <span className="size-1.5 shrink-0 rounded-full bg-success">
            <span className="sr-only">{gt`New result`}</span>
          </span>
        ) : null}
        {state === "idle" ? null : <TeammateStateIcon state={state} />}
      </button>
    </li>
  );
});

function MoreRows(props: {
  readonly collapsedLimit: number;
  readonly limit: number;
  readonly total: number;
  /** Of the rows the list leaves out, those waiting for the user. */
  readonly waiting: number;
  readonly onLimitChange: (limit: number) => void;
}) {
  const gt = useGT();
  const { collapsedLimit, limit, total, waiting } = props;
  if (total <= collapsedLimit) return null;
  const hasMore = total > limit;
  // The first button changes its action in place, so the keyboard focus on it survives the last step.
  return (
    <div className="flex flex-wrap items-center">
      <Button
        size="xs"
        variant="ghost-muted"
        onClick={() => props.onLimitChange(hasMore ? limit + ROWS_PER_STEP : collapsedLimit)}
      >
        {hasMore ? gt`Show more (${{ count: total - limit }})` : <T>Show less</T>}
        {hasMore && waiting > 0 ? (
          <>
            <CircleAlertIcon className="text-warning-foreground" aria-hidden />
            <WaitingCount count={waiting} />
          </>
        ) : null}
      </Button>
      {hasMore && limit > collapsedLimit ? (
        <Button
          size="xs"
          variant="ghost-muted"
          onClick={(event) => {
            const first = event.currentTarget.previousElementSibling;
            if (first instanceof HTMLElement) first.focus();
            props.onLimitChange(collapsedLimit);
          }}
        >
          <T>Show less</T>
        </Button>
      ) : null}
    </div>
  );
}

function WaitingCount({ count }: { readonly count: number }) {
  const gt = useGT();
  return (
    <span className="text-warning-foreground tabular-nums">
      <span aria-hidden>{count}</span>
      <span className="sr-only">
        {gt`${plural({ count }, { one: part`${{ count }} needs you`, other: part`${{ count }} need you` })}`}
      </span>
    </span>
  );
}

function TeamThreads(props: {
  readonly id: string;
  readonly entry: TeammateEntry;
  readonly routeThreadKey: string | null;
  readonly onOpenThread: (ref: ScopedThreadRef) => void;
  readonly onThreadContextMenu: ThreadContextMenuHandler;
}) {
  const gt = useGT();
  const [limit, setLimit] = useState(COLLAPSED_THREADS);
  const { openThreads } = props.entry;
  const isWaiting = (thread: EnvironmentThreadShell) => threadState(thread) === "waiting";
  const shown = limitTeammateRows(openThreads, {
    limit,
    isOpen: (thread) => threadKeyOf(thread) === props.routeThreadKey,
    isWaiting,
  });
  return (
    <ul
      id={props.id}
      aria-label={gt`${{ name: props.entry.teammate.name }}'s team`}
      className="m-0 flex flex-col gap-px p-0"
    >
      {shown.map((thread) => {
        const key = threadKeyOf(thread);
        return (
          <TeamThreadRow
            key={key}
            thread={thread}
            active={key === props.routeThreadKey}
            onOpen={props.onOpenThread}
            onContextMenu={props.onThreadContextMenu}
          />
        );
      })}
      {openThreads.length > COLLAPSED_THREADS ? (
        <li className="list-none ps-5.5">
          <MoreRows
            collapsedLimit={COLLAPSED_THREADS}
            limit={limit}
            total={openThreads.length}
            waiting={openThreads.filter(isWaiting).length - shown.filter(isWaiting).length}
            onLimitChange={setLimit}
          />
        </li>
      ) : null}
    </ul>
  );
}

function TeammateRow(props: {
  readonly entry: TeammateEntry;
  readonly environmentLabel: string | null;
  readonly routeThreadKey: string | null;
  readonly onNavigate: () => void;
  readonly onOpenThread: (ref: ScopedThreadRef) => void;
  readonly onThreadContextMenu: ThreadContextMenuHandler;
}) {
  const gt = useGT();
  const m = useMessages();
  const teamId = useId();
  const { entry, routeThreadKey } = props;
  const { teammate, openThreads, state } = entry;
  const openTeammate = useOpenTeammate();
  const [menuOpen, setMenuOpen] = useState(false);
  const active =
    routeThreadKey === scopedThreadKey(scopeThreadRef(entry.environmentId, teammate.mainThreadId));
  const choice = useTeammatesSection((section) => section.teams[entry.key]);
  const hasThreads = openThreads.length > 0;
  const openThreadKey = openThreads.some((thread) => threadKeyOf(thread) === routeThreadKey)
    ? routeThreadKey
    : null;
  const expanded = hasThreads && isTeamExpanded(choice, openThreadKey);
  const waiting = [...(entry.mainThread === null ? [] : [entry.mainThread]), ...openThreads].filter(
    (thread) => threadState(thread) === "waiting",
  ).length;
  const summary = [
    m(TEAMMATE_STATE_LABELS[state]),
    !entry.connected && state !== "offline" ? m(TEAMMATE_STATE_LABELS.offline) : null,
    waiting > 1
      ? gt`${plural({ count: waiting }, { one: part`${{ count: waiting }} needs you`, other: part`${{ count: waiting }} need you` })}`
      : null,
    hasThreads
      ? gt`${plural({ count: openThreads.length }, { one: part`${{ count: openThreads.length }} open thread`, other: part`${{ count: openThreads.length }} open threads` })}`
      : null,
    props.environmentLabel,
  ]
    .filter((text) => text !== null)
    .join(" · ");
  return (
    <li className="list-none">
      <div
        className={cn(
          "group/teammate flex h-9 items-center gap-1 rounded-(--control-radius) ps-1.5 pe-1 hover:bg-sidebar-row-hover",
          active && "bg-sidebar-row-active",
        )}
        onContextMenu={(event) => {
          event.preventDefault();
          setMenuOpen(true);
        }}
      >
        <SharedTooltipTrigger
          label={summary}
          side="right"
          render={
            <button
              type="button"
              aria-current={active ? "page" : undefined}
              onKeyDown={openContextMenuFromKeyboard}
              onClick={() => {
                props.onNavigate();
                openTeammate(entry);
              }}
              className={rowButtonClassName}
            />
          }
        >
          <TeammateFace face={teammate.face} color={teammate.color} />
          <span
            className="min-w-0 flex-1 truncate text-sm font-medium text-sidebar-foreground"
            dir={textDirection(teammate.name)}
          >
            {teammate.name}
          </span>
          <TeammateCrown entry={entry} className="size-3.5" />
          <TeammateStateIcon state={state} />
        </SharedTooltipTrigger>
        {hasThreads ? (
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-expanded={expanded}
            aria-controls={expanded ? teamId : undefined}
            aria-label={
              expanded
                ? gt`Hide ${{ name: teammate.name }}'s team`
                : gt`${plural({ count: openThreads.length }, { one: part`Show ${{ name: teammate.name }}'s team, ${{ count: openThreads.length }} thread`, other: part`Show ${{ name: teammate.name }}'s team, ${{ count: openThreads.length }} threads` })}`
            }
            onClick={() =>
              useTeammatesSection.setState((section) => ({
                teams: {
                  ...section.teams,
                  [entry.key]: expanded ? { closedOver: openThreadKey } : "open",
                },
              }))
            }
          >
            <ChevronDownIcon className={cn(!expanded && "-rotate-90 rtl:rotate-90")} />
          </Button>
        ) : null}
        <span className="flex shrink-0 opacity-0 group-hover/teammate:opacity-100 focus-within:opacity-100 has-data-popup-open:opacity-100 pointer-coarse:opacity-100">
          <Menu open={menuOpen} onOpenChange={setMenuOpen}>
            <MenuTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt`Actions for ${{ name: teammate.name }}`}
                />
              }
            >
              <MoreHorizontalIcon />
            </MenuTrigger>
            <TeammateMenuPopup entry={entry} />
          </Menu>
        </span>
      </div>
      {expanded ? (
        <TeamThreads
          id={teamId}
          entry={entry}
          routeThreadKey={routeThreadKey}
          onOpenThread={props.onOpenThread}
          onThreadContextMenu={props.onThreadContextMenu}
        />
      ) : null}
    </li>
  );
}

export function TeammatesSection(
  props: SidebarTeammatesProps & {
    readonly onOpenThread: (ref: ScopedThreadRef) => void;
    readonly onThreadContextMenu: ThreadContextMenuHandler;
  },
) {
  const gt = useGT();
  const headingId = useId();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const { environments } = useEnvironments();
  const supporting = useTeammateEnvironments().filter(
    ({ environmentId }) => !props.excludedEnvironmentIds.has(environmentId),
  );
  const canCreate = useEnvironmentsWithScope(supporting, AuthOrchestrationOperateScope).size > 0;
  const scoped = teammatesForScope(
    orderTeammates(
      useTeammates().filter(
        ({ environmentId, teammate }) =>
          !teammate.hidden && !props.excludedEnvironmentIds.has(environmentId),
      ),
      [],
    ),
    props.scopedProjects,
  );
  const { waitingElsewhere } = scoped;
  const entries = [...scoped.maestros, ...scoped.groups.flatMap((group) => group.entries)];
  const missing = useMissingTeam(props.scopedProjects, scoped.groups.length > 0);
  const openWaiting = useOpenWaitingElsewhere();
  const createMaestro = useCreateMaestro(props.excludedEnvironmentIds);
  const limit = useTeammatesSection((section) => section.limit);
  const { routeThreadKey } = props;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Navigation comes from many places, and the store outlives this component.
  useEffect(() => {
    useTeammatesSection.setState((section) => ({
      teams: teamChoicesAfterRoute(section.teams, routeThreadKey),
    }));
  }, [routeThreadKey]);

  const isEmpty = entries.length === 0 && missing === null && waitingElsewhere.length === 0;
  if (isEmpty && !canCreate) return null;

  const closeSheet = () => {
    if (isMobile) setOpenMobile(false);
  };
  const createTeammate = () => {
    closeSheet();
    const thread = routeThreadKey === null ? null : parseScopedThreadKey(routeThreadKey);
    openTeammateDialog({ kind: "create", ...projectOfThread(thread && readThreadShell(thread)) });
  };

  if (isEmpty) {
    return (
      <SidebarGroup>
        <div>
          <Button size="sm" variant="ghost-muted" onClick={createTeammate}>
            <PlusIcon />
            <T>New teammate</T>
          </Button>
        </div>
      </SidebarGroup>
    );
  }

  const holdsRoute = (entry: TeammateEntry) =>
    routeThreadKey !== null &&
    (scopedThreadKey(scopeThreadRef(entry.environmentId, entry.teammate.mainThreadId)) ===
      routeThreadKey ||
      entry.openThreads.some((thread) => threadKeyOf(thread) === routeThreadKey));
  const isWaiting = (entry: TeammateEntry) => entry.state === "waiting";
  const shown = limitTeammateRows(entries, { limit, isOpen: holdsRoute, isWaiting });
  const waiting = entries.filter(isWaiting).length;
  const openNextWaiting = () => {
    const thread = nextWaitingThread(entries, (shell) => threadKeyOf(shell) === routeThreadKey);
    if (thread !== null) props.onOpenThread(scopeThreadRef(thread.environmentId, thread.id));
  };
  const severalEnvironments = new Set(entries.map((entry) => entry.environmentId)).size > 1;

  return (
    <SidebarGroup role="region" aria-labelledby={headingId} data-testid="sidebar-teammates">
      <div className="flex items-center">
        <div id={headingId} className="min-w-0 flex-1">
          <CollapsibleSectionHeader>
            <T>Teammates</T>
          </CollapsibleSectionHeader>
        </div>
        {waiting > 0 ? (
          <SharedTooltipTrigger
            label={gt`Open the next one waiting for you`}
            render={<Button size="xs" variant="ghost-muted" onClick={openNextWaiting} />}
          >
            <WaitingCount count={waiting} />
          </SharedTooltipTrigger>
        ) : null}
        {canCreate ? (
          <SharedTooltipTrigger
            label={gt`New teammate`}
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt`New teammate`}
                onClick={createTeammate}
              />
            }
          >
            <PlusIcon />
          </SharedTooltipTrigger>
        ) : null}
        {createMaestro ? (
          <SharedTooltipTrigger
            label={gt({
              context: "title and button, makes the environment's Maestro",
            })`Create the Maestro`}
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt({
                  context: "title and button, makes the environment's Maestro",
                })`Create the Maestro`}
                onClick={() => {
                  closeSheet();
                  createMaestro();
                }}
              />
            }
          >
            <CrownIcon />
          </SharedTooltipTrigger>
        ) : null}
        <SharedTooltipTrigger
          label={gt`Manage teammates`}
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Manage teammates`}
              onClick={() => {
                closeSheet();
                void navigate({ to: "/settings/teammates" });
              }}
            />
          }
        >
          <Settings2Icon />
        </SharedTooltipTrigger>
      </div>
      <ul className="m-0 flex flex-col gap-px p-0">
        {shown.map((entry) => (
          <TeammateRow
            key={entry.key}
            entry={entry}
            environmentLabel={
              severalEnvironments
                ? (environments.find(({ environmentId }) => environmentId === entry.environmentId)
                    ?.label ?? null)
                : null
            }
            routeThreadKey={routeThreadKey}
            onNavigate={closeSheet}
            onOpenThread={props.onOpenThread}
            onThreadContextMenu={props.onThreadContextMenu}
          />
        ))}
      </ul>
      <MoreRows
        collapsedLimit={COLLAPSED_TEAMMATES}
        limit={limit}
        total={entries.length}
        waiting={waiting - shown.filter(isWaiting).length}
        onLimitChange={(next) => useTeammatesSection.setState({ limit: next })}
      />
      {missing === null ? null : missing.create === null ? (
        <p className="px-2 py-1 text-xs text-sidebar-muted-foreground">
          <T>This project has no team yet</T>
        </p>
      ) : (
        <SidebarLine icon={<UsersIcon />} onClick={missing.create}>
          <T>Create team</T>
        </SidebarLine>
      )}
      {waitingElsewhere.length === 0 ? null : (
        <SidebarLine icon={<CircleAlertIcon />} onClick={() => openWaiting(waitingElsewhere)}>
          <WaitingElsewhere count={waitingElsewhere.length} />
        </SidebarLine>
      )}
    </SidebarGroup>
  );
}
