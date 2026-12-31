import type { CheckResult } from "@t3tools/contracts/maestroPair";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { useId, useState } from "react";

import { cn } from "../../lib/utils";
import { CHECK_OUTCOMES } from "./factoryText";

/** The commands that ran on a version or a batch. What one printed unfolds from its row. */
export function CheckList({ checks }: { readonly checks: ReadonlyArray<CheckResult> }) {
  return checks.length === 0 ? (
    <p className="text-xs text-muted-foreground">
      <T>No command was run on it.</T>
    </p>
  ) : (
    <ul className="space-y-0.5">
      {checks.map((check) => (
        <CheckRow key={check.command} check={check} />
      ))}
    </ul>
  );
}

function CheckRow({ check }: { readonly check: CheckResult }) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const id = useId();
  const [open, setOpen] = useState(false);
  const { label, look } = CHECK_OUTCOMES[check.outcome];
  const seconds = check.durationMs / 1_000;
  const duration =
    seconds < 90
      ? new Intl.NumberFormat(locale, {
          style: "unit",
          unit: "second",
          unitDisplay: "narrow",
          maximumFractionDigits: seconds < 10 ? 1 : 0,
        }).format(seconds)
      : new Intl.NumberFormat(locale, {
          style: "unit",
          unit: "minute",
          unitDisplay: "narrow",
          maximumFractionDigits: 1,
        }).format(seconds / 60);
  const content = (
    <>
      <look.icon aria-hidden className={cn("size-3.5 shrink-0", look.color)} />
      <span dir="ltr" className="min-w-0 flex-1 truncate text-start font-mono">
        {check.command}
      </span>
      <span className={cn("shrink-0", look.color)}>{m(label)}</span>
      {check.outcome === "not-run" ? null : (
        <span className="shrink-0 text-muted-foreground tabular-nums">{duration}</span>
      )}
    </>
  );
  const row = "flex min-h-7 w-full items-center gap-1.5 text-xs pointer-coarse:min-h-11";
  return (
    <li>
      {check.output.trim() === "" ? (
        <div className={row}>{content}</div>
      ) : (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          onClick={() => setOpen(!open)}
          className={cn(
            row,
            "cursor-pointer rounded-md outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          )}
        >
          {content}
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3.5 shrink-0 text-muted-foreground", open && "rotate-180")}
          />
        </button>
      )}
      {open ? (
        <pre
          id={id}
          dir="ltr"
          tabIndex={0}
          aria-label={gt`What ${{ command: check.command }} printed`}
          // What went wrong is at the end.
          ref={(element) => {
            if (element !== null) element.scrollTop = element.scrollHeight;
          }}
          className="my-1 max-h-60 overflow-auto rounded-md bg-muted p-2.5 font-mono text-xs whitespace-pre-wrap wrap-anywhere outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          {check.output}
        </pre>
      ) : null}
    </li>
  );
}
