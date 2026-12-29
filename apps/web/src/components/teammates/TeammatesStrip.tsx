import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import {
  limitTeammateRows,
  moveTeammate,
  orderTeammates,
  type TeammateEntry,
  type TeammateState,
} from "@t3tools/client-runtime/state/teammates";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { isMaestro } from "@t3tools/contracts/maestro";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { part, plural, T, useGT, useMessages } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CircleAlertIcon,
  CrownIcon,
  EllipsisIcon,
  PlusIcon,
  Settings2Icon,
} from "lucide-react";
import { type ComponentProps, useRef, useState } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { observeSlots } from "../../lib/observeSlots";
import { cn } from "../../lib/utils";
import { readThreadShell } from "../../state/entities";
import { useEnvironmentsWithScope } from "../../state/session";
import { useTeammateEnvironments, useTeammates } from "../../state/teammates";
import { textDirection } from "../../textDirection";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useSidebarMobile } from "../ui/sidebar";
import { openTeammateDialog, projectOfThread } from "./teammateDialogStore";
import { useCrownLabel } from "./TeammateCrown";
import { TeammateFace, TEAMMATE_STATE_LABELS, TeammateStateIcon } from "./TeammateFace";
import { TeammateMenuItems } from "./TeammateMenu";
import { useCreateMaestro } from "./useCreateMaestro";
import { useTeammateActions } from "./useTeammateActions";

const Order = Schema.Array(Schema.String);
const NO_ORDER: typeof Order.Type = [];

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
  ...props
}: Pick<ComponentProps<"button">, "onClick" | "onContextMenu"> & {
  readonly entry: TeammateEntry;
  readonly isOpen: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { name, face, color } = entry.teammate;
  const count = entry.openThreads.length;
  const crown = useCrownLabel(entry);
  const label = [
    name,
    ...(crown === null ? [] : [crown]),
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
export function TeammatesStrip(props: {
  readonly excludedEnvironmentIds: ReadonlySet<string>;
  readonly routeThreadKey: string | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const { openConversation } = useTeammateActions();
  const createTeammate = useCreateTeammate(props.excludedEnvironmentIds, props.routeThreadKey);
  const createMaestro = useCreateMaestro(props.excludedEnvironmentIds);
  const [order, setOrder] = useLocalStorage("t3code:sidebar:teammate-order", NO_ORDER, Order);
  const [fitting, setFitting] = useState(6);
  const slotRef = useRef<HTMLSpanElement>(null);
  const [menu, setMenu] = useState<{ readonly key: string; readonly anchor: Element } | null>(null);
  const teammates = useTeammates();
  const entries = orderTeammates(
    teammates.filter(
      ({ environmentId, teammate }) =>
        !teammate.hidden && !props.excludedEnvironmentIds.has(environmentId),
    ),
    order,
  );
  if (entries.length === 0) return null;

  const isOpen = (entry: TeammateEntry) =>
    props.routeThreadKey !== null &&
    scopedThreadKey(scopeThreadRef(entry.environmentId, entry.teammate.mainThreadId)) ===
      props.routeThreadKey;
  const isWaiting = (entry: TeammateEntry) => entry.state === "waiting";
  const shown = limitTeammateRows(entries, { limit: fitting, isOpen, isWaiting });
  const rest = entries.filter((entry) => !shown.includes(entry));
  const waiting = rest.filter(isWaiting).length;
  const open = (entry: TeammateEntry) => {
    if (isMobile) setOpenMobile(false);
    void openConversation(entry);
  };
  // The Maestro is always first, so it has no place to move to.
  const keys = entries.filter(({ teammate }) => !isMaestro(teammate)).map(({ key }) => key);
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
        {shown.map((entry) => (
          <FaceButton
            key={entry.key}
            entry={entry}
            isOpen={isOpen(entry)}
            onClick={() => open(entry)}
            onContextMenu={(event) => {
              event.preventDefault();
              setMenu({ key: entry.key, anchor: event.currentTarget });
            }}
          />
        ))}
      </div>
      <Menu open={menuEntry !== undefined} onOpenChange={(next) => !next && setMenu(null)}>
        <MenuPopup align="start" anchor={menu?.anchor}>
          {menuEntry ? (
            <>
              <TeammateMenuItems entry={menuEntry} />
              {isMaestro(menuEntry.teammate) ? null : (
                <>
                  <MenuSeparator />
                  <MenuItem
                    disabled={keys[0] === menuEntry.key}
                    onClick={() => setOrder(moveTeammate(keys, order, menuEntry.key, -1))}
                  >
                    <ArrowLeftIcon />
                    <T>Move left</T>
                  </MenuItem>
                  <MenuItem
                    disabled={keys.at(-1) === menuEntry.key}
                    onClick={() => setOrder(moveTeammate(keys, order, menuEntry.key, 1))}
                  >
                    <ArrowRightIcon />
                    <T>Move right</T>
                  </MenuItem>
                </>
              )}
            </>
          ) : null}
        </MenuPopup>
      </Menu>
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
          <MenuItem
            onClick={() => {
              if (isMobile) setOpenMobile(false);
              void navigate({ to: "/settings/teammates" });
            }}
          >
            <Settings2Icon />
            <T>Manage teammates</T>
          </MenuItem>
        </MenuPopup>
      </Menu>
    </div>
  );
}
