import {
  type CanvasCard,
  type CanvasGroup,
  type CanvasLine,
  groupInOrder,
} from "./teammateCanvas.ts";

export interface CanvasPoint {
  readonly x: number;
  readonly y: number;
}
export interface CanvasSize {
  readonly width: number;
  readonly height: number;
}
export type CanvasRect = CanvasPoint & CanvasSize;
export type CanvasPositions = Readonly<Record<string, CanvasPoint>>;
/** What moves the drawing: `screen = canvas * zoom + (x, y)`. */
export interface CanvasView extends CanvasPoint {
  readonly zoom: number;
}

const TEAMMATE_SIZE: CanvasSize = { width: 186, height: 86 };
const PROJECT_LINE_HEIGHT = 18;
const COLUMN_GAP = 58;
/** Room for a line's label between two rows. */
const ROW_GAP = 72;
const SUBAGENT_GAP = 12;
const CARD_MARGIN = 20;
const ROW_WIDTH = 1_240;
const SUBAGENTS_PER_ROW = 3;
const GROUP_GAP = 32;
/** Between a group's border and its cards. The top has its title too. */
const GROUP_PADDING = { side: 16, top: 38, bottom: 16 };

export function canvasCardSize(card: CanvasCard): CanvasSize {
  if (card.kind === "subagent") return { width: 150, height: 58 };
  const base = card.kind === "conversation" ? { width: 226, height: 62 } : TEAMMATE_SIZE;
  return card.projectTitle === null ? base : { ...base, height: base.height + PROJECT_LINE_HEIGHT };
}

const overlaps = (left: CanvasRect, right: CanvasRect, margin: number) =>
  left.x < right.x + right.width + margin &&
  right.x < left.x + left.width + margin &&
  left.y < right.y + right.height + margin &&
  right.y < left.y + left.height + margin;

/** How far each card is from where the work starts. Work that goes around in a circle ends there. */
function levelsOf(cards: ReadonlyArray<CanvasCard>, lines: ReadonlyArray<CanvasLine>) {
  const targets = new Map<string, string[]>();
  const called = new Set<string>();
  for (const { kind, from, to } of lines) {
    if (kind === "subagent") continue;
    targets.set(from, [...(targets.get(from) ?? []), to]);
    called.add(to);
  }
  const levels = new Map<string, number>();
  const visit = (seeds: ReadonlyArray<string>) => {
    let row = seeds.filter((id) => !levels.has(id));
    for (let level = 0; row.length > 0; level += 1) {
      for (const id of row) levels.set(id, level);
      row = [...new Set(row.flatMap((id) => targets.get(id) ?? []))].filter(
        (id) => !levels.has(id),
      );
    }
  };
  const callers = cards.filter(({ id }) => targets.has(id));
  visit(callers.filter(({ kind }) => kind === "conversation").map(({ id }) => id));
  visit(callers.filter(({ id }) => !called.has(id)).map(({ id }) => id));
  for (const { id } of callers) visit([id]);
  return levels;
}

