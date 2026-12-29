import type {
  CanvasCard as Card,
  CanvasSubagentCard,
  CanvasTeammateCard,
} from "@t3tools/client-runtime/teammate-canvas";
import { canvasCardSize } from "@t3tools/client-runtime/teammate-canvas-layout";
import type { TeammateEntry } from "@t3tools/client-runtime/state/teammates";
import { T, useGT, useMessages } from "gt-react";
import { CheckIcon } from "lucide-react";
import { type KeyboardEvent, memo } from "react";

import { cn } from "../../../lib/utils";
import { useTeammate } from "../../../state/teammates";
import { TeammateCrown } from "../TeammateCrown";
import { TEAMMATE_STATE_LABELS, TeammateFace, TeammateStateIcon } from "../TeammateFace";
import { useModelText } from "../useModelText";
import { useCanvasText } from "./canvasText";

const STATE_COLORS: Partial<Record<CanvasSubagentCard["state"], string>> = {
  waiting: "text-warning-foreground",
  limited: "text-warning-foreground",
  working: "text-info-foreground",
  failed: "text-destructive-foreground",
};

export function CanvasStateRow(props: {
  readonly state: CanvasSubagentCard["state"];
  readonly className?: string;
}) {
  const m = useMessages();
  const { state } = props;
  return (
    <span
      className={cn(
        "flex min-w-0 items-center gap-1.5 text-xs",
        STATE_COLORS[state] ?? "text-muted-foreground",
        props.className,
      )}
    >
      {/* The words next to it already say it. */}
      <span aria-hidden className="flex shrink-0">
        {state === "done" ? (
          <CheckIcon className="size-3.5" />
        ) : (
          <TeammateStateIcon state={state} className="text-current" />
        )}
      </span>
      <span className="truncate">
        {state === "done" ? <T>Finished</T> : m(TEAMMATE_STATE_LABELS[state])}
      </span>
    </span>
  );
}

const ModelText = ({ entry }: { readonly entry: TeammateEntry }) => useModelText(entry);

function TeammateContent({ card }: { readonly card: CanvasTeammateCard }) {
  const entry = useTeammate(card.entryKey);
  return (
    <>
      <span className="flex min-w-0 items-center gap-2.25">
        <TeammateFace face={card.face} color={card.color} className="size-8.5 rounded-lg" />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1.5">
            <span dir="auto" className="truncate text-sm leading-4.5 font-semibold">
              {card.name}
            </span>
            {card.crown === null || entry === null ? null : <TeammateCrown entry={entry} />}
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {entry === null ? <T>Teammate removed</T> : <ModelText entry={entry} />}
          </span>
        </span>
      </span>
      {card.projectTitle === null ? null : (
        <span dir="auto" className="mt-0.5 block truncate text-xs text-muted-foreground">
          {card.projectTitle}
        </span>
      )}
      {card.entryKey === null ? null : <CanvasStateRow state={card.state} className="mt-2" />}
    </>
  );
}

const LOOKS: Readonly<Record<Card["kind"], string>> = {
  teammate: "rounded-lg p-2.25",
  conversation: "rounded-lg p-2.25",
  subagent: "rounded-lg px-2 py-1.5",
};

export const CanvasCard = memo(function CanvasCard(props: {
  readonly card: Card;
  readonly x: number;
  readonly y: number;
  readonly selected: boolean;
  readonly onSelect: (id: string) => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLButtonElement>, id: string) => void;
  readonly onFocus: (element: HTMLElement, id: string) => void;
}) {
  const gt = useGT();
  const { cardName } = useCanvasText();
  const { card } = props;
  const { width, height } = canvasCardSize(card);
  return (
    <button
      type="button"
      data-canvas-item={card.id}
      data-canvas-card={card.id}
      aria-pressed={props.selected}
      onClick={() => props.onSelect(card.id)}
      onKeyDown={(event) => props.onKeyDown(event, card.id)}
      onFocus={(event) => props.onFocus(event.currentTarget, card.id)}
      style={{ left: props.x, top: props.y, width, minHeight: height }}
      className={cn(
        "absolute flex cursor-grab flex-col justify-center border bg-card text-left text-card-foreground select-none hover:border-muted-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
        LOOKS[card.kind],
        props.selected && "border-ring ring-1 ring-ring hover:border-ring",
      )}
    >
      {card.kind === "teammate" ? (
        <TeammateContent card={card} />
      ) : card.kind === "conversation" ? (
        <>
          <span dir="auto" className="block w-full truncate text-sm font-semibold">
            {cardName(card)}
          </span>
          <span className="block text-xs text-muted-foreground">
            <T>Conversation</T>
          </span>
          {card.projectTitle === null ? null : (
            <span dir="auto" className="block w-full truncate text-xs text-muted-foreground">
              {card.projectTitle}
            </span>
          )}
        </>
      ) : (
        <>
          <span dir="auto" className="block w-full truncate text-xs">
            {card.title}
          </span>
          <span className="sr-only">{gt`Subagent of ${{ name: card.callerName }}`}</span>
          <CanvasStateRow state={card.state} className="mt-0.5 w-full" />
        </>
      )}
    </button>
  );
});
