import { useGT } from "gt-react";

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
import { SidebarTrigger } from "../ui/sidebar";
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
