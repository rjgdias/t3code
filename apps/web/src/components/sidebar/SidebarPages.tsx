import { useAtomValue } from "@effect/atom-react";
import type { ThreadKindFilter } from "@t3tools/client-runtime/state/thread-date-sections";
import { FORK_PRODUCT_NAME } from "@t3tools/shared/forkIdentity";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { part, plural, useGT, useMessages } from "gt-react";
import {
  BrainIcon,
  CalendarCheckIcon,
  CodeIcon,
  ImagesIcon,
  MessagesSquareIcon,
  NetworkIcon,
  PencilIcon,
  SquareKanbanIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";

import { useHiddenNavigationEntries } from "../../hooks/useHiddenNavigationEntries";
import { useSecondBrainEnvironmentIds } from "../../state/environments";
import { useOpenJobs } from "../../state/maestro";
import { pendingNoteSuggestionsAtom } from "../../state/secondBrain";
import { useHasMaestro, useHasTeammates } from "../../state/teammates";
import { useImagesSupported } from "../../state/threadImages";
import { textDirection } from "../../textDirection";
import { Input } from "../ui/input";
import { SidebarGroup, useSidebarMobile } from "../ui/sidebar";
import { SIDEBAR_NAVIGATION_LABELS } from "./navigationEntries";
import { SidebarLine, SidebarLineCount } from "./SidebarLine";
import { useTeammatesView, useUserName } from "./sidebarExtras";

const NAME_LENGTH = 40;

/** Who uses the app, by the name they gave themselves. It is changed right here. */
export function SidebarProfile() {
  const gt = useGT();
  const [name, setName] = useUserName();
  const [isEditing, setIsEditing] = useState(false);
  // A key ended the edit, so the keyboard goes on from the button.
  const [byKey, setByKey] = useState(false);
  const initial = [...(name || FORK_PRODUCT_NAME)][0]!.toLocaleUpperCase();
  const avatar = (
    <span
      aria-hidden
      className="flex size-9.5 shrink-0 items-center justify-center rounded-full bg-sidebar-foreground text-base font-bold text-sidebar"
    >
      {initial}
    </span>
  );
  if (isEditing) {
    return (
      <div className="flex h-12 items-center gap-2.75 px-2">
        {avatar}
        <Input
          autoFocus
          size="sm"
          defaultValue={name}
          maxLength={NAME_LENGTH}
          aria-label={gt`Your name`}
          placeholder={gt`Your name`}
          onFocus={(event) => event.currentTarget.select()}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key !== "Enter" && event.key !== "Escape") return;
            // Enter would go on to press the button that takes this field's place.
            event.preventDefault();
            setByKey(true);
            if (event.key === "Escape") {
              event.stopPropagation();
              event.currentTarget.value = name;
            }
            event.currentTarget.blur();
          }}
          onBlur={(event) => {
            setName(event.currentTarget.value.trim());
            setIsEditing(false);
          }}
        />
      </div>
    );
  }
  return (
    <button
      type="button"
      autoFocus={byKey}
      onClick={() => {
        setByKey(false);
        setIsEditing(true);
      }}
      className="group/profile flex h-12 w-full cursor-pointer items-center gap-2.75 rounded-(--control-radius) px-2 text-start outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      {avatar}
      <span className="min-w-0">
        <span
          dir={textDirection(name)}
          className="block truncate text-base leading-tight font-semibold text-sidebar-foreground"
        >
          {name || FORK_PRODUCT_NAME}
        </span>
        <span className="block truncate text-xs text-sidebar-muted-foreground">
          {name ? FORK_PRODUCT_NAME : gt`Say your name`}
        </span>
      </span>
      <span className="sr-only">{gt`Change your name`}</span>
      <PencilIcon
        aria-hidden
        className="ms-auto size-3.5 shrink-0 text-sidebar-muted-foreground opacity-0 group-hover/profile:opacity-100 group-focus-visible/profile:opacity-100"
      />
    </button>
  );
}

const PAGE_ICONS = {
  central: SquareKanbanIcon,
  canvas: NetworkIcon,
  secondBrain: BrainIcon,
  scheduledTasks: CalendarCheckIcon,
  images: ImagesIcon,
  code: CodeIcon,
  conversations: MessagesSquareIcon,
} as const;
type PageId = keyof typeof PAGE_ICONS;

const PAGE_PATHS = {
  central: "/central",
  canvas: "/canvas",
  secondBrain: "/second-brain",
  scheduledTasks: "/settings/scheduled-tasks",
  images: "/images",
} as const;

const isFilter = (id: PageId) => id === "code" || id === "conversations";

/** The app's pages by name, then the two kinds of thread the list can be narrowed to. */
export function SidebarPages(props: {
  readonly filter: ThreadKindFilter;
  readonly onFilterChange: (filter: ThreadKindFilter) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const [hidden] = useHiddenNavigationEntries();
  const [teammatesView] = useTeammatesView();
  const pathname = useLocation({ select: (location) => location.pathname });
  const hasMaestro = useHasMaestro();
  const hasTeammates = useHasTeammates();
  const hasNotes = useSecondBrainEnvironmentIds().length > 0;
  const imagesSupported = useImagesSupported();
  const jobs = useOpenJobs().length;
  const suggestions = useAtomValue(pendingNoteSuggestionsAtom);
  const isMissing: Readonly<Partial<Record<PageId, boolean>>> = {
    central: !hasMaestro,
    canvas: !hasTeammates,
    secondBrain: !hasNotes,
    images: !imagesSupported,
  };
  const pages = (Object.keys(PAGE_ICONS) as PageId[]).filter(
    (id) => !hidden.includes(id) && isMissing[id] !== true,
  );
  if (pages.length === 0) return null;
  const isActive = (id: PageId) => {
    if (id === "code" || id === "conversations") return props.filter === id;
    // The Maestro's own row stands for the same page while the teammates show as rows.
    if (id === "central" && teammatesView === "rows") return false;
    return pathname === PAGE_PATHS[id];
  };
  const select = (id: PageId) => {
    if (id === "code" || id === "conversations") {
      props.onFilterChange(props.filter === id ? "all" : id);
      return;
    }
    if (isMobile) setOpenMobile(false);
    if (id === "central") void navigate({ to: PAGE_PATHS.central, search: { panel: "board" } });
    else void navigate({ to: PAGE_PATHS[id] });
  };
  const ends: Readonly<Partial<Record<PageId, ReactNode>>> = {
    central:
      jobs === 0 ? null : (
        <SidebarLineCount
          count={jobs}
          label={gt`${plural({ count: jobs }, { one: part`${{ count: jobs }} open job`, other: part`${{ count: jobs }} open jobs` })}`}
        />
      ),
    secondBrain:
      suggestions === 0 ? null : (
        <SidebarLineCount
          isWarning
          count={suggestions}
          label={gt`${plural({ count: suggestions }, { one: part`${{ count: suggestions }} pending suggestion`, other: part`${{ count: suggestions }} pending suggestions` })}`}
        />
      ),
  };
  return (
    <SidebarGroup role="group" aria-label={gt`Pages`}>
      {pages.map((id) => {
        const Icon = PAGE_ICONS[id];
        const active = isActive(id);
        return (
          <SidebarLine
            key={id}
            icon={<Icon />}
            isActive={active}
            aria-current={!isFilter(id) && active ? "page" : undefined}
            aria-pressed={isFilter(id) ? active : undefined}
            onClick={() => select(id)}
            end={ends[id]}
          >
            {m(SIDEBAR_NAVIGATION_LABELS[id])}
          </SidebarLine>
        );
      })}
    </SidebarGroup>
  );
}
