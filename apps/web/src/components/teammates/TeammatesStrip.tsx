import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  limitTeammateRows,
  type TeammateEntry,
  type TeammateState,
} from "@t3tools/client-runtime/state/teammates";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { isMaestro } from "@t3tools/contracts/maestro";
import { useNavigate } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CircleAlertIcon,
  CrownIcon,
  EllipsisIcon,
  FolderIcon,
  ListIcon,
  PlusIcon,
  Settings2Icon,
  SmileIcon,
  UsersIcon,
} from "lucide-react";
import { type ComponentProps, Fragment, useRef, useState } from "react";

import { observeSlots } from "../../lib/observeSlots";
import { cn } from "../../lib/utils";
import { readThreadShell } from "../../state/entities";
import { useEnvironmentsWithScope } from "../../state/session";
import { useTeammateEnvironments } from "../../state/teammates";
import { textDirection } from "../../textDirection";
import { useTeammatesView } from "../sidebar/sidebarExtras";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useSidebarMobile } from "../ui/sidebar";
import {
  type SidebarTeammatesProps,
  useMissingTeam,
  useOpenTeammate,
  useOpenWaitingElsewhere,
  useSidebarTeammates,
} from "./sidebarTeammates";
import { openTeammateDialog, projectOfThread } from "./teammateDialogStore";
import { useCrownLabel } from "./TeammateCrown";
import { TeammateFace, TEAMMATE_STATE_LABELS, TeammateStateIcon } from "./TeammateFace";
import { TeammateMenuItems } from "./TeammateMenu";
import { useCreateMaestro } from "./useCreateMaestro";
import { WaitingElsewhere } from "./WaitingElsewhere";

/** Null without a machine that would take a new teammate. */
export function useCreateTeammate(
  excludedEnvironmentIds: ReadonlySet<string>,
  routeThreadKey: string | null,
): (() => void) | null {
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const supporting = useTeammateEnvironments().filter(
    ({ environmentId }) => !excludedEnvironmentIds.has(environmentId),
  );
  if (useEnvironmentsWithScope(supporting, AuthOrchestrationOperateScope).size === 0) return null;
  return () => {
    if (isMobile) setOpenMobile(false);
    const thread = routeThreadKey === null ? null : parseScopedThreadKey(routeThreadKey);
    openTeammateDialog({ kind: "create", ...projectOfThread(thread && readThreadShell(thread)) });
  };
}

/** What both views of the teammates offer besides the teammates themselves. */
export function SidebarTeammatesMenuItems(props: SidebarTeammatesProps) {
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const createTeammate = useCreateTeammate(props.excludedEnvironmentIds, props.routeThreadKey);
  const createMaestro = useCreateMaestro(props.excludedEnvironmentIds);
  const [view, setView] = useTeammatesView();
  return (
    <>
      {createTeammate ? (
        <MenuItem onClick={createTeammate}>
          <PlusIcon />
          <T>New teammate</T>
        </MenuItem>
      ) : null}
      {createMaestro ? (
        <MenuItem
          onClick={() => {
            if (isMobile) setOpenMobile(false);
            createMaestro();
          }}
        >
          <CrownIcon />
          <T context="title and button, makes the environment's Maestro">Create the Maestro</T>
        </MenuItem>
      ) : null}
      <MenuItem onClick={() => setView(view === "rows" ? "faces" : "rows")}>
        {view === "rows" ? <SmileIcon /> : <ListIcon />}
        {view === "rows" ? <T>Show as faces</T> : <T>Show as a list</T>}
      </MenuItem>
      <MenuItem
        onClick={() => {
          if (isMobile) setOpenMobile(false);
          void navigate({ to: "/settings/teammates" });
        }}
      >
        <Settings2Icon />
        <T>Manage teammates</T>
      </MenuItem>
    </>
  );
}

