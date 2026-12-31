import type { ComponentProps, ReactNode } from "react";

import { cn } from "../../lib/utils";

/** A named row above the threads: an icon, its name and, at the end, a count or a mark. */
export function SidebarLine({
  icon,
  end,
  isActive = false,
  children,
  ...props
}: Omit<ComponentProps<"button">, "className" | "style" | "type"> & {
  readonly icon: ReactNode;
  readonly end?: ReactNode;
  readonly isActive?: boolean;
}) {
  return (
    <button
      {...props}
      type="button"
      className={cn(
        "flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-(--control-radius) px-2 text-start text-sm text-sidebar-foreground outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring pointer-coarse:h-11",
        isActive &&
          "bg-sidebar-row-active forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2",
      )}
    >
      <span
        aria-hidden
        className="mx-0.75 flex size-4 shrink-0 items-center justify-center text-sidebar-muted-foreground [&>svg]:size-4"
      >
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {end}
    </button>
  );
}

/** Read out as what it counts, and shown as the number alone. */
export const SidebarLineCount = (props: {
  readonly count: number;
  readonly label: string;
  readonly isWarning?: boolean;
}) => (
  <span
    className={cn(
      "shrink-0 text-xs tabular-nums",
      props.isWarning ? "text-warning-foreground" : "text-sidebar-muted-foreground",
    )}
  >
    <span aria-hidden>{props.count}</span>
    <span className="sr-only">{props.label}</span>
  </span>
);
