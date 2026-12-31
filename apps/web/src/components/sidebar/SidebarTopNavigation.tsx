import type { ThreadKindFilter } from "@t3tools/client-runtime/state/thread-date-sections";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { CircleAlertIcon, XIcon } from "lucide-react";

import { isElectron } from "../../env";
import { useEnvironmentIdentificationMode } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import {
  resolveEnvironmentIdentificationPillLabel,
  resolveSidebarStageBackdropVariant,
  SidebarStageBackdrop,
  useEnvironmentStageLabel,
} from "../SidebarStageBackdrop";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SidebarTrigger } from "../ui/sidebar";
import { SIDEBAR_NAVIGATION_LABELS } from "./navigationEntries";
import { HistoryNavigationButton } from "./SidebarChrome";

const HAS_NAVIGATION_API = "navigation" in window;

/** The bar over the date layout: the place of the sidebar's own control, then Back and Forward. */
export function SidebarTopNavigation() {
  const gt = useGT();
  const stageLabel = useEnvironmentStageLabel();
  const identification = useEnvironmentIdentificationMode();
  const backdrop = resolveSidebarStageBackdropVariant(stageLabel, identification);
  const pillLabel =
    identification === "pill" ? resolveEnvironmentIdentificationPillLabel(stageLabel) : null;
  return (
    <div
      className={cn(
        "relative flex h-[var(--workspace-topbar-height)] shrink-0 items-center pr-2",
        isElectron && "drag-region",
      )}
    >
      {backdrop ? <SidebarStageBackdrop variant={backdrop} /> : null}
      <div className="relative top-[calc(var(--workspace-controls-top)-env(safe-area-inset-top))] z-10 ml-[calc(var(--workspace-controls-left)-env(safe-area-inset-left))] flex shrink-0 items-center md:hidden">
        <SidebarTrigger
          variant={backdrop ? "media-navigation" : "ghost"}
          className="relative top-auto translate-y-0"
          aria-label={gt`Toggle main sidebar`}
        />
      </div>
      {HAS_NAVIGATION_API ? (
        <div
          className={cn(
            "relative z-10 ms-auto flex shrink-0",
            backdrop && "rounded-md bg-sidebar/90",
          )}
        >
          <HistoryNavigationButton direction="back" onBackdrop={false} />
          <HistoryNavigationButton direction="forward" onBackdrop={false} />
        </div>
      ) : null}
      {pillLabel ? (
        <Badge
          data-environment-identification="pill"
          size="sm"
          variant="secondary"
          className="relative z-10 ml-1"
        >
          {pillLabel}
        </Badge>
      ) : null}
    </div>
  );
}

/** Says which filter is on, and what waits for the user where it does not look. */
export function SidebarKindFilterChip(props: {
  readonly filter: Exclude<ThreadKindFilter, "all">;
  readonly waitingOutside: number;
  readonly onClear: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { waitingOutside: count } = props;
  return (
    <div className="mt-1 flex items-center gap-2 px-2.5 text-xs text-sidebar-muted-foreground">
      <span className="min-w-0 truncate font-medium text-sidebar-foreground">
        {m(SIDEBAR_NAVIGATION_LABELS[props.filter])}
      </span>
      {count > 0 ? (
        <span role="status" className="flex min-w-0 items-center gap-1 text-warning-foreground">
          <CircleAlertIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate">
            {gt`${plural({ count }, { one: part`${{ count }} outside needs you`, other: part`${{ count }} outside need you` })}`}
          </span>
        </span>
      ) : null}
      <span className="ms-auto">
        <Button size="xs" variant="ghost-muted" onClick={props.onClear}>
          <T>See all</T>
          <XIcon aria-hidden />
        </Button>
      </span>
    </div>
  );
}
