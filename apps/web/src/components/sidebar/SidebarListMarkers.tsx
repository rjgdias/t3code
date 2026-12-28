import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { CircleAlertIcon, ChevronDownIcon } from "lucide-react";
import { part, plural, useGT } from "gt-react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { type ReactNode, useLayoutEffect } from "react";
import { cn } from "~/lib/utils";
import {
  animateSidebarLayoutChanges,
  sidebarMarkerId,
  type SidebarListMarker,
} from "../Sidebar.logic";
import { SIDEBAR_SORTABLE_DRAG_DISABLED } from "./SidebarThreadRow";

function SortableSidebarMarker(props: {
  marker: SidebarListMarker;
  className?: string;
  children?: ReactNode;
  revealOverflow?: boolean;
  "data-testid"?: string;
}) {
  const { node, setNodeRef, transform, transition } = useSortable({
    id: sidebarMarkerId(props.marker),
    disabled: SIDEBAR_SORTABLE_DRAG_DISABLED,
    animateLayoutChanges: animateSidebarLayoutChanges,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the projected drop box inside the scroll viewport as drag transforms move it
  useLayoutEffect(() => {
    if (props.revealOverflow && transform?.y !== undefined) {
      node.current?.firstElementChild?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [node, props.revealOverflow, transform?.y]);
  return (
    <li
      ref={setNodeRef}
      data-thread-selection-safe
      data-testid={props["data-testid"]}
      className={cn("list-none", props.className)}
      style={{
        transform: CSS.Translate.toString(transform),
        transition: props.marker.endsWith("-placeholder") ? "none" : transition,
        visibility: transform?.scaleY === 0 ? "hidden" : undefined,
      }}
    >
      {props.children}
    </li>
  );
}

export function SidebarSectionPlaceholder(props: {
  marker: "active-placeholder" | "settled-placeholder";
  label: string;
  showHint: boolean;
  isDropTarget: boolean;
}) {
  return (
    <SortableSidebarMarker
      marker={props.marker}
      data-testid={`sidebar-${props.marker}`}
      className="relative mx-0.5 -mb-px h-0"
      // Revealing on every drag scrolls the list out from under the pointer.
      revealOverflow={
        props.marker === "settled-placeholder" && props.showHint && props.isDropTarget
      }
    >
      {props.showHint ? (
        <div
          className={cn(
            "absolute inset-x-0 top-0 flex h-9 items-center justify-center rounded-md border border-dashed border-sidebar-foreground/25 text-xs text-sidebar-foreground/80",
            props.isDropTarget && "border-primary/40 bg-primary/5 text-primary",
          )}
        >
          {props.label}
        </div>
      ) : null}
    </SortableSidebarMarker>
  );
}

export function SidebarDragBoundary(props: {
  marker: "pinned-header" | "pinned-divider";
  label: string;
  visible: boolean;
  isDropTarget: boolean;
}) {
  return (
    <SortableSidebarMarker
      marker={props.marker}
      data-testid={`sidebar-${props.marker}`}
      className={cn("pointer-events-none relative mx-0.5 -mb-px", props.visible ? "h-6" : "h-0")}
    >
      {props.visible ? (
        <div className="sidebar-drag-boundary-label absolute inset-x-2 top-1 flex h-4 items-center gap-2">
          <span
            className={cn(
              "shrink-0 text-xs font-medium",
              props.isDropTarget ? "text-primary" : "text-sidebar-foreground/80",
            )}
          >
            {props.label}
          </span>
          <span
            aria-hidden
            className={cn(
              "h-px flex-1",
              props.isDropTarget ? "bg-primary/50" : "bg-sidebar-foreground/25",
            )}
          />
        </div>
      ) : null}
    </SortableSidebarMarker>
  );
}

/** A heading of the date layout: name, count and, when the section closes, a chevron. */
export function SidebarCountedHeader(props: {
  marker?: Exclude<SidebarListMarker, "pinned-divider" | `${string}-placeholder`>;
  /** The heading's id in the list's keyboard order, which its rows name as their parent. */
  row: string;
  label: string;
  count: number;
  /** Threads in a closed section that wait for the user. They stay listed under it. */
  waiting?: number;
  className?: string;
  isDropTarget?: boolean;
  toggle?: { expanded: boolean; onToggle: () => void } | undefined;
  /** Sits before the count, outside the heading's own button. */
  action?: ReactNode;
}) {
  const gt = useGT();
  const { count, waiting = 0, toggle } = props;
  const closed = toggle !== undefined && !toggle.expanded;
  const name = [
    gt`${plural({ count }, { one: part`${{ name: props.label }}, ${{ count }} thread`, other: part`${{ name: props.label }}, ${{ count }} threads` })}`,
    ...(closed && waiting > 0
      ? [
          gt`${plural({ count: waiting }, { one: part`${{ count: waiting }} needs you`, other: part`${{ count: waiting }} need you` })}`,
        ]
      : []),
  ].join(", ");
  const content = (
    <div
      className={cn(
        "relative flex h-7 items-center gap-2 px-2.5 text-xs font-medium",
        props.isDropTarget
          ? "text-primary"
          : "text-sidebar-muted-foreground has-[[data-sidebar-row]:hover]:text-sidebar-foreground",
      )}
    >
      {toggle ? (
        <button
          type="button"
          data-sidebar-row={props.row}
          data-testid={`sidebar-${props.row.replace(":", "-")}-toggle`}
          aria-expanded={toggle.expanded}
          aria-label={name}
          onClick={toggle.onToggle}
          className="absolute inset-0 cursor-pointer rounded-md outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        />
      ) : (
        <span className="sr-only">{name}</span>
      )}
      <span aria-hidden className="pointer-events-none relative min-w-0 flex-1 truncate">
        {props.label}
      </span>
      {closed && waiting > 0 ? (
        <CircleAlertIcon
          aria-hidden
          className="pointer-events-none relative size-3.5 shrink-0 text-warning-foreground"
        />
      ) : null}
      {props.action}
      <span aria-hidden className="pointer-events-none relative font-normal tabular-nums">
        {count}
      </span>
      {toggle ? (
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "pointer-events-none relative size-3 shrink-0",
            closed && "-rotate-90 rtl:rotate-90",
          )}
        />
      ) : null}
    </div>
  );
  const className = cn("relative mx-0.5 pt-1", props.className);
  return props.marker === undefined ? (
    <li className={cn("list-none", className)}>{content}</li>
  ) : (
    <SortableSidebarMarker
      marker={props.marker}
      data-testid={`sidebar-${props.marker}`}
      className={className}
    >
      {content}
    </SortableSidebarMarker>
  );
}

export function SidebarSectionHeader(props: {
  marker: "working-header" | "snoozed-header" | "settled-header";
  label: string;
  /** A muted trailing count. */
  count: number;
  className?: string;
  dragging?: boolean;
  isDropTarget?: boolean;
  toggle: { expanded: boolean; onToggle: () => void };
}) {
  const shelf =
    props.marker === "working-header"
      ? "working"
      : props.marker === "snoozed-header"
        ? "snoozed"
        : "settled";
  return (
    <SortableSidebarMarker
      marker={props.marker}
      data-testid={`sidebar-${props.marker}`}
      className={cn("relative mx-0.5 h-8", props.className)}
    >
      <CollapsibleSectionHeader
        data-sidebar-row={props.count > 0 ? `shelf:${shelf}` : undefined}
        onClick={props.count > 0 ? props.toggle.onToggle : undefined}
        expanded={props.count > 0 ? props.toggle.expanded : undefined}
        tone={props.isDropTarget ? "accent" : props.dragging ? "emphasized" : "muted"}
        data-testid={props.count > 0 ? `sidebar-${shelf}-shelf-toggle` : undefined}
        accessory={<span className="font-normal tabular-nums">{props.count}</span>}
      >
        {props.label}
      </CollapsibleSectionHeader>
    </SortableSidebarMarker>
  );
}
