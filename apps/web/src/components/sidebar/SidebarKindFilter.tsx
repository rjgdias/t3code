import type { ThreadKindFilter } from "@t3tools/client-runtime/state/thread-date-sections";
import { type Msg, msg, part, plural, T, useGT, useMessages } from "gt-react";
import { CircleAlertIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { READABLE_MUTED } from "../secondBrain/readableMuted";
import { Button } from "../ui/button";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { SidebarLine } from "./SidebarLine";

const KINDS = ["all", "code", "conversations"] as const satisfies readonly ThreadKindFilter[];
const LABELS: Readonly<Record<ThreadKindFilter, string | Msg>> = {
  all: msg({ context: "filter of the thread list, very short: threads of every kind" })`All`,
  code: msg({
    context: "filter of the thread list, very short: threads that belong to a project",
  })`In projects`,
  conversations: msg({
    context: "filter of the thread list, very short: threads outside any project",
  })`Standalone`,
};

/** Narrows the list below it to one kind of thread, and says who waits where it does not look. */
export function SidebarKindFilter(props: {
  readonly filter: ThreadKindFilter;
  readonly waitingOutside: number;
  readonly onChange: (filter: ThreadKindFilter) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { waitingOutside: count } = props;
  return (
    <div className={cn("mb-2 flex flex-col gap-1", READABLE_MUTED)}>
      <ToggleGroup
        aria-label={gt`Show threads`}
        className="w-full"
        value={[props.filter]}
        onValueChange={([next]) => {
          const kind = KINDS.find((candidate) => candidate === next);
          if (kind !== undefined) props.onChange(kind);
        }}
      >
        {KINDS.map((kind) => (
          <ToggleGroupItem key={kind} value={kind} className="min-w-0 flex-auto">
            <span className="truncate">{m(LABELS[kind])}</span>
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {count > 0 ? (
        <SidebarLine
          icon={<CircleAlertIcon className="text-warning-foreground" />}
          onClick={() => props.onChange("all")}
        >
          <span role="status" className="text-warning-foreground">
            {gt`${plural({ count }, { one: part`${{ count }} outside needs you`, other: part`${{ count }} outside need you` })}`}
          </span>
        </SidebarLine>
      ) : null}
    </div>
  );
}

export function SidebarKindFilterEmpty(props: {
  readonly filter: Exclude<ThreadKindFilter, "all">;
  readonly onSeeAll: () => void;
}) {
  return (
    <>
      <span className={cn("text-muted-foreground", READABLE_MUTED)}>
        {props.filter === "code" ? (
          <T>No active threads in projects</T>
        ) : (
          <T>No active standalone threads</T>
        )}
      </span>
      <Button size="xs" variant="outline" onClick={props.onSeeAll}>
        <T context="button, threads of every kind">See all</T>
      </Button>
    </>
  );
}
