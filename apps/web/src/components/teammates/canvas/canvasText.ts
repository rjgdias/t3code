import type {
  CanvasCard,
  CanvasLine,
  CanvasLineState,
} from "@t3tools/client-runtime/teammate-canvas";
import { msg, part, plural, useGT, useMessages } from "gt-react";
import {
  ActivityIcon,
  CheckIcon,
  CircleAlertIcon,
  CircleDashedIcon,
  ClockIcon,
  CloudOffIcon,
  type LucideIcon,
  SquareIcon,
  TriangleAlertIcon,
} from "lucide-react";
import type { SVGAttributes } from "react";

export const LINE_LABELS: Readonly<Record<CanvasLineState, string>> = {
  waiting: msg("Needs you"),
  working: msg("Working on it"),
  stopping: msg("Stopping"),
  sending: msg("Sending"),
  queued: msg("In the queue"),
  reconnecting: msg("Reconnecting"),
  failed: msg("Could not finish"),
  stopped: msg("Stopped"),
  done: msg("Finished"),
};

export const LINE_LOOKS: Readonly<
  Record<
    CanvasLineState,
    {
      readonly icon: LucideIcon;
      readonly color: string;
      readonly line: SVGAttributes<SVGPathElement>;
    }
  >
> = {
  waiting: { icon: CircleAlertIcon, color: "text-warning-foreground", line: { strokeWidth: 2.5 } },
  working: { icon: ActivityIcon, color: "text-info-foreground", line: { strokeWidth: 2.5 } },
  stopping: {
    icon: CircleDashedIcon,
    color: "text-muted-foreground",
    line: { strokeWidth: 1.5, strokeDasharray: "5 5" },
  },
  sending: {
    icon: CircleDashedIcon,
    color: "text-muted-foreground",
    line: { strokeWidth: 1.5, strokeDasharray: "5 5" },
  },
  queued: {
    icon: ClockIcon,
    color: "text-muted-foreground",
    line: { strokeWidth: 1.5, strokeDasharray: "5 5" },
  },
  reconnecting: {
    icon: CloudOffIcon,
    color: "text-muted-foreground",
    line: { strokeWidth: 1.5, strokeDasharray: "2 4" },
  },
  failed: {
    icon: TriangleAlertIcon,
    color: "text-destructive-foreground",
    line: { strokeWidth: 2 },
  },
  stopped: {
    icon: SquareIcon,
    color: "text-muted-foreground",
    line: { strokeWidth: 1.5, opacity: 0.7 },
  },
  done: {
    icon: CheckIcon,
    color: "text-muted-foreground",
    line: { strokeWidth: 1.5, opacity: 0.7 },
  },
};

export function useCanvasText() {
  const gt = useGT();
  const m = useMessages();
  const cardName = (card: CanvasCard) =>
    card.kind === "teammate"
      ? card.name
      : card.kind === "subagent"
        ? card.title
        : (card.title ?? gt`Conversation not available`);
  return {
    cardName,
    /** The whole line as a sentence, for whoever cannot see it. */
    lineSentence: (line: CanvasLine, from: CanvasCard, to: CanvasCard) => {
      const names = {
        from: to.kind === "subagent" ? to.callerName : cardName(from),
        to: cardName(to),
        state: m(LINE_LABELS[line.state]),
      };
      const count = line.requestIds.length;
      return count > 1
        ? gt`${{ from: names.from }} asked ${{ to: names.to }}: ${{ state: names.state }}, ${plural({ count }, { one: part`${{ count }} request`, other: part`${{ count }} requests` })}`
        : gt`${{ from: names.from }} asked ${{ to: names.to }}: ${{ state: names.state }}`;
    },
  };
}