/** Conversations on top, who they called below, subagents under their teammate, the rest in rows. */
function arrange(
  cards: ReadonlyArray<CanvasCard>,
  lines: ReadonlyArray<CanvasLine>,
): CanvasPositions {
  const levels = levelsOf(cards, lines);
  // Whoever leads the others is above them, even before any work goes between them.
  for (const card of cards) {
    if (card.kind === "teammate" && card.crown === "lead" && card.group !== null) {
      levels.set(card.id, -1);
    }
  }
  const owners = new Map<string, string>();
  for (const { kind, from, to } of lines) {
    if (kind === "subagent") owners.set(to, owners.get(from) ?? from);
  }
  const subagents = new Map<string, CanvasCard[]>();
  for (const card of cards) {
    const owner = owners.get(card.id);
    if (owner !== undefined) subagents.set(owner, [...(subagents.get(owner) ?? []), card]);
  }
  const rows = new Map<number, CanvasCard[]>();
  for (const card of cards) {
    if (owners.has(card.id)) continue;
    const level = levels.get(card.id) ?? Number.POSITIVE_INFINITY;
    rows.set(level, [...(rows.get(level) ?? []), card]);
  }

  interface Block {
    readonly card: CanvasCard;
    readonly children: ReadonlyArray<CanvasCard>;
    readonly width: number;
    readonly height: number;
  }
  const blockOf = (card: CanvasCard): Block => {
    const children = subagents.get(card.id) ?? [];
    const size = canvasCardSize(card);
    if (children.length === 0) return { card, children, ...size };
    const child = canvasCardSize(children[0]!);
    const columns = Math.min(children.length, SUBAGENTS_PER_ROW);
    const childRows = Math.ceil(children.length / SUBAGENTS_PER_ROW);
    return {
      card,
      children,
      width: Math.max(size.width, columns * (child.width + SUBAGENT_GAP) - SUBAGENT_GAP),
      height: size.height + ROW_GAP + childRows * (child.height + SUBAGENT_GAP) - SUBAGENT_GAP,
    };
  };
  const packed: Array<{ readonly blocks: Block[]; width: number }> = [];
  for (const [, row] of [...rows].sort(([left], [right]) => left - right)) {
    let current: { readonly blocks: Block[]; width: number } | null = null;
    for (const block of row.map(blockOf)) {
      if (current === null || current.width + COLUMN_GAP + block.width > ROW_WIDTH) {
        current = { blocks: [], width: -COLUMN_GAP };
        packed.push(current);
      }
      current.blocks.push(block);
      current.width += COLUMN_GAP + block.width;
    }
  }
  const width = Math.max(0, ...packed.map((row) => row.width));
  const positions: Record<string, CanvasPoint> = {};
  let y = 0;
  for (const row of packed) {
    let x = (width - row.width) / 2;
    for (const block of row.blocks) {
      const size = canvasCardSize(block.card);
      positions[block.card.id] = { x: Math.round(x + (block.width - size.width) / 2), y };
      block.children.forEach((child, index) => {
        const { width: childWidth, height } = canvasCardSize(child);
        const line = Math.floor(index / SUBAGENTS_PER_ROW);
        const inLine = Math.min(
          block.children.length - line * SUBAGENTS_PER_ROW,
          SUBAGENTS_PER_ROW,
        );
        const lineWidth = inLine * (childWidth + SUBAGENT_GAP) - SUBAGENT_GAP;
        positions[child.id] = {
          x: Math.round(
            x +
              (block.width - lineWidth) / 2 +
              (index % SUBAGENTS_PER_ROW) * (childWidth + SUBAGENT_GAP),
          ),
          y: y + size.height + ROW_GAP + line * (height + SUBAGENT_GAP),
        };
      });
      x += block.width + COLUMN_GAP;
    }
    y += Math.max(...row.blocks.map(({ height }) => height)) + ROW_GAP;
  }
  return positions;
}

const groupOf = (card: CanvasCard) => (card.kind === "conversation" ? null : card.group);

function boundsOf(rects: ReadonlyArray<CanvasRect>): CanvasRect {
  const x = Math.min(...rects.map((rect) => rect.x));
  const y = Math.min(...rects.map((rect) => rect.y));
  return {
    x,
    y,
    width: Math.max(...rects.map((rect) => rect.x + rect.width)) - x,
    height: Math.max(...rects.map((rect) => rect.y + rect.height)) - y,
  };
}

/** The box around the cards of each project. It follows them when they are moved. */
export function canvasGroupRects(
  groups: ReadonlyArray<CanvasGroup>,
  cards: ReadonlyArray<CanvasCard>,
  rectOf: (cardId: string) => CanvasRect | undefined,
): ReadonlyArray<CanvasGroup & { readonly rect: CanvasRect }> {
  return groups.flatMap((group) => {
    const rects = cards.flatMap((card) =>
      groupOf(card) === group.id ? (rectOf(card.id) ?? []) : [],
    );
    if (rects.length === 0) return [];
    const { x, y, width, height } = boundsOf(rects);
    const { side, top, bottom } = GROUP_PADDING;
    return [
      {
        ...group,
        rect: { x: x - side, y: y - top, width: width + side * 2, height: height + top + bottom },
      },
    ];
  });
}

