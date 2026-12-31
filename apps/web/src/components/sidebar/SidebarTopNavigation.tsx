import { useAtomValue } from "@effect/atom-react";
import { limitTeammateRows } from "@t3tools/client-runtime/state/teammates";
import type { ThreadKindFilter } from "@t3tools/client-runtime/state/thread-date-sections";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages } from "gt-react";
import {
  BrainIcon,
  CalendarCheckIcon,
  CircleAlertIcon,
  CodeIcon,
  CrownIcon,
  EllipsisIcon,
  ImagesIcon,
  MessagesSquareIcon,
  NetworkIcon,
  XIcon,
} from "lucide-react";
import { type ComponentProps, type ReactNode, useRef, useState } from "react";

import { isElectron } from "../../env";
import { useHiddenNavigationEntries } from "../../hooks/useHiddenNavigationEntries";
import { useEnvironmentIdentificationMode } from "../../hooks/useSettings";
import { observeSlots } from "../../lib/observeSlots";
import { cn } from "../../lib/utils";
import { useSecondBrainEnvironmentIds } from "../../state/environments";
import { pendingNoteSuggestionsAtom } from "../../state/secondBrain";
import { useHasMaestro, useHasTeammates } from "../../state/teammates";
import { useImagesSupported } from "../../state/threadImages";
import {
  resolveEnvironmentIdentificationPillLabel,
  resolveSidebarStageBackdropVariant,
  SidebarStageBackdrop,
  useEnvironmentStageLabel,
} from "../SidebarStageBackdrop";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenuButton, SidebarTrigger, useSidebarMobile } from "../ui/sidebar";
import { SIDEBAR_NAVIGATION_LABELS } from "./navigationEntries";
import { HistoryNavigationButton } from "./SidebarChrome";

const HAS_NAVIGATION_API = "navigation" in window;
const HISTORY_SLOTS = HAS_NAVIGATION_API ? 2 : 0;

type ShortcutId =
  | "central"
  | "scheduledTasks"
  | "code"
  | "conversations"
  | "images"
  | "secondBrain"
  | "canvas";

const SHORTCUT_ICONS = {
  central: CrownIcon,
  scheduledTasks: CalendarCheckIcon,
  code: CodeIcon,
  conversations: MessagesSquareIcon,
  images: ImagesIcon,
  secondBrain: BrainIcon,
  canvas: NetworkIcon,
} as const;

const SHORTCUT_PAGES = {
  central: "/central",
  scheduledTasks: "/settings/scheduled-tasks",
  images: "/images",
  secondBrain: "/second-brain",
  canvas: "/canvas",
} as const;

function Shortcut({
  label,
  isActive,
  children,
  ...props
}: Omit<ComponentProps<typeof SidebarMenuButton>, "size" | "tooltip"> & {
  label: string;
  isActive: boolean;
  children: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      side="bottom"
      label={label}
      render={
        <SidebarMenuButton
          {...props}
          aria-label={label}
          isActive={isActive}
          size="icon"
          type="button"
          className="relative size-7 shrink-0 [-webkit-app-region:no-drag]"
        />
      }
    >
      {children}
    </SharedTooltipTrigger>
  );
}

/** Its own component, so only a sidebar that shows the entry follows the suggestions. */
function PendingSuggestionsDot() {
  return useAtomValue(pendingNoteSuggestionsAtom) > 0 ? (
    <span
      aria-hidden
      className="absolute right-0.5 top-0.5 size-2 rounded-full bg-primary ring-2 ring-sidebar"
    />
  ) : null;
}

function SecondBrainShortcut(props: { isActive: boolean; onClick: () => void }) {
  const gt = useGT();
  const pending = useAtomValue(pendingNoteSuggestionsAtom);
  return (
    <Shortcut
      isActive={props.isActive}
      aria-current={props.isActive ? "page" : undefined}
      onClick={props.onClick}
      label={
        pending > 0
          ? gt`Second Brain, ${plural({ count: pending }, { one: part`${{ count: pending }} pending suggestion`, other: part`${{ count: pending }} pending suggestions` })}`
          : gt`Second Brain`
      }
    >
      <BrainIcon />
      <PendingSuggestionsDot />
    </Shortcut>
  );
}

