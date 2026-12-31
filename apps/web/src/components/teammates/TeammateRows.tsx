import {
  limitTeammateRows,
  type TeammateEntry,
  type TeammateState,
} from "@t3tools/client-runtime/state/teammates";
import { isMaestro } from "@t3tools/contracts/maestro";
import { type Msg, msg, part, plural, T, useGT, useMessages } from "gt-react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CircleAlertIcon,
  EllipsisIcon,
  MessageSquareIcon,
  MoreHorizontalIcon,
  UsersIcon,
} from "lucide-react";
import { Fragment, useId, useState } from "react";

import { openContextMenuFromKeyboard } from "../../contextMenuSource";
import { cn } from "../../lib/utils";
import { useCentralCount } from "../../state/central";
import { textDirection } from "../../textDirection";
import { useTeammateRowsFolded } from "../sidebar/sidebarExtras";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { SidebarLine } from "../sidebar/SidebarLine";
import { SidebarGroup } from "../ui/sidebar";
import {
  type SidebarTeammatesProps,
  useMissingTeam,
  useOpenTeammate,
  useOpenWaitingElsewhere,
  useSidebarTeammates,
} from "./sidebarTeammates";
import { TeammateCrown } from "./TeammateCrown";
import { TeammateFace } from "./TeammateFace";
import { TeammateMenuItems } from "./TeammateMenu";
import { SidebarTeammatesMenuItems } from "./TeammatesStrip";
import { WaitingElsewhere } from "./WaitingElsewhere";

const SHOWN = 10;

/** Short, because a name shares its line with it. Nothing to say when nothing runs. */
const SITUATIONS: Readonly<Partial<Record<TeammateState, readonly [string | Msg, string]>>> = {
  waiting: [msg({ context: "a teammate, in the sidebar" })`needs you`, "text-warning-foreground"],
  working: [
    msg({ context: "a teammate, in the sidebar" })`working`,
    "text-sidebar-muted-foreground",
  ],
  failed: [
    msg({ context: "a teammate, in the sidebar" })`has a problem`,
    "text-destructive-foreground",
  ],
  limited: [
    msg({ context: "a teammate, in the sidebar" })`at its limit`,
    "text-warning-foreground",
  ],
  offline: [
    msg({ context: "a teammate, in the sidebar" })`not connected`,
    "text-sidebar-muted-foreground",
  ],
};

/** The teammates as lines that say what each one is doing. */
export function TeammateRows(props: SidebarTeammatesProps) {
  const gt = useGT();
  const headingId = useId();
  const listId = useId();
  const [folded, setFolded] = useTeammateRowsFolded();
  const [all, setAll] = useState(false);
  const teammates = useSidebarTeammates(props);
  const { entries, isOpen, waitingElsewhere, hasSeveralTeams, projectTitleOf } = teammates;
  const missing = useMissingTeam(
    props.scopedProjects,
    entries.some(({ teammate }) => !isMaestro(teammate)),
  );
  const openWaiting = useOpenWaitingElsewhere();
  if (entries.length === 0 && missing === null && waitingElsewhere.length === 0) return null;
  const isWaiting = (entry: TeammateEntry) => entry.state === "waiting";
  const waiting = entries.filter(isWaiting).length;
  const shown = all ? entries : limitTeammateRows(entries, { limit: SHOWN, isOpen, isWaiting });
  const more = entries.length - shown.length;
  return (
    <SidebarGroup role="region" aria-labelledby={headingId} data-testid="sidebar-teammate-rows">
      <div className="flex items-center">
        <div id={headingId} className="min-w-0 flex-1">
          <CollapsibleSectionHeader
            expanded={!folded}
            aria-controls={folded ? undefined : listId}
            onClick={() => setFolded(!folded)}
            // The rows say it themselves while they show.
            accessory={
              folded && waiting > 0 ? (
                <span className="shrink-0 text-warning-foreground tabular-nums">
                  {gt`${plural({ count: waiting }, { one: part`${{ count: waiting }} needs you`, other: part`${{ count: waiting }} need you` })}`}
                </span>
              ) : undefined
            }
          >
            <T>Teammates</T>
          </CollapsibleSectionHeader>
        </div>
        <Menu>
          <MenuTrigger
            render={
              <Button size="icon-xs" variant="ghost-muted" aria-label={gt`Teammates' options`} />
            }
          >
            <EllipsisIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            <SidebarTeammatesMenuItems {...props} />
          </MenuPopup>
        </Menu>
      </div>
      {folded ? null : (
        <>
          <ul id={listId} className="m-0 flex flex-col p-0">
            {shown.map((entry, index) => {
              const title = hasSeveralTeams ? projectTitleOf(entry) : null;
              const before = shown[index - 1];
              const startsTeam =
                before === undefined ||
                before.environmentId !== entry.environmentId ||
                before.teammate.projectId !== entry.teammate.projectId ||
                isMaestro(before.teammate);
              return (
                <Fragment key={entry.key}>
                  {title !== null && startsTeam ? (
                    <li
                      dir={textDirection(title)}
                      className="list-none truncate px-2 pt-2 pb-0.5 text-xs text-sidebar-muted-foreground"
                    >
                      {title}
                    </li>
                  ) : null}
                  <TeammateRow
                    entry={entry}
                    active={isOpen(entry)}
                    canMove={teammates.canMove}
                    move={teammates.move}
                  />
                </Fragment>
              );
            })}
          </ul>
          {missing === null ? null : missing.create === null ? (
            <p className="px-2 py-1 text-xs text-sidebar-muted-foreground">
              <T>This project has no team yet</T>
            </p>
          ) : (
            <SidebarLine icon={<UsersIcon />} onClick={missing.create}>
              <T>Create team</T>
            </SidebarLine>
          )}
          {more > 0 || (all && entries.length > SHOWN) ? (
            <div>
              <Button size="xs" variant="ghost-muted" onClick={() => setAll(!all)}>
                {all ? <T>Show less</T> : gt`See ${{ count: more }} more`}
              </Button>
            </div>
          ) : null}
        </>
      )}
      {waitingElsewhere.length === 0 ? null : (
        <SidebarLine icon={<CircleAlertIcon />} onClick={() => openWaiting(waitingElsewhere)}>
          <WaitingElsewhere count={waitingElsewhere.length} />
        </SidebarLine>
      )}
    </SidebarGroup>
  );
}