/** What belongs to no project on top, and the projects in rows below, each arranged by itself. */
function arrangeGroups(
  cards: ReadonlyArray<CanvasCard>,
  lines: ReadonlyArray<CanvasLine>,
): CanvasPositions {
  const parts = [...groupInOrder(cards, groupOf)].map(([group, members]) => {
    const ids = new Set(members.map(({ id }) => id));
    const positions = arrange(
      members,
      lines.filter(({ from, to }) => ids.has(from) && ids.has(to)),
    );
    const bounds = boundsOf(
      members.map((card) => ({ ...positions[card.id]!, ...canvasCardSize(card) })),
    );
    const padding = group === null ? { side: 0, top: 0, bottom: 0 } : GROUP_PADDING;
    return {
      group,
      positions,
      bounds,
      padding,
      width: bounds.width + padding.side * 2,
      height: bounds.height + padding.top + padding.bottom,
    };
  });
  const rows: Array<{ readonly parts: Array<(typeof parts)[number]>; width: number }> = [];
  for (const part of [...parts].sort(
    (left, right) => Number(left.group !== null) - Number(right.group !== null),
  )) {
    const row = rows.at(-1);
    if (
      row === undefined ||
      row.parts[0]!.group === null ||
      row.width + GROUP_GAP + part.width > ROW_WIDTH
    ) {
      rows.push({ parts: [part], width: part.width });
    } else {
      row.parts.push(part);
      row.width += GROUP_GAP + part.width;
    }
  }
  const width = Math.max(0, ...rows.map((row) => row.width));
  const placed: Record<string, CanvasPoint> = {};
  let y = 0;
  for (const row of rows) {
    let x = (width - row.width) / 2;
    for (const part of row.parts) {
      for (const [id, point] of Object.entries(part.positions)) {
        placed[id] = {
          x: Math.round(x + part.padding.side + point.x - part.bounds.x),
          y: Math.round(y + part.padding.top + point.y - part.bounds.y),
        };
      }
      x += part.width + GROUP_GAP;
    }
    y += Math.max(...row.parts.map(({ height }) => height)) + ROW_GAP;
  }
  return placed;
}

/** The free place closest to the wanted one, looked for in growing squares around it. */
function nearestFree(wanted: CanvasRect, taken: ReadonlyArray<CanvasRect>): CanvasPoint {
  const step = { x: 28, y: 22 };
  const isFree = (point: CanvasPoint) =>
    !taken.some((other) => overlaps({ ...wanted, ...point }, other, CARD_MARGIN));
  if (isFree(wanted)) return { x: wanted.x, y: wanted.y };
  for (let ring = 1; ring <= 80; ring += 1) {
    let best: { readonly point: CanvasPoint; readonly distance: number } | null = null;
    for (let column = -ring; column <= ring; column += 1) {
      const edge = Math.abs(column) === ring;
      for (let row = -ring; row <= ring; row += edge ? 1 : ring * 2) {
        const point = { x: wanted.x + column * step.x, y: wanted.y + row * step.y };
        const distance = Math.hypot(column * step.x, row * step.y);
        if ((best === null || distance < best.distance) && isFree(point)) {
          best = { point, distance };
        }
      }
    }
    if (best !== null) return best.point;
  }
  return { x: wanted.x, y: Math.max(...taken.map((rect) => rect.y + rect.height)) + ROW_GAP };
}

/**
 * Where every card goes. A place that is known is never changed, and a new card takes a free one
 * near whoever it is tied to, so nothing the person put down moves. Returns `known` itself when
 * there is nothing to add or to forget.
 */