export function SidebarTopNavigation(props: {
  readonly filter: ThreadKindFilter;
  readonly onFilterChange: (filter: ThreadKindFilter) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const [hidden] = useHiddenNavigationEntries();
  const pathname = useLocation({ select: (location) => location.pathname });
  const secondBrainSupported = useSecondBrainEnvironmentIds().length > 0;
  const hasTeammates = useHasTeammates();
  const hasMaestro = useHasMaestro();
  const imagesSupported = useImagesSupported();
  const stageLabel = useEnvironmentStageLabel();
  const identification = useEnvironmentIdentificationMode();
  const backdrop = resolveSidebarStageBackdropVariant(stageLabel, identification);
  const pillLabel =
    identification === "pill" ? resolveEnvironmentIdentificationPillLabel(stageLabel) : null;
  const [slots, setSlots] = useState(8);
  const slotRef = useRef<HTMLSpanElement>(null);
  const shortcuts = (Object.keys(SHORTCUT_ICONS) as ShortcutId[]).filter(
    (id) =>
      !hidden.includes(id) &&
      (id !== "images" || imagesSupported) &&
      (id !== "secondBrain" || secondBrainSupported) &&
      (id !== "canvas" || hasTeammates) &&
      (id !== "central" || hasMaestro),
  );
  const isActive = (id: ShortcutId) =>
    id === "code" || id === "conversations" ? props.filter === id : pathname === SHORTCUT_PAGES[id];
  const room = slots - HISTORY_SLOTS;
  const shown = limitTeammateRows(shortcuts, {
    limit: shortcuts.length <= room ? room : Math.max(1, room - 1),
    isOpen: isActive,
    isWaiting: () => false,
  });
  const rest = shortcuts.filter((id) => !shown.includes(id));
  const select = (id: ShortcutId) => {
    if (id === "code" || id === "conversations") {
      props.onFilterChange(props.filter === id ? "all" : id);
      return;
    }
    if (isMobile) setOpenMobile(false);
    void navigate({ to: SHORTCUT_PAGES[id] });
  };
  const renderShortcut = (id: ShortcutId) => {
    const active = isActive(id);
    if (id === "secondBrain") {
      return <SecondBrainShortcut key={id} isActive={active} onClick={() => select(id)} />;
    }
    const Icon = SHORTCUT_ICONS[id];
    const name = m(SIDEBAR_NAVIGATION_LABELS[id]);
    const filters = id === "code" || id === "conversations";
    return (
      <Shortcut
        key={id}
        label={filters && active ? gt`${{ name }}: show all threads` : name}
        isActive={active}
        aria-pressed={filters ? active : undefined}
        aria-current={!filters && active ? "page" : undefined}
        onClick={() => select(id)}
      >
        <Icon />
      </Shortcut>
    );
  };
  return (
    <div className="shrink-0">
      <div
        className={cn(
          "relative flex h-[var(--workspace-topbar-height)] items-center pr-2",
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
        {/* The control that closes the sidebar floats over this space on wide windows. */}
        <div className="relative z-10 flex min-w-0 flex-1 items-center md:ml-[calc(var(--workspace-controls-left)+var(--workspace-titlebar-control-size))]">
          <div
            className={cn(
              "relative flex min-w-0 flex-1 items-center overflow-hidden",
              backdrop && "rounded-md bg-sidebar/90",
            )}
            ref={(element) => {
              if (!element || !slotRef.current) return;
              return observeSlots(element, slotRef.current, setSlots);
            }}
          >
            {/* As wide as the widest control here: Back, Forward and the menu. None shrinks. */}
            <span ref={slotRef} aria-hidden className="invisible absolute w-8 sm:w-7" />
            <div role="group" aria-label={gt`Shortcuts`} className="flex items-center">
              {shown.map(renderShortcut)}
              {rest.length > 0 ? (
                <Menu>
                  <SharedTooltipTrigger
                    side="bottom"
                    label={gt`More shortcuts`}
                    render={
                      <MenuTrigger
                        aria-label={gt`More shortcuts`}
                        render={
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            className="relative [-webkit-app-region:no-drag]"
                          />
                        }
                      />
                    }
                  >
                    <EllipsisIcon />
                    {rest.includes("secondBrain") ? <PendingSuggestionsDot /> : null}
                  </SharedTooltipTrigger>
                  <MenuPopup align="start">
                    {rest.map((id) => {
                      const Icon = SHORTCUT_ICONS[id];
                      return (
                        <MenuItem key={id} onClick={() => select(id)}>
                          <Icon />
                          {m(SIDEBAR_NAVIGATION_LABELS[id])}
                        </MenuItem>
                      );
                    })}
                  </MenuPopup>
                </Menu>
              ) : null}
            </div>
            {HAS_NAVIGATION_API ? (
              <div className="ms-auto flex shrink-0">
                <HistoryNavigationButton direction="back" onBackdrop={false} />
                <HistoryNavigationButton direction="forward" onBackdrop={false} />
              </div>
            ) : null}
          </div>
        </div>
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
