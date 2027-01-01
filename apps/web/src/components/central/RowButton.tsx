import type { ReactNode } from "react";

import { cn } from "../../lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export const ROW =
  "-mx-2 flex items-center gap-2.25 rounded-md px-2 outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

/** A row that leads somewhere in this page, or unfolds what is under it. */
export function RowButton(props: {
  readonly hint: string;
  readonly label?: string;
  readonly expanded?: boolean | undefined;
  readonly controls?: string | undefined;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={props.label}
            aria-expanded={props.expanded}
            aria-controls={props.controls}
            onClick={props.onClick}
            className={cn(
              ROW,
              "h-8 w-[calc(100%+--spacing(4))] cursor-pointer text-start text-sm pointer-coarse:h-11",
            )}
          />
        }
      >
        {props.children}
      </TooltipTrigger>
      <TooltipPopup>{props.hint}</TooltipPopup>
    </Tooltip>
  );
}