export function placeTeammateCards(input: {
  readonly cards: ReadonlyArray<CanvasCard>;
  readonly lines: ReadonlyArray<CanvasLine>;
  readonly known: CanvasPositions;
  /** Whether a card that is not drawn now keeps its place, such as a teammate of another project. */
  readonly keeps: (cardId: string) => boolean;
}): CanvasPositions {
  const { cards, lines, known } = input;
  const byId = new Map(cards.map((card) => [card.id, card]));
  const kept = Object.entries(known).filter(([id]) => byId.has(id) || input.keeps(id));
  const missing = cards.filter(({ id }) => known[id] === undefined);
  if (missing.length === 0 && kept.length === Object.keys(known).length) return known;
  if (!kept.some(([id]) => byId.has(id))) {
    const grouped = cards.some((card) => groupOf(card) !== null);
    return {
      ...Object.fromEntries(kept),
      ...(grouped ? arrangeGroups(cards, lines) : arrange(cards, lines)),
    };
  }
  const positions: Record<string, CanvasPoint> = Object.fromEntries(kept);
  const rectOf = (id: string): CanvasRect | null => {
    const point = positions[id];
    if (point === undefined) return null;
    const card = byId.get(id);
    return { ...point, ...(card === undefined ? TEAMMATE_SIZE : canvasCardSize(card)) };
  };
  const taken = Object.keys(positions).map((id) => rectOf(id)!);
  const wantedFor = (card: CanvasCard, isLast: boolean): CanvasPoint | null => {
    const { width, height } = canvasCardSize(card);
    const group = groupOf(card);
    if (group !== null && card.kind === "teammate") {
      // With its own project, not next to whoever of another one gave it work.
      const team = cards.flatMap((other) =>
        groupOf(other) === group && positions[other.id] ? [rectOf(other.id)!] : [],
      );
      if (team.length > 0) {
        const bounds = boundsOf(team);
        return { x: bounds.x, y: bounds.y + bounds.height + SUBAGENT_GAP };
      }
      if (!isLast) return null;
    }
    const caller =
      group !== null && card.kind === "teammate"
        ? undefined
        : lines.find(({ from, to }) => to === card.id && positions[from]);
    if (caller) {
      const rect = rectOf(caller.from)!;
      return { x: rect.x + (rect.width - width) / 2, y: rect.y + rect.height + ROW_GAP };
    }
    const called =
      group !== null && card.kind === "teammate"
        ? undefined
        : lines.find(({ from, to }) => from === card.id && positions[to]);
    if (called) {
      const rect = rectOf(called.to)!;
      return { x: rect.x + (rect.width - width) / 2, y: rect.y - height - ROW_GAP };
    }
    if (!isLast) return null;
    return {
      x: Math.min(...taken.map((rect) => rect.x)),
      y:
        Math.max(...taken.map((rect) => rect.y + rect.height)) +
        ROW_GAP +
        (group === null ? 0 : GROUP_PADDING.top),
    };
  };
  // A card tied only to another new one waits for that one to be placed.
  let waiting = missing;
  while (waiting.length > 0) {
    const index = waiting.findIndex((card) => wantedFor(card, false) !== null);
    const card = waiting[Math.max(index, 0)]!;
    const rect = { ...wantedFor(card, true)!, ...canvasCardSize(card) };
    const point = nearestFree(rect, taken);
    positions[card.id] = { x: Math.round(point.x), y: Math.round(point.y) };
    taken.push({ ...rect, ...positions[card.id]! });
    waiting = waiting.filter((other) => other !== card);
  }
  return positions;
}

type Pair = readonly [x: number, y: number];
export interface CanvasCurve {
  readonly path: string;
  readonly arrow: string;
  /** A point on the curve, from 0 at its start to 1 at its arrow. */
  readonly at: (progress: number) => CanvasPoint;
}

/** A line always arrives straight down, up or sideways. Its own shape, as Safari has no `context-stroke`. */
function arrowAt([fromX, fromY]: Pair, [x, y]: Pair): string {
  const [length, half] = [9, 4.5];
  if (x === fromX) {
    const back = y - Math.sign(y - fromY) * length;
    return `M${x} ${y}L${x - half} ${back}L${x + half} ${back}Z`;
  }
  const back = x - Math.sign(x - fromX) * length;
  return `M${x} ${y}L${back} ${y - half}L${back} ${y + half}Z`;
}

/** Between two cards that both call each other, each direction gets a side of its own. */
const TWO_WAY_OFFSET = 26;

export function canvasCurve(from: CanvasRect, to: CanvasRect, twoWay: boolean): CanvasCurve {
  const center = (rect: CanvasRect): Pair => [rect.x + rect.width / 2, rect.y + rect.height / 2];
  const [fromX, fromY] = center(from);
  const [toX, toY] = center(to);
  const down = toY > fromY;
  const gap = down ? to.y - from.y - from.height : from.y - to.y - to.height;
  let start: Pair;
  let end: Pair;
  let startPull: Pair;
  let endPull: Pair;
  if (gap > 24) {
    const shift = twoWay ? (down ? TWO_WAY_OFFSET : -TWO_WAY_OFFSET) : 0;
    start = [fromX + shift, down ? from.y + from.height : from.y];
    end = [toX + shift, down ? to.y : to.y + to.height];
    const middle = (start[1] + end[1]) / 2;
    startPull = [start[0], middle];
    endPull = [end[0], middle];
  } else {
    const right = toX > fromX;
    const shift = twoWay ? (right ? TWO_WAY_OFFSET : -TWO_WAY_OFFSET) / 2 : 0;
    start = [right ? from.x + from.width : from.x, fromY + shift];
    end = [right ? to.x : to.x + to.width, toY + shift];
    const middle = (start[0] + end[0]) / 2;
    startPull = [middle, start[1]];
    endPull = [middle, end[1]];
  }
  const along = (axis: 0 | 1, t: number) =>
    (1 - t) ** 3 * start[axis] +
    3 * (1 - t) ** 2 * t * startPull[axis] +
    3 * (1 - t) * t ** 2 * endPull[axis] +
    t ** 3 * end[axis];
  return {
    arrow: arrowAt(endPull, end),
    path: `M${start.join(" ")}C${startPull.join(" ")} ${endPull.join(" ")} ${end.join(" ")}`,
    at: (t) => ({ x: along(0, t), y: along(1, t) }),
  };
}

