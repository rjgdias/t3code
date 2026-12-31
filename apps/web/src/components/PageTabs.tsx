import { useMessages, type Msg } from "gt-react";
import type { KeyboardEvent } from "react";

import { cn } from "../lib/utils";

/** The names of a page's parts, one of them open. The panel has the id `${id}-panel`. */
export function PageTabs<T extends string>(props: {
  readonly id: string;
  readonly label: string;
  readonly tabs: ReadonlyArray<T>;
  readonly labels: Readonly<Record<T, string | Msg>>;
  readonly tab: T;
  readonly onTab: (tab: T) => void;
}) {
  const m = useMessages();
  const { id, tabs, tab } = props;
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const isRtl = getComputedStyle(event.currentTarget).direction === "rtl";
    const index = tabs.indexOf(tab);
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? tabs.length - 1
          : step === 0
            ? null
            : (index + (isRtl ? -step : step) + tabs.length) % tabs.length;
    if (next === null) return;
    event.preventDefault();
    props.onTab(tabs[next]!);
    event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
  };
  return (
    <div
      role="tablist"
      aria-label={props.label}
      onKeyDown={onKeyDown}
      className="flex shrink-0 items-center gap-1"
    >
      {tabs.map((one) => (
        <button
          key={one}
          type="button"
          role="tab"
          id={`${id}-${one}`}
          aria-selected={one === tab}
          aria-controls={`${id}-panel`}
          tabIndex={one === tab ? 0 : -1}
          onClick={() => props.onTab(one)}
          className={cn(
            "h-8 cursor-pointer rounded-lg px-3 text-sm whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:h-11",
            one === tab
              ? "bg-accent font-semibold text-accent-foreground forced-colors:outline-2 forced-colors:outline-solid"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {m(props.labels[one])}
        </button>
      ))}
    </div>
  );
}
