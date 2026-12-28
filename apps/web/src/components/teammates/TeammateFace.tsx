import type { TeammateState } from "@t3tools/client-runtime/state/teammates";
import { msg, useMessages } from "gt-react";
import {
  ActivityIcon,
  CircleAlertIcon,
  CircleDashedIcon,
  CircleGaugeIcon,
  CircleIcon,
  CloudOffIcon,
  type LucideIcon,
  TriangleAlertIcon,
} from "lucide-react";

import { cn } from "../../lib/utils";
import { teammateColor, teammateFacePaths } from "./teammateFaces";

/** Decorative: the teammate's name always stands next to it. */
export function TeammateFace(props: {
  readonly face: string;
  readonly color: string;
  readonly className?: string;
}) {
  const paths = teammateFacePaths(props.face);
  const color = teammateColor(props.color);
  return (
    <svg
      aria-hidden
      viewBox="-1 -1 14 14"
      shapeRendering="crispEdges"
      className={cn("size-6 shrink-0 rounded-md", props.className)}
      // The same pale tile in every theme, or a dark cap would vanish on a dark background.
      style={{ backgroundColor: `color-mix(in srgb, ${color} 30%, var(--color-zinc-25))` }}
    >
      <path d={paths.color} fill={color} />
      <path d={paths.dark} fill="var(--color-zinc-900)" />
      <path d={paths.light} fill="var(--color-zinc-25)" />
    </svg>
  );
}

export const TEAMMATE_STATE_LABELS: Readonly<Record<TeammateState, string>> = {
  waiting: msg("Waiting for you"),
  working: msg("Working on it"),
  failed: msg("Last run failed"),
  limited: msg("Usage limit reached"),
  offline: msg("Not connected"),
  loading: msg("Loading…"),
  idle: msg("Nothing running"),
};

const STATE_ICONS: Readonly<Record<TeammateState, readonly [LucideIcon, string]>> = {
  waiting: [CircleAlertIcon, "text-warning-foreground"],
  working: [ActivityIcon, "text-info-foreground"],
  failed: [TriangleAlertIcon, "text-destructive-foreground"],
  limited: [CircleGaugeIcon, "text-warning-foreground"],
  offline: [CloudOffIcon, "text-sidebar-muted-foreground"],
  loading: [CircleDashedIcon, "text-sidebar-muted-foreground"],
  idle: [CircleIcon, "text-sidebar-muted-foreground"],
};

/** Still on purpose: a moving icon in a list that stays open repaints all day. */
export function TeammateStateIcon(props: {
  readonly state: TeammateState;
  readonly className?: string;
}) {
  const m = useMessages();
  const [Icon, color] = STATE_ICONS[props.state];
  return (
    <Icon
      role="img"
      aria-label={m(TEAMMATE_STATE_LABELS[props.state])}
      className={cn("size-3.5 shrink-0", color, props.className)}
    />
  );
}
