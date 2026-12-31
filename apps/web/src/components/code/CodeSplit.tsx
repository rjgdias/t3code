import { T } from "gt-react";
import { ArrowLeftIcon } from "lucide-react";
import { type ReactNode, useRef } from "react";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";

/** `wide` also has room for the files inside a diff. `narrow` shows the list or what it opened. */
export type CodeSize = "wide" | "medium" | "narrow";

export const codeSizeOf = (width: number): CodeSize =>
  width >= 1152 ? "wide" : width >= 760 ? "medium" : "narrow";

function focusedElement(root: DocumentOrShadowRoot): HTMLElement | null {
  const focused = root.activeElement as HTMLElement | null;
  // The file trees keep their rows in a shadow root.
  return (focused?.shadowRoot && focusedElement(focused.shadowRoot)) ?? focused;
}

/** A list and what is open from it, side by side or one at a time. Each scrolls by itself. */
export function CodeSplit(props: {
  readonly size: CodeSize;
  readonly list: ReactNode;
  readonly listLabel: string;
  readonly contentLabel: string;
  readonly isOpen: boolean;
  readonly onBack: () => void;
  readonly children: ReactNode;
}) {
  const isNarrow = props.size === "narrow";
  const openerRef = useRef<HTMLElement | null>(null);
  /** Takes the focus when it covers the list, and gives it back to the row that opened it. */
  const holdFocus = (element: HTMLElement | null) => {
    if (element === null) return;
    const focused = focusedElement(element.ownerDocument);
    // Strict mode attaches twice, the second time with the focus already here.
    if (focused !== element) openerRef.current = focused;
    element.focus();
    return () => {
      // The list is still hidden while this leaves.
      queueMicrotask(() => {
        if (openerRef.current?.isConnected) openerRef.current.focus();
      });
    };
  };
  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <section
        aria-label={props.listLabel}
        hidden={isNarrow && props.isOpen}
        className={cn(
          "min-h-0 flex-col border-border/60 not-[[hidden]]:flex",
          isNarrow
            ? "min-w-0 flex-1"
            : props.size === "wide"
              ? "w-88 shrink-0 border-e"
              : "w-72 shrink-0 border-e",
        )}
      >
        {props.list}
      </section>
      {isNarrow && !props.isOpen ? null : (
        <section
          aria-label={props.contentLabel}
          tabIndex={-1}
          ref={isNarrow ? holdFocus : undefined}
          className="flex min-h-0 min-w-0 flex-1 flex-col outline-none"
        >
          {isNarrow ? (
            <div className="shrink-0 border-b border-border/60 px-2 py-1.5">
              <Button size="sm" variant="ghost" onClick={props.onBack}>
                <ArrowLeftIcon className="rtl:-scale-x-100" />
                <T>Back</T>
              </Button>
            </div>
          ) : null}
          {props.children}
        </section>
      )}
    </div>
  );
}

/** A line of text where a list or a diff would be. */
export function CodeNote(props: {
  readonly isError?: boolean;
  readonly isLoading?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div
      role={props.isError ? "alert" : props.isLoading ? "status" : undefined}
      className="flex flex-col items-start gap-2.5 p-4 text-sm text-muted-foreground"
    >
      {props.children}
    </div>
  );
}

/** A line across the page or a column that says what is missing from it. */
export const CodeStrip = (props: { readonly children: ReactNode }) => (
  <p
    role="status"
    className="shrink-0 border-b border-border/60 px-4 py-2 text-xs text-warning-foreground"
  >
    {props.children}
  </p>
);
