import {
  type CanvasCard as Card,
  type CanvasGroup,
  type CanvasLine,
  isCanvasLineOpen,
} from "@t3tools/client-runtime/teammate-canvas";
import {
  canvasCardSize,
  type CanvasCurve,
  canvasCurve,
  canvasGroupRects,
  type CanvasPoint,
  type CanvasPositions,
  type CanvasRect,
  type CanvasSize,
  type CanvasView,
  fitCanvas,
  placeCanvasLabels,
  revealInCanvas,
  zoomCanvasAt,
} from "@t3tools/client-runtime/teammate-canvas-layout";
import { T, useGT, useMessages } from "gt-react";
import { MinusIcon, PlusIcon } from "lucide-react";
import {
  type KeyboardEvent,
  memo,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { useStableCallback } from "../../../hooks/useStableCallback";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { CanvasCard } from "./CanvasCard";
import { LINE_LABELS, LINE_LOOKS, useCanvasText } from "./canvasText";

const DRAG_THRESHOLD = 5;
const ZOOM_STEP = 1.2;
const LABEL_HEIGHT = 24;
const ARROW_STEPS: Readonly<Record<string, CanvasPoint>> = {
  ArrowLeft: { x: -8, y: 0 },
  ArrowRight: { x: 8, y: 0 },
  ArrowUp: { x: 0, y: -8 },
  ArrowDown: { x: 0, y: 8 },
};

const sizeOf = (element: HTMLElement): CanvasSize => ({
  width: element.clientWidth,
  height: element.clientHeight,
});

const LinePath = memo(function LinePath(props: {
  readonly line: CanvasLine;
  readonly path: string;
  readonly arrow: string;
  readonly selected: boolean;
  readonly onSelect: (id: string) => void;
}) {
  const { line } = props;
  const look = LINE_LOOKS[line.state];
  return (
    <g className={look.color}>
      {line.kind === "subagent" ? (
        <path
          d={props.path}
          fill="none"
          strokeDasharray="1 5"
          strokeLinecap="round"
          className="stroke-current stroke-2"
        />
      ) : (
        <>
          <path
            d={props.path}
            fill="none"
            {...look.line}
            {...(props.selected ? { strokeWidth: 3.5 } : undefined)}
            className="stroke-current"
          />
          <path d={props.arrow} className="fill-current" />
        </>
      )}
      {/* The button on the line does the same for the keyboard. */}
      <path
        d={props.path}
        onClick={() => props.onSelect(line.id)}
        fill="none"
        pointerEvents="stroke"
        strokeWidth={18}
        vectorEffect="non-scaling-stroke"
        className="cursor-pointer stroke-transparent"
      />
    </g>
  );
});

const LineLabel = memo(function LineLabel(props: {
  readonly line: CanvasLine;
  readonly text: string;
  readonly sentence: string;
  readonly x: number;
  readonly y: number;
  readonly selected: boolean;
  readonly onSelect: (id: string) => void;
  readonly onFocus: (element: HTMLElement, id: string) => void;
}) {
  const { line } = props;
  const { icon: Icon, color } = LINE_LOOKS[line.state];
  return (
    <button
      type="button"
      data-canvas-item={line.id}
      aria-label={props.sentence}
      // A subagent's line opens the subagent, and is never the thing selected.
      aria-pressed={line.kind === "subagent" ? undefined : props.selected}
      onClick={() => props.onSelect(line.id)}
      onFocus={(event) => props.onFocus(event.currentTarget, line.id)}
      style={{ left: props.x, top: props.y }}
      className={cn(
        "absolute flex -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center gap-1.5 rounded-md border bg-background px-1.75 py-0.5 text-xs whitespace-nowrap select-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
        color,
        props.selected && "border-ring ring-1 ring-ring",
        (line.kind === "subagent" || !isCanvasLineOpen(line)) &&
          !props.selected &&
          "pointer-events-none opacity-0 focus-visible:opacity-100",
      )}
    >
      <Icon aria-hidden className="size-3.5 shrink-0" />
      {props.text}
    </button>
  );
});

type Gesture =
  | {
      readonly kind: "card";
      readonly id: string;
      readonly pointer: number;
      readonly start: CanvasPoint;
      readonly from: CanvasPoint;
      moved: boolean;
    }
  | {
      readonly kind: "pan";
      readonly pointer: number;
      readonly start: CanvasPoint;
      readonly from: CanvasView;
      moved: boolean;
    }
  | {
      readonly kind: "pinch";
      readonly from: CanvasView;
      readonly middle: CanvasPoint;
      readonly distance: number;
    };

/** The drawing: cards over lines, moved and zoomed as one. It keeps no state of the requests. */
export function CanvasStage(props: {
  readonly label: string;
  readonly cards: ReadonlyArray<Card>;
  readonly lines: ReadonlyArray<CanvasLine>;
  /** Projects to frame, in the canvas that shows them all. */
  readonly groups: ReadonlyArray<CanvasGroup>;
  readonly places: CanvasPositions;
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
  readonly onMove: (id: string, point: CanvasPoint) => void;
  /** Lays the cards out again and returns where they went. */
  readonly onArrange: () => CanvasPositions;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const { lineSentence } = useCanvasText();
  const { cards, lines, places, selectedId } = props;
  const stageRef = useRef<HTMLElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const pointers = useRef(new Map<number, CanvasPoint>());
  const swallowClick = useRef(false);
  const [view, setView] = useState<CanvasView>({ x: 0, y: 0, zoom: 1 });
  const [dragged, setDragged] = useState<{ readonly id: string; readonly to: CanvasPoint } | null>(
    null,
  );

  const placeOf = (id: string) => (dragged?.id === id ? dragged.to : places[id]!);
  const rects = new Map<string, CanvasRect>(
    cards.map((card) => [card.id, { ...placeOf(card.id), ...canvasCardSize(card) }]),
  );
  const frames = canvasGroupRects(props.groups, cards, (id) => rects.get(id));
  const byId = new Map(cards.map((card) => [card.id, card]));
  const lineIds = new Set(lines.map(({ id }) => id));
  const curves = new Map<string, CanvasCurve>(
    lines.map(({ id, from, to }) => [
      id,
      canvasCurve(rects.get(from)!, rects.get(to)!, lineIds.has(`${to}>${from}`)),
    ]),
  );
  const labelled = lines.map((line) => {
    const state = m(LINE_LABELS[line.state]);
    return { line, text: line.openCount > 1 ? `${state} · ${line.openCount}` : state };
  });
  const rank = (line: CanvasLine) =>
    line.kind === "subagent" ? 3 : line.state === "waiting" ? 0 : isCanvasLineOpen(line) ? 1 : 2;
  const labelPoints = placeCanvasLabels(
    labelled
      .toSorted((left, right) => rank(left.line) - rank(right.line))
      .map(({ line, text }) => ({
        id: line.id,
        curve: curves.get(line.id)!,
        size: { width: 36 + text.length * 6.5, height: LABEL_HEIGHT },
      })),
    [...rects.values()],
  );

  const rectOf = (id: string): CanvasRect | null => {
    const label = labelPoints.get(id);
    return label === undefined
      ? (rects.get(id) ?? null)
      : { x: label.x - 40, y: label.y - LABEL_HEIGHT / 2, width: 80, height: LABEL_HEIGHT };
  };
  const reveal = useStableCallback((id: string) => {
    const [stage, rect] = [stageRef.current, rectOf(id)];
    if (stage && rect) setView((current) => revealInCanvas(current, rect, sizeOf(stage)));
  });
  const fit = (positions: CanvasPositions) => {
    const stage = stageRef.current;
    if (!stage) return;
    const placed = new Map<string, CanvasRect>(
      cards.map((card) => [card.id, { ...positions[card.id]!, ...canvasCardSize(card) }]),
    );
    const framed = canvasGroupRects(props.groups, cards, (id) => placed.get(id));
    setView(fitCanvas([...placed.values(), ...framed.map(({ rect }) => rect)], sizeOf(stage)));
  };
  const zoomBy = (factor: number, at?: CanvasPoint) => {
    const stage = stageRef.current;
    if (!stage) return;
    const { width, height } = sizeOf(stage);
    setView((current) => zoomCanvasAt(current, at ?? { x: width / 2, y: height / 2 }, factor));
  };
  const pointOf = (event: { readonly clientX: number; readonly clientY: number }) => {
    const box = stageRef.current!.getBoundingClientRect();
    return { x: event.clientX - box.x, y: event.clientY - box.y };
  };
  const wheel = useStableCallback((event: WheelEvent) => {
    event.preventDefault();
    const lineHeight = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
    // A pinch on a trackpad arrives as a wheel with Ctrl held, in much smaller steps.
    const speed = event.ctrlKey ? 0.01 : 0.0015;
    zoomBy(Math.exp(-event.deltaY * lineHeight * speed), pointOf(event));
  });
  const fitNow = useStableCallback(() => fit(places));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the first view needs the measured stage, and React's wheel listener is passive
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    fitNow();
    stage.addEventListener("wheel", wheel, { passive: false });
    return () => stage.removeEventListener("wheel", wheel);
  }, [fitNow, stageRef, wheel]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the detail takes room from the stage only once it is laid out
  useLayoutEffect(() => {
    if (selectedId !== null) reveal(selectedId);
  }, [selectedId, reveal]);

  const endGesture = () => {
    gesture.current = null;
    setDragged(null);
  };
  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    const target = event.target as Element;
    if (event.button !== 0 || target.closest("[data-canvas-controls]")) return;
    swallowClick.current = false;
    const start = pointOf(event);
    pointers.current.set(event.pointerId, start);
    const [first, second] = [...pointers.current.values()];
    if (first && second) {
      setDragged(null);
      swallowClick.current = true;
      gesture.current = {
        kind: "pinch",
        from: view,
        middle: { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 },
        distance: Math.max(1, Math.hypot(first.x - second.x, first.y - second.y)),
      };
      return;
    }
    const id = target.closest<HTMLElement>("[data-canvas-card]")?.dataset["canvasCard"];
    const pointer = event.pointerId;
    gesture.current =
      id === undefined
        ? { kind: "pan", pointer, start, from: view, moved: false }
        : { kind: "card", id, pointer, start, from: places[id]!, moved: false };
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const current = gesture.current;
    if (current === null || !pointers.current.has(event.pointerId)) return;
    const now = pointOf(event);
    pointers.current.set(event.pointerId, now);
    if (current.kind === "pinch") {
      const [first, second] = [...pointers.current.values()];
      if (!first || !second) return;
      const middle = { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
      const distance = Math.hypot(first.x - second.x, first.y - second.y);
      const zoomed = zoomCanvasAt(current.from, current.middle, distance / current.distance);
      setView({
        ...zoomed,
        x: zoomed.x + middle.x - current.middle.x,
        y: zoomed.y + middle.y - current.middle.y,
      });
      return;
    }
    if (event.pointerId !== current.pointer) return;
    const by = { x: now.x - current.start.x, y: now.y - current.start.y };
    if (!current.moved) {
      if (Math.hypot(by.x, by.y) < DRAG_THRESHOLD) return;
      current.moved = true;
      swallowClick.current = true;
      // Only now: a captured pointer would take the click away from the card.
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    if (current.kind === "pan") {
      setView({ ...current.from, x: current.from.x + by.x, y: current.from.y + by.y });
    } else {
      setDragged({
        id: current.id,
        to: {
          x: Math.round(current.from.x + by.x / view.zoom),
          y: Math.round(current.from.y + by.y / view.zoom),
        },
      });
    }
  };
  const onPointerUp = (event: ReactPointerEvent<HTMLElement>) => {
    const current = gesture.current;
    pointers.current.delete(event.pointerId);
    if (current?.kind === "card" && current.moved && dragged !== null) {
      props.onMove(dragged.id, dragged.to);
    }
    endGesture();
  };
  const onPointerCancel = (event: ReactPointerEvent<HTMLElement>) => {
    pointers.current.delete(event.pointerId);
    endGesture();
  };

  const onFocus = useStableCallback((element: HTMLElement, id: string) => {
    if (element.matches(":focus-visible")) reveal(id);
  });
  const onCardKeyDown = useStableCallback((event: KeyboardEvent<HTMLButtonElement>, id: string) => {
    const step = ARROW_STEPS[event.key];
    if (step === undefined || id !== selectedId || event.altKey || event.ctrlKey || event.metaKey)
      return;
    event.preventDefault();
    const times = event.shiftKey ? 4 : 1;
    const from = places[id]!;
    const to = { x: from.x + step.x * times, y: from.y + step.y * times };
    props.onMove(id, to);
    const stage = stageRef.current;
    const rect = rects.get(id);
    if (stage && rect) {
      setView((current) => revealInCanvas(current, { ...rect, ...to }, sizeOf(stage)));
    }
  });
  const onSelect = useStableCallback(props.onSelect);

  return (
    <section
      ref={stageRef}
      aria-label={props.label}
      data-canvas-stage
      tabIndex={-1}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onClickCapture={(event) => {
        if (!swallowClick.current) return;
        swallowClick.current = false;
        // A click from the keyboard is never the end of a gesture.
        if (event.detail === 0) return;
        event.stopPropagation();
        event.preventDefault();
      }}
      style={{
        backgroundImage: "radial-gradient(var(--border) 1px, transparent 1px)",
        backgroundSize: "22px 22px",
        backgroundPosition: `${view.x}px ${view.y}px`,
      }}
      // Clipped rather than hidden: focusing a card out of sight would scroll a hidden overflow.
      className="relative min-h-0 min-w-0 flex-1 cursor-grab touch-none overflow-clip bg-background outline-none active:cursor-grabbing"
    >
      <div
        style={{
          transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`,
        }}
        className="absolute inset-0 origin-top-left"
      >
        {frames.map(({ id, title, rect }) => (
          <div
            key={id}
            style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
            className="pointer-events-none absolute rounded-xl border border-dashed"
          >
            <p
              dir="auto"
              className="absolute inset-x-3 top-2 truncate text-xs text-muted-foreground"
            >
              {title === "" ? <T>Project removed</T> : title}
            </p>
          </div>
        ))}
        <svg aria-hidden className="absolute top-0 left-0 size-px overflow-visible">
          {lines.map((line) => {
            const curve = curves.get(line.id)!;
            return (
              <LinePath
                key={line.id}
                line={line}
                path={curve.path}
                arrow={curve.arrow}
                selected={selectedId === line.id}
                onSelect={onSelect}
              />
            );
          })}
        </svg>
        {cards.map((card) => {
          const { x, y } = placeOf(card.id);
          return (
            <CanvasCard
              key={card.id}
              card={card}
              x={x}
              y={y}
              selected={selectedId === card.id}
              onSelect={onSelect}
              onKeyDown={onCardKeyDown}
              onFocus={onFocus}
            />
          );
        })}
        {labelled.map(({ line, text }) => {
          const point = labelPoints.get(line.id)!;
          return (
            <LineLabel
              key={line.id}
              line={line}
              text={text}
              sentence={lineSentence(line, byId.get(line.from)!, byId.get(line.to)!)}
              x={point.x}
              y={point.y}
              selected={selectedId === line.id}
              onSelect={onSelect}
              onFocus={onFocus}
            />
          );
        })}
      </div>
      {props.children}
      <div
        data-canvas-controls
        role="group"
        aria-label={gt`Canvas controls`}
        className="absolute bottom-3 left-3 flex cursor-default gap-1.5"
      >
        <Button
          size="icon-sm"
          variant="outline"
          aria-label={gt`Zoom out`}
          onClick={() => zoomBy(1 / ZOOM_STEP)}
        >
          <MinusIcon />
        </Button>
        <Button
          size="icon-sm"
          variant="outline"
          aria-label={gt`Zoom in`}
          onClick={() => zoomBy(ZOOM_STEP)}
        >
          <PlusIcon />
        </Button>
        <Button size="sm" variant="outline" onClick={() => fit(props.onArrange())}>
          <T context="verb, lays the cards of a drawing out again">Tidy up</T>
        </Button>
      </div>
    </section>
  );
}