function StateBadge({ state }: { readonly state: TeammateState }) {
  if (state === "idle") return null;
  return (
    <span className="absolute -bottom-0.5 -right-0.5 flex rounded-full bg-sidebar p-px">
      {state === "working" ? (
        <span className="size-2.5 rounded-full border-2 border-info-foreground" />
      ) : (
        <TeammateStateIcon state={state} className="size-3" />
      )}
    </span>
  );
}

function FaceButton({
  entry,
  isOpen,
  project,
  ...props
}: Pick<ComponentProps<"button">, "onClick" | "onContextMenu"> & {
  readonly entry: TeammateEntry;
  readonly isOpen: boolean;
  /** Named only while the teams of several projects show. */
  readonly project: string | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const { name, face, color } = entry.teammate;
  const count = entry.openThreads.length;
  const crown = useCrownLabel(entry);
  const label = [
    name,
    ...(crown === null ? [] : [crown]),
    ...(project === null ? [] : [project]),
    m(TEAMMATE_STATE_LABELS[entry.state]),
    ...(count === 0
      ? []
      : [
          gt`${plural({ count }, { one: part`${{ count }} open thread`, other: part`${{ count }} open threads` })}`,
        ]),
  ].join(" · ");
  return (
    <SharedTooltipTrigger
      side="bottom"
      label={label}
      render={
        <button
          {...props}
          type="button"
          aria-label={label}
          aria-current={isOpen ? "page" : undefined}
          className={cn(
            "flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            isOpen &&
              "bg-sidebar-row-active forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2",
          )}
        />
      }
    >
      <span className={cn("relative", !entry.connected && "opacity-60")}>
        <TeammateFace face={face} color={color} className="size-5" />
        {crown === null ? null : (
          <span className="absolute -end-1 -top-1.5 flex rounded-full bg-sidebar p-px">
            <CrownIcon aria-hidden className="size-2.5 text-warning-foreground" />
          </span>
        )}
        <StateBadge state={entry.state} />
      </span>
    </SharedTooltipTrigger>
  );
}

/** Teammates as faces in the user's order. The threads of their teams stay in the thread list. */
export function TeammatesStrip(props: SidebarTeammatesProps) {
  const gt = useGT();
  const m = useMessages();
  const open = useOpenTeammate();
  const { entries, isOpen, canMove, move, waitingElsewhere, hasSeveralTeams, projectTitleOf } =
    useSidebarTeammates(props);
  const missing = useMissingTeam(
    props.scopedProjects,
    entries.some(({ teammate }) => !isMaestro(teammate)),
  );
  const openWaiting = useOpenWaitingElsewhere();
  const [fitting, setFitting] = useState(6);
  const slotRef = useRef<HTMLSpanElement>(null);
  const [menu, setMenu] = useState<{ readonly key: string; readonly anchor: Element } | null>(null);
  if (entries.length === 0 && missing === null && waitingElsewhere.length === 0) return null;

  const isWaiting = (entry: TeammateEntry) => entry.state === "waiting";
  const shown = limitTeammateRows(entries, { limit: fitting, isOpen, isWaiting });
  const rest = entries.filter((entry) => !shown.includes(entry));
  const waiting = rest.filter(isWaiting).length;
  const menuEntry = entries.find(({ key }) => key === menu?.key);
  const moreLabel =
    waiting > 0
      ? gt`${plural({ count: waiting }, { one: part`More teammates, ${{ count: waiting }} needs you`, other: part`More teammates, ${{ count: waiting }} need you` })}`
      : gt`More teammates`;

  return (
    <div
      role="region"
      aria-label={gt`Teammates`}
      data-testid="sidebar-teammates-strip"
      className="mb-1 flex h-10 items-center px-1"
    >
      <div
        className="relative flex min-w-0 flex-1 overflow-hidden"
        ref={(element) => {
          if (!element || !slotRef.current) return;
          return observeSlots(element, slotRef.current, (slots) => setFitting(Math.max(1, slots)));
        }}
      >
        <span ref={slotRef} aria-hidden className="invisible absolute w-8" />
        {shown.map((entry, index) => (
          <Fragment key={entry.key}>
            {hasSeveralTeams &&
            index > 0 &&
            shown[index - 1]!.teammate.projectId !== entry.teammate.projectId ? (
              <span aria-hidden className="my-1.5 w-px shrink-0 bg-sidebar-border" />
            ) : null}
            <FaceButton
              entry={entry}
              project={hasSeveralTeams ? projectTitleOf(entry) : null}
              isOpen={isOpen(entry)}
              onClick={() => open(entry)}
              onContextMenu={(event) => {
                event.preventDefault();
                setMenu({ key: entry.key, anchor: event.currentTarget });
              }}
            />
          </Fragment>
        ))}
        {missing?.create == null ? null : (
          <Button size="sm" variant="ghost-muted" onClick={missing.create}>
            <UsersIcon />
            <T>Create team</T>
          </Button>
        )}
      </div>
      <Menu open={menuEntry !== undefined} onOpenChange={(next) => !next && setMenu(null)}>
        <MenuPopup align="start" anchor={menu?.anchor}>
          {menuEntry ? (
            <>
              <TeammateMenuItems entry={menuEntry} />
              {isMaestro(menuEntry.teammate) ? null : (
                <>
                  <MenuSeparator />
                  <MenuItem disabled={!canMove(menuEntry, -1)} onClick={() => move(menuEntry, -1)}>
                    <ArrowLeftIcon />
                    <T>Move left</T>
                  </MenuItem>
                  <MenuItem disabled={!canMove(menuEntry, 1)} onClick={() => move(menuEntry, 1)}>
                    <ArrowRightIcon />
                    <T>Move right</T>
                  </MenuItem>
                </>
              )}
            </>
          ) : null}
        </MenuPopup>
      </Menu>
      {waitingElsewhere.length === 0 ? null : (
        <SharedTooltipTrigger
          side="bottom"
          label={<WaitingElsewhere count={waitingElsewhere.length} />}
          render={
            <Button size="xs" variant="ghost-muted" onClick={() => openWaiting(waitingElsewhere)} />
          }
        >
          <FolderIcon aria-hidden className="text-warning-foreground" />
          <span aria-hidden className="text-warning-foreground tabular-nums">
            {waitingElsewhere.length}
          </span>
          <span className="sr-only">
            <WaitingElsewhere count={waitingElsewhere.length} />
          </span>
        </SharedTooltipTrigger>
      )}
      <Menu>
        <SharedTooltipTrigger
          side="bottom"
          label={moreLabel}
          render={
            <MenuTrigger
              aria-label={moreLabel}
              render={<Button size={waiting > 0 ? "xs" : "icon-xs"} variant="ghost-muted" />}
            />
          }
        >
          {waiting > 0 ? (
            <span aria-hidden className="flex items-center gap-1 text-warning-foreground">
              <CircleAlertIcon />
              <span className="tabular-nums">{waiting}</span>
            </span>
          ) : null}
          <EllipsisIcon />
        </SharedTooltipTrigger>
        <MenuPopup align="end">
          {rest.map((entry) => (
            <MenuItem key={entry.key} onClick={() => open(entry)}>
              <TeammateFace
                face={entry.teammate.face}
                color={entry.teammate.color}
                className="size-4.5"
              />
              <span className="min-w-0 flex-1 truncate" dir={textDirection(entry.teammate.name)}>
                {entry.teammate.name}
              </span>
              <span className="text-xs text-muted-foreground">
                {m(TEAMMATE_STATE_LABELS[entry.state])}
              </span>
            </MenuItem>
          ))}
          {rest.length > 0 ? <MenuSeparator /> : null}
          <SidebarTeammatesMenuItems {...props} />
        </MenuPopup>
      </Menu>
    </div>
  );
}