const LABEL_STOPS = [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8];

/**
 * The middle of each label, moved along its own line until it is off the cards and the labels
 * before it. Pass the ones that matter most first.
 */
export function placeCanvasLabels(
  labels: ReadonlyArray<{
    readonly id: string;
    readonly curve: CanvasCurve;
    readonly size: CanvasSize;
  }>,
  cards: ReadonlyArray<CanvasRect>,
): ReadonlyMap<string, CanvasPoint> {
  const taken = [...cards];
  const placed = new Map<string, CanvasPoint>();
  for (const { id, curve, size } of labels) {
    const rectAt = (point: CanvasPoint): CanvasRect => ({
      x: point.x - size.width / 2,
      y: point.y - size.height / 2,
      ...size,
    });
    const point =
      LABEL_STOPS.map(curve.at).find(
        (candidate) => !taken.some((other) => overlaps(rectAt(candidate), other, 2)),
      ) ?? curve.at(0.5);
    placed.set(id, point);
    taken.push(rectAt(point));
  }
  return placed;
}

const MIN_ZOOM = 0.4;
const MAX_ZOOM = 2;
/** The whole drawing is not shown larger than this. */
const MAX_FIT_ZOOM = 1.25;
const FIT_MARGIN = 32;
/** Left free under the drawing for the zoom buttons. */
const FIT_CONTROLS = 40;

/** Zooms with one point of the screen staying where it is. */
export function zoomCanvasAt(view: CanvasView, point: CanvasPoint, factor: number): CanvasView {
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, view.zoom * factor));
  const ratio = zoom / view.zoom;
  return {
    zoom,
    x: point.x - (point.x - view.x) * ratio,
    y: point.y - (point.y - view.y) * ratio,
  };
}

/** Shows everything, or starts at the top of what does not fit. */
export function fitCanvas(rects: ReadonlyArray<CanvasRect>, size: CanvasSize): CanvasView {
  if (rects.length === 0) return { x: 0, y: 0, zoom: 1 };
  const left = Math.min(...rects.map((rect) => rect.x));
  const top = Math.min(...rects.map((rect) => rect.y));
  const width = Math.max(...rects.map((rect) => rect.x + rect.width)) - left;
  const height = Math.max(...rects.map((rect) => rect.y + rect.height)) - top;
  const room = {
    width: size.width - FIT_MARGIN * 2,
    height: size.height - FIT_MARGIN * 2 - FIT_CONTROLS,
  };
  const zoom = Math.max(MIN_ZOOM, Math.min(MAX_FIT_ZOOM, room.width / width, room.height / height));
  return {
    zoom,
    x: FIT_MARGIN + Math.max(0, (room.width - width * zoom) / 2) - left * zoom,
    y: FIT_MARGIN + Math.max(0, (room.height - height * zoom) / 2) - top * zoom,
  };
}

/** Moves the drawing only as far as it takes to see `rect`. Returns `view` when it is in sight. */
export function revealInCanvas(view: CanvasView, rect: CanvasRect, size: CanvasSize): CanvasView {
  const shift = (start: number, length: number, room: number) =>
    start < FIT_MARGIN || length > room - FIT_MARGIN * 2
      ? FIT_MARGIN - start
      : Math.min(0, room - FIT_MARGIN - (start + length));
  const x = shift(rect.x * view.zoom + view.x, rect.width * view.zoom, size.width);
  const y = shift(rect.y * view.zoom + view.y, rect.height * view.zoom, size.height);
  return x === 0 && y === 0 ? view : { ...view, x: view.x + x, y: view.y + y };
}
