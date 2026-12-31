import type { ReactNode } from "react";

import { cn } from "../../lib/utils";

/** A commit or a folder in its list: a line for what it is and a quieter one under it. */
export function CodeRow(props: {
  readonly isOpen: boolean;
  readonly takesFocus?: boolean;
  readonly icon?: ReactNode;
  readonly title: ReactNode;
  readonly end?: ReactNode;
  readonly detail: ReactNode;
  readonly onOpen: () => void;
}) {
  return (
    <li className="list-none [contain-intrinsic-size:auto_52px] [content-visibility:auto]">
      <button
        type="button"
        autoFocus={props.takesFocus}
        aria-current={props.isOpen ? "true" : undefined}
        onClick={props.onOpen}
        className={cn(
          "flex h-13 w-full cursor-pointer items-center gap-2.5 px-4 text-start outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          props.isOpen &&
            "bg-accent text-accent-foreground forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2",
        )}
      >
        {props.icon}
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-2 text-sm">
            <span className="min-w-0 flex-1 truncate">{props.title}</span>
            {props.end}
          </span>
          <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
            {props.detail}
          </span>
        </span>
      </button>
    </li>
  );
}