function TeammateRow(
  props: {
    readonly entry: TeammateEntry;
    readonly active: boolean;
  } & Pick<ReturnType<typeof useSidebarTeammates>, "canMove" | "move">,
) {
  const gt = useGT();
  const m = useMessages();
  const open = useOpenTeammate();
  const [menuOpen, setMenuOpen] = useState(false);
  const { entry, active, canMove, move } = props;
  const { teammate } = entry;
  const { name } = teammate;
  const leadsAll = isMaestro(teammate);
  const situation = SITUATIONS[entry.connected ? entry.state : "offline"];
  return (
    <li
      className={cn(
        "group/teammate relative flex h-8 list-none items-center rounded-(--control-radius) hover:bg-sidebar-row-hover pointer-coarse:h-11",
        active &&
          "bg-sidebar-row-active forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2",
      )}
      onContextMenu={(event) => {
        event.preventDefault();
        setMenuOpen(true);
      }}
    >
      <button
        type="button"
        aria-current={active ? "page" : undefined}
        onKeyDown={openContextMenuFromKeyboard}
        onClick={() => open(entry)}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 self-stretch rounded-(--control-radius) px-2 text-start text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <TeammateFace
          face={teammate.face}
          color={teammate.color}
          className={cn("size-5.5", !entry.connected && "opacity-60")}
        />
        <span dir={textDirection(name)} className="min-w-0 truncate text-sidebar-foreground">
          {name}
        </span>
        <TeammateCrown entry={entry} className="-ms-1 size-3" />
        <span
          className={cn(
            "ms-auto shrink-0 ps-1 text-xs",
            // The buttons that show on the row take this room.
            leadsAll
              ? "group-focus-within/teammate:me-12 group-hover/teammate:me-12 group-has-data-popup-open/teammate:me-12 pointer-coarse:me-14"
              : "group-focus-within/teammate:me-6 group-hover/teammate:me-6 group-has-data-popup-open/teammate:me-6 pointer-coarse:me-7",
          )}
        >
          {leadsAll ? (
            <MaestroSituation entry={entry} fallback={situation} />
          ) : situation === undefined ? null : (
            <span className={situation[1]}>{m(situation[0])}</span>
          )}
        </span>
      </button>
      <span className="absolute end-1 flex opacity-0 group-hover/teammate:opacity-100 focus-within:opacity-100 has-data-popup-open:opacity-100 pointer-coarse:opacity-100">
        {leadsAll ? (
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`Open the conversation with ${{ name }}`}
            onClick={() => open(entry, "conversation")}
          >
            <MessageSquareIcon />
          </Button>
        ) : null}
        <Menu open={menuOpen} onOpenChange={setMenuOpen}>
          <MenuTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt`Actions for ${{ name }}`}
              />
            }
          >
            <MoreHorizontalIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            <TeammateMenuItems entry={entry} />
            {leadsAll ? null : (
              <>
                <MenuSeparator />
                <MenuItem disabled={!canMove(entry, -1)} onClick={() => move(entry, -1)}>
                  <ArrowUpIcon />
                  <T>Move up</T>
                </MenuItem>
                <MenuItem disabled={!canMove(entry, 1)} onClick={() => move(entry, 1)}>
                  <ArrowDownIcon />
                  <T>Move down</T>
                </MenuItem>
              </>
            )}
          </MenuPopup>
        </Menu>
      </span>
    </li>
  );
}

/** How many things wait in the Central, rather than only that something does. */
function MaestroSituation(props: {
  readonly entry: TeammateEntry;
  readonly fallback: readonly [string | Msg, string] | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const count = useCentralCount(props.entry.environmentId);
  const { fallback } = props;
  if (count > 0 && props.entry.connected) {
    return (
      <span className="text-warning-foreground tabular-nums">
        {gt`${plural({ count }, { one: part`${{ count }} waiting`, other: part`${{ count }} waiting` })}`}
      </span>
    );
  }
  return fallback === undefined ? null : <span className={fallback[1]}>{m(fallback[0])}</span>;
}
