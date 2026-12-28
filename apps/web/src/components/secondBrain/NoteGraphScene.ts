import {
  fitGraphView,
  samePoint,
  zoomGraphView,
  type GraphView,
  type NoteGraph,
} from "@t3tools/client-runtime/second-brain-graph";

import { subscribeRenderedAppearance } from "../../hooks/useTheme";
import { observeResize } from "../../lib/observeResize";
import { subscribeToThemeSyntax } from "../../themePalette";
import type { LayoutRequest, LayoutResponse } from "./noteGraphLayout";
import { NOTE_GROUP_STYLES, NOTE_SHAPE_CORNERS } from "./noteGraphPalette";
import { makeNoteGraphWebGl, type Rgb } from "./noteGraphWebGl";
import { HELD_HEAT, resumeNoteGraphLayout, type NoteGraphPlaces } from "./noteGraphPlaces";

export interface NoteGraphContent {
  readonly graph: NoteGraph;
  /** 1 for each point to draw. */
  readonly shown: Uint8Array;
  readonly groupOf: Uint8Array;
  /** The point the graph is about, for the graph of one note. */
  readonly center: number | null;
  /** How far each point is from `center`. */
  readonly levels: ReadonlyArray<number> | null;
}

export interface NoteGraphEvents {
  readonly onOpen: (index: number) => void;
  /** Only for the keyboard: whoever moves the pointer sees the name next to it. */
  readonly onReach: (point: { readonly graph: NoteGraph; readonly index: number } | null) => void;
  readonly onReady: () => void;
}

interface Snapshot extends NoteGraphPlaces {
  readonly view: GraphView | null;
}

const snapshots = new Map<string, Snapshot>();

const DRAG_THRESHOLD = 5;
const FIT_MARGIN = 32;
const FIT_MS = 180;
// One path with everything is slow to draw, and so are thousands of short ones.
const LINES_PER_STROKE = 100;
const POINTS_PER_FILL = 50;
const LABEL_FONT_SIZE = 12;
const LABEL_HEIGHT = 16;
const LABEL_LENGTH = 32;

/** How much of what the highlight leaves out fades away. */
const FADE = 0.78;

interface Colors {
  readonly background: string;
  readonly text: string;
  readonly muted: string;
  readonly focus: string;
  readonly groups: ReadonlyArray<string>;
  readonly font: string;
  readonly rgb: {
    readonly background: Rgb;
    readonly muted: Rgb;
    readonly groups: ReadonlyArray<Rgb>;
  };
}

function rgbOf(color: string): Rgb {
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext("2d")!;
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
  return [r! / 255, g! / 255, b! / 255];
}

const prefersReducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Draws a graph of notes and handles its pointer and keys. React only hands it the content. */
export class NoteGraphScene {
  readonly #canvas: HTMLCanvasElement;
  /** Under `#canvas`, with every line and point. */
  readonly #base: HTMLCanvasElement;
  #webGl: ReturnType<typeof makeNoteGraphWebGl>;
  /** What `#webGl` holds is out of date. */
  #changed = { content: true, positions: true };
  readonly #context: CanvasRenderingContext2D;
  readonly #events: NoteGraphEvents;
  readonly #cacheKey: string | null;
  readonly #worker: Worker;
  readonly #abort = new AbortController();
  readonly #cleanups: Array<() => void> = [];
  #content: NoteGraphContent | null = null;
  #positions = new Float32Array(0);
  #returnable: Float32Array<ArrayBuffer> | null = null;
  #ready = false;
  #loadId = 0;
  /** What the layout has left to do with `#positions`. */
  #heat = 0;
  #radii = new Float32Array(0);
  /** Most cited first: the order of the labels and of the keyboard. */
  #ranked: ReadonlyArray<number> = [];
  #labels: Array<{ text: string; width: number } | undefined> = [];
  #colors: Colors | null = null;
  #width = 0;
  #height = 0;
  #view: GraphView = { x: 0, y: 0, scale: 1 };
  /** The view follows the layout until the user moves it. */
  #follows = true;
  #tween: { from: GraphView; to: GraphView; start: number } | null = null;
  #frame = 0;
  #inView = true;
  #highlight: number | null = null;
  #byKeyboard = false;
  readonly #pointers = new Map<number, { x: number; y: number }>();
  #press: {
    readonly index: number | null;
    readonly x: number;
    readonly y: number;
    moved: boolean;
    held: { readonly x: number; readonly y: number } | null;
  } | null = null;

  constructor(
    canvas: HTMLCanvasElement,
    base: HTMLCanvasElement,
    events: NoteGraphEvents,
    cacheKey: string | null,
  ) {
    this.#canvas = canvas;
    this.#base = base;
    this.#webGl = makeNoteGraphWebGl(base);
    this.#context = canvas.getContext("2d")!;
    this.#events = events;
    this.#cacheKey = cacheKey;
    this.#worker = new Worker(new URL("./noteGraph.worker.ts", import.meta.url), {
      type: "module",
    });
    this.#worker.addEventListener("message", ({ data }: MessageEvent<LayoutResponse>) =>
      this.#receive(data),
    );
    const { signal } = this.#abort;
    canvas.addEventListener("pointerdown", this.#onPointerDown, { signal });
    canvas.addEventListener("pointermove", this.#onPointerMove, { signal });
    canvas.addEventListener("pointerup", (event) => this.#onPointerEnd(event, true), { signal });
    canvas.addEventListener("pointercancel", (event) => this.#onPointerEnd(event, false), {
      signal,
    });
    canvas.addEventListener(
      "pointerleave",
      () => {
        if (!this.#byKeyboard) this.#setHighlight(null, false);
      },
      { signal },
    );
    canvas.addEventListener("wheel", this.#onWheel, { signal, passive: false });
    canvas.addEventListener("keydown", this.#onKeyDown, { signal });
    canvas.addEventListener("focus", this.#draw, { signal });
    canvas.addEventListener("blur", () => this.#setHighlight(null, false), { signal });
    base.addEventListener(
      "webglcontextlost",
      (event) => {
        event.preventDefault();
        this.#webGl = null;
        this.#draw();
      },
      { signal },
    );
    base.addEventListener(
      "webglcontextrestored",
      () => {
        this.#webGl = makeNoteGraphWebGl(base);
        this.#changed = { content: true, positions: true };
        this.#draw();
      },
      { signal },
    );
    document.addEventListener("visibilitychange", this.#updatePause, { signal });
    const visibility = new IntersectionObserver((entries) => {
      this.#inView = entries.at(-1)?.isIntersecting ?? true;
      this.#updatePause();
    });
    visibility.observe(canvas);
    const recolor = () => {
      this.#colors = null;
      this.#draw();
    };
    this.#cleanups.push(
      () => visibility.disconnect(),
      observeResize(canvas, ([entry]) => {
        if (entry) this.#resize(entry.contentRect.width, entry.contentRect.height);
      }),
      subscribeRenderedAppearance(recolor),
      subscribeToThemeSyntax(recolor),
    );
  }

  dispose() {
    this.#save();
    this.#abort.abort();
    for (const cleanup of this.#cleanups) cleanup();
    cancelAnimationFrame(this.#frame);
    this.#webGl?.dispose();
    this.#worker.terminate();
  }

  setContent(content: NoteGraphContent) {
    const previous = this.#content;
    this.#changed = { content: true, positions: true };
    if (previous?.graph !== content.graph) {
      this.#save();
      this.#content = content;
      this.#load(content);
      this.#keepReached(previous, content);
    } else {
      this.#content = content;
      if (this.#highlight !== null && content.shown[this.#highlight] !== 1) {
        this.#setHighlight(null, this.#byKeyboard);
      }
    }
    this.#draw();
  }

  /** Whoever reached a note with the keyboard stays on it, and hears when it is gone. */
  #keepReached(previous: NoteGraphContent | null, { graph, shown }: NoteGraphContent) {
    const reached = this.#byKeyboard ? this.#highlight : null;
    const next =
      previous === null || reached === null
        ? null
        : samePoint(previous.graph, reached, graph, shown);
    this.#highlight = next;
    this.#byKeyboard = next !== null;
    if (reached !== null) this.#events.onReach(next === null ? null : { graph, index: next });
  }

  zoomBy(factor: number) {
    this.#follows = false;
    const view = this.#tween?.to ?? this.#view;
    this.#moveTo(zoomGraphView(view, factor, this.#width / 2, this.#height / 2));
  }

  fit() {
    this.#follows = true;
    this.#moveTo(this.#fitted());
  }

  #save() {
    const { graph } = this.#content ?? {};
    if (graph === undefined || !this.#ready) return;
    this.#snapshot = {
      names: graph.names,
      lines: graph.lines,
      positions: this.#positions.slice(),
      heat: this.#heat,
      view: this.#follows ? null : this.#view,
    };
    if (this.#cacheKey !== null) snapshots.set(this.#cacheKey, this.#snapshot);
  }
  #snapshot: Snapshot | null = null;

  #load({ graph, levels }: NoteGraphContent) {
    const { size, lines } = graph;
    const cites = graph.incoming.map((sources) => sources.length);
    this.#radii = Float32Array.from(cites, (count, index) => {
      const radius = Math.min(10, 3 + Math.sqrt(count) * 1.4);
      return levels?.[index] === 2 ? Math.max(3, radius * 0.7) : radius;
    });
    this.#ranked = cites
      .map((_, index) => index)
      .sort((left, right) => cites[right]! - cites[left]! || left - right);
    this.#labels = [];
    this.#press = null;
    const known =
      this.#snapshot ?? (this.#cacheKey === null ? null : (snapshots.get(this.#cacheKey) ?? null));
    const { positions, placed, heat } = resumeNoteGraphLayout(graph, known);
    if (known !== null && known.view !== null) {
      this.#view = known.view;
      this.#follows = false;
    }
    this.#heat = heat;
    this.#returnable = null;
    this.#ready = size > 0 && placed === size;
    if (this.#ready) {
      this.#positions = positions;
      if (this.#follows) this.#view = this.#fitted();
      this.#events.onReady();
    }
    this.#send({
      type: "load",
      id: (this.#loadId += 1),
      animate: !prefersReducedMotion(),
      size,
      lines,
      radii: this.#radii,
      positions,
      heat,
    });
    this.#updatePause();
  }

  #send(request: LayoutRequest, transfer: Transferable[] = []) {
    this.#worker.postMessage(request, transfer);
  }

  readonly #updatePause = () => {
    this.#send({ type: "pause", paused: document.hidden || !this.#inView });
    this.#draw();
  };

  #receive({ id, positions, heat }: LayoutResponse) {
    if (id !== this.#loadId) return;
    this.#heat = heat;
    if (this.#ready && this.#positions.buffer instanceof ArrayBuffer) {
      this.#returnable = this.#positions as Float32Array<ArrayBuffer>;
    } else {
      this.#returnable = new Float32Array(positions.length);
    }
    this.#positions = positions;
    this.#changed.positions = true;
    this.#keepHeld();
    if (!this.#ready) {
      this.#ready = true;
      this.#events.onReady();
    }
    if (this.#follows && this.#tween === null) this.#view = this.#fitted();
    if (heat === 0) this.#save();
    this.#draw();
  }

  /** The layout answers a drag a few frames late; the point stays under the pointer. */
  #keepHeld() {
    const { index, held } = this.#press ?? {};
    if (index == null || held == null) return;
    this.#positions[index * 2] = held.x;
    this.#positions[index * 2 + 1] = held.y;
    this.#changed.positions = true;
  }

  #resize(width: number, height: number) {
    if (width === 0 || height === 0) return;
    const ratio = Math.min(2, window.devicePixelRatio);
    this.#canvas.width = Math.round(width * ratio);
    this.#canvas.height = Math.round(height * ratio);
    this.#base.width = this.#canvas.width;
    this.#base.height = this.#canvas.height;
    if (this.#follows || this.#width === 0) {
      this.#width = width;
      this.#height = height;
      if (this.#follows) this.#view = this.#fitted();
    } else {
      const view = this.#view;
      this.#view = {
        ...view,
        x: view.x + (width - this.#width) / 2,
        y: view.y + (height - this.#height) / 2,
      };
      this.#width = width;
      this.#height = height;
    }
    // Setting the size cleared the canvas, so waiting for a frame would flash.
    this.#paint(performance.now());
  }

  #fitted(): GraphView {
    const { shown } = this.#content ?? {};
    if (shown === undefined || this.#positions.length < shown.length * 2) return this.#view;
    return fitGraphView(this.#positions, shown, this.#width, this.#height, FIT_MARGIN);
  }

  #moveTo(view: GraphView) {
    this.#tween = prefersReducedMotion()
      ? null
      : { from: this.#view, to: view, start: performance.now() };
    if (this.#tween === null) this.#view = view;
    this.#draw();
  }

  #setView(view: GraphView) {
    this.#tween = null;
    this.#follows = false;
    this.#view = view;
    this.#draw();
  }

  #setHighlight(index: number | null, byKeyboard: boolean) {
    if (this.#highlight === index && this.#byKeyboard === byKeyboard) return;
    const announce = byKeyboard || this.#byKeyboard;
    this.#highlight = index;
    this.#byKeyboard = byKeyboard && index !== null;
    if (announce) {
      const graph = this.#content?.graph;
      this.#events.onReach(
        byKeyboard && index !== null && graph !== undefined ? { graph, index } : null,
      );
    }
    this.#draw();
  }

  #growth() {
    return Math.max(1, Math.min(1.8, Math.sqrt(this.#view.scale)));
  }

  #screenRadius(index: number) {
    return this.#radii[index]! * this.#growth();
  }

  #hit(x: number, y: number): number | null {
    const { shown } = this.#content ?? {};
    if (shown === undefined || !this.#ready) return null;
    const { x: left, y: top, scale } = this.#view;
    let hit: number | null = null;
    let nearest = Infinity;
    for (let index = 0; index < shown.length; index += 1) {
      if (shown[index] !== 1) continue;
      const dx = this.#positions[index * 2]! * scale + left - x;
      const dy = this.#positions[index * 2 + 1]! * scale + top - y;
      const distance = Math.hypot(dx, dy) - this.#screenRadius(index);
      if (distance > 6 || distance >= nearest) continue;
      nearest = distance;
      hit = index;
    }
    return hit;
  }

  readonly #onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    const point = { x: event.offsetX, y: event.offsetY };
    this.#canvas.setPointerCapture(event.pointerId);
    this.#pointers.set(event.pointerId, point);
    if (this.#pointers.size > 1) {
      this.#letGo();
      this.#press = null;
      return;
    }
    this.#press = { index: this.#hit(point.x, point.y), ...point, moved: false, held: null };
  };

  readonly #onPointerMove = (event: PointerEvent) => {
    const point = { x: event.offsetX, y: event.offsetY };
    const before = this.#pointers.get(event.pointerId);
    if (before === undefined) {
      const index = this.#hit(point.x, point.y);
      this.#canvas.style.cursor = index === null ? "grab" : "pointer";
      if (index !== null || !this.#byKeyboard) this.#setHighlight(index, false);
      return;
    }
    if (this.#pointers.size > 1) {
      const other = [...this.#pointers].find(([id]) => id !== event.pointerId)![1];
      this.#pointers.set(event.pointerId, point);
      const factor =
        Math.hypot(point.x - other.x, point.y - other.y) /
        Math.max(1, Math.hypot(before.x - other.x, before.y - other.y));
      this.#setView(
        zoomGraphView(this.#view, factor, (point.x + other.x) / 2, (point.y + other.y) / 2),
      );
      return;
    }
    const press = this.#press;
    if (press === null) return;
    if (!press.moved && Math.hypot(point.x - press.x, point.y - press.y) < DRAG_THRESHOLD) return;
    const first = !press.moved;
    press.moved = true;
    this.#canvas.style.cursor = "grabbing";
    if (press.index === null) {
      const from = first ? press : before;
      this.#setView({
        ...this.#view,
        x: this.#view.x + point.x - from.x,
        y: this.#view.y + point.y - from.y,
      });
    } else {
      this.#follows = false;
      press.held = {
        x: (point.x - this.#view.x) / this.#view.scale,
        y: (point.y - this.#view.y) / this.#view.scale,
      };
      this.#keepHeld();
      if (!prefersReducedMotion()) {
        this.#heat = Math.max(this.#heat, HELD_HEAT);
        this.#send({ type: "hold", index: press.index, ...press.held });
      }
      this.#setHighlight(press.index, false);
      this.#draw();
    }
    this.#pointers.set(event.pointerId, point);
  };

  #onPointerEnd(event: PointerEvent, released: boolean) {
    if (!this.#pointers.delete(event.pointerId)) return;
    const press = this.#press;
    this.#press = null;
    this.#letGo();
    this.#canvas.style.cursor = "";
    if (!released || press === null || press.moved) return;
    if (press.index === null) this.#setHighlight(null, false);
    else this.#events.onOpen(press.index);
  }

  #letGo() {
    this.#send({ type: "release" });
  }

  readonly #onWheel = (event: WheelEvent) => {
    // The graph of one note sits in a page that scrolls, which a wheel must still do.
    const pageScrolls = this.#content?.center !== null && document.activeElement !== this.#canvas;
    if (pageScrolls && !event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    const pixels = event.deltaY * (event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 30 : 1);
    const factor = Math.exp(
      -Math.max(-300, Math.min(300, pixels)) * (event.ctrlKey ? 0.01 : 0.0015),
    );
    this.#setView(zoomGraphView(this.#view, factor, event.offsetX, event.offsetY));
  };

  readonly #onKeyDown = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (!this.#handleKey(event.key, event.shiftKey ? 160 : 48)) return;
    event.preventDefault();
    event.stopPropagation();
  };

  #handleKey(key: string, distance: number): boolean {
    const pan = (x: number, y: number) =>
      this.#setView({ ...this.#view, x: this.#view.x + x, y: this.#view.y + y });
    switch (key) {
      case "ArrowLeft":
        pan(distance, 0);
        return true;
      case "ArrowRight":
        pan(-distance, 0);
        return true;
      case "ArrowUp":
        pan(0, distance);
        return true;
      case "ArrowDown":
        pan(0, -distance);
        return true;
      case "+":
      case "=":
        this.zoomBy(1.3);
        return true;
      case "-":
        this.zoomBy(1 / 1.3);
        return true;
      case "0":
        this.fit();
        return true;
      case "PageDown":
        this.#reach(1);
        return true;
      case "PageUp":
        this.#reach(-1);
        return true;
      case "Enter":
        if (this.#highlight === null) return false;
        this.#events.onOpen(this.#highlight);
        return true;
      case "Escape":
        if (this.#highlight === null) return false;
        this.#setHighlight(null, true);
        return true;
      default:
        return false;
    }
  }

  #reach(step: 1 | -1) {
    const { shown } = this.#content ?? {};
    if (shown === undefined || !this.#ready) return;
    const order = this.#ranked.filter((index) => shown[index] === 1);
    if (order.length === 0) return;
    const at = this.#highlight === null ? -1 : order.indexOf(this.#highlight);
    const next =
      order[
        at === -1 && step === -1 ? order.length - 1 : (at + step + order.length) % order.length
      ]!;
    const { x, y, scale } = this.#view;
    const left = this.#positions[next * 2]! * scale + x;
    const top = this.#positions[next * 2 + 1]! * scale + y;
    const inside =
      left > FIT_MARGIN &&
      left < this.#width - FIT_MARGIN &&
      top > FIT_MARGIN &&
      top < this.#height - FIT_MARGIN;
    if (!inside) {
      this.#setView({ scale, x: x + this.#width / 2 - left, y: y + this.#height / 2 - top });
    }
    this.#setHighlight(next, true);
  }

  readonly #draw = () => {
    if (this.#frame !== 0 || document.hidden || !this.#inView) return;
    this.#frame = requestAnimationFrame((now) => {
      this.#frame = 0;
      this.#paint(now);
      if (this.#returnable !== null) {
        this.#send({ type: "drawn", buffer: this.#returnable }, [this.#returnable.buffer]);
        this.#returnable = null;
      }
      if (this.#tween !== null) this.#draw();
    });
  };

  #readColors(): Colors {
    const style = getComputedStyle(this.#canvas);
    const background = getComputedStyle(this.#base).backgroundColor;
    const rgb = rgbOf(background);
    const theme = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2] < 0.5 ? "dark" : "light";
    const groups = NOTE_GROUP_STYLES.map((group) => group[theme]);
    return {
      background,
      text: style.color,
      muted: style.fill,
      focus: style.stroke,
      groups,
      rgb: { background: rgb, muted: rgbOf(style.fill), groups: groups.map(rgbOf) },
      font: `${LABEL_FONT_SIZE}px ${style.fontFamily}`,
    };
  }

  #paint(now: number) {
    const content = this.#content;
    if (content === null || this.#width === 0) return;
    if (this.#tween !== null) {
      const { from, to, start } = this.#tween;
      const progress = Math.max(0, Math.min(1, (now - start) / FIT_MS));
      const eased = 1 - (1 - progress) ** 3;
      const scale = from.scale * (to.scale / from.scale) ** eased;
      this.#view = {
        x: from.x + (to.x - from.x) * eased,
        y: from.y + (to.y - from.y) * eased,
        scale,
      };
      if (progress === 1) this.#tween = null;
    }
    const context = this.#context;
    const colors = (this.#colors ??= this.#readColors());
    const ratio = this.#canvas.width / this.#width;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.globalAlpha = 1;
    context.clearRect(0, 0, this.#width, this.#height);
    this.#webGl?.clear(colors.rgb.background);
    if (!this.#ready) return;

    const { graph } = content;
    if (this.#webGl === null) {
      this.#paintLines(content, colors, null);
      this.#paintPoints(content, colors, null);
    } else {
      if (this.#changed.content) this.#webGl.setContent(content, this.#radii);
      if (this.#changed.positions) this.#webGl.setPositions(this.#positions);
      this.#changed = { content: false, positions: false };
      const { scale } = this.#view;
      const size = { width: this.#width, height: this.#height, ratio };
      // Many faint lines still add up to a readable shape; a few need more of their own.
      const faintest = 25 / Math.sqrt(Math.max(1, graph.lines.length / 2));
      const opacity = Math.min(0.8, Math.min(scale < 0.5 ? 0.16 : 0.45, faintest) * ratio);
      this.#webGl.paint(this.#view, size, this.#growth(), colors.rgb, opacity);
    }
    const near = new Set<number>();
    if (this.#highlight !== null) {
      near.add(this.#highlight);
      for (const index of graph.outgoing[this.#highlight]!) near.add(index);
      for (const index of graph.incoming[this.#highlight]!) near.add(index);
      context.globalAlpha = FADE;
      context.fillStyle = colors.background;
      context.fillRect(0, 0, this.#width, this.#height);
      this.#paintLines(content, colors, this.#highlight);
      this.#paintPoints(content, colors, near);
    }
    this.#paintRings(content, colors);
    this.#paintLabels(content, colors, near);
  }

  /** Every line, or only those of the point `of`. */
  #paintLines({ graph, shown }: NoteGraphContent, colors: Colors, of: number | null) {
    const context = this.#context;
    const { x, y, scale } = this.#view;
    const width = this.#width;
    const height = this.#height;
    const { lines, noteCount } = graph;
    const positions = this.#positions;
    const stroke = (wanted: "found" | "missing" | "near") => {
      let count = 0;
      context.beginPath();
      for (let at = 0; at < lines.length; at += 2) {
        const source = lines[at]!;
        const target = lines[at + 1]!;
        if (shown[source] !== 1 || shown[target] !== 1) continue;
        if (
          wanted === "near"
            ? source !== of && target !== of
            : target >= noteCount !== (wanted === "missing")
        ) {
          continue;
        }
        const x1 = positions[source * 2]! * scale + x;
        const y1 = positions[source * 2 + 1]! * scale + y;
        const x2 = positions[target * 2]! * scale + x;
        const y2 = positions[target * 2 + 1]! * scale + y;
        if (
          (x1 < 0 && x2 < 0) ||
          (y1 < 0 && y2 < 0) ||
          (x1 > width && x2 > width) ||
          (y1 > height && y2 > height)
        ) {
          continue;
        }
        context.moveTo(x1, y1);
        context.lineTo(x2, y2);
        count += 1;
        if (count % LINES_PER_STROKE === 0) {
          context.stroke();
          context.beginPath();
        }
      }
      context.stroke();
    };
    if (of !== null) {
      context.globalAlpha = 0.9;
      context.lineWidth = 1.5;
      context.strokeStyle = colors.text;
      stroke("near");
      return;
    }
    // One pixel of the screen, not of the page: thicker lines take several times as long.
    const pixel = 1 / context.getTransform().a;
    context.lineWidth = pixel;
    context.strokeStyle = colors.muted;
    context.globalAlpha = Math.min(0.8, (scale < 0.5 ? 0.22 : 0.45) / pixel);
    stroke("found");
    context.setLineDash([4, 4]);
    stroke("missing");
    context.setLineDash([]);
  }

  #trace(index: number, group: number, extra = 0) {
    const context = this.#context;
    const { x: left, y: top, scale } = this.#view;
    const width = this.#width;
    const height = this.#height;
    const x = this.#positions[index * 2]! * scale + left;
    const y = this.#positions[index * 2 + 1]! * scale + top;
    const radius = this.#screenRadius(index) + extra;
    const shape = NOTE_GROUP_STYLES[group]?.shape ?? "circle";
    if (x < -radius * 2 || y < -radius * 2 || x > width + radius * 2 || y > height + radius * 2) {
      return;
    }
    if (shape === "circle") {
      context.moveTo(x + radius, y);
      context.arc(x, y, radius, 0, Math.PI * 2);
      return;
    }
    for (const [at, [dx, dy]] of NOTE_SHAPE_CORNERS[shape].entries()) {
      if (at === 0) context.moveTo(x + dx * radius, y + dy * radius);
      else context.lineTo(x + dx * radius, y + dy * radius);
    }
    context.closePath();
  }

  /** Every point, or only `some`. */
  #paintPoints(
    { graph, shown, groupOf }: NoteGraphContent,
    colors: Colors,
    some: ReadonlySet<number> | null,
  ) {
    const context = this.#context;
    const byGroup: number[][] = Array.from({ length: colors.groups.length + 1 }, () => []);
    const missing: number[] = [];
    for (const index of some ?? shown.keys()) {
      if (shown[index] !== 1) continue;
      if (index >= graph.noteCount) missing.push(index);
      else byGroup[Math.min(groupOf[index]!, colors.groups.length)]!.push(index);
    }
    context.globalAlpha = 1;
    for (const [group, indexes] of byGroup.entries()) {
      context.beginPath();
      context.fillStyle = colors.groups[group] ?? colors.muted;
      for (const [at, index] of indexes.entries()) {
        this.#trace(index, group);
        if ((at + 1) % POINTS_PER_FILL !== 0) continue;
        context.fill();
        context.beginPath();
      }
      context.fill();
    }
    context.beginPath();
    for (const index of missing) this.#trace(index, colors.groups.length);
    context.fillStyle = colors.background;
    context.fill();
    context.lineWidth = 1.5;
    context.strokeStyle = colors.muted;
    context.stroke();
  }

  #paintRings({ center }: NoteGraphContent, colors: Colors) {
    const context = this.#context;
    const ring = (index: number, extra: number, color: string) => {
      context.beginPath();
      this.#trace(index, colors.groups.length, extra);
      context.lineWidth = 2;
      context.strokeStyle = color;
      context.stroke();
    };
    if (center !== null) {
      ring(center, 3, colors.text);
      ring(center, 7, colors.text);
    }
    if (this.#highlight !== null) {
      ring(this.#highlight, 4, this.#byKeyboard ? colors.focus : colors.text);
    }
  }

  #paintLabels(
    { graph, shown, center }: NoteGraphContent,
    colors: Colors,
    near: ReadonlySet<number>,
  ) {
    const context = this.#context;
    const { x: left, y: top, scale } = this.#view;
    context.font = colors.font;
    context.textAlign = "center";
    context.textBaseline = "top";
    context.lineJoin = "round";
    context.lineWidth = 4;
    context.strokeStyle = colors.background;
    context.fillStyle = colors.text;
    const taken: Array<readonly [number, number, number, number]> = [];
    const label = (index: number, always = false): boolean => {
      const x = this.#positions[index * 2]! * scale + left;
      const y = this.#positions[index * 2 + 1]! * scale + top + this.#screenRadius(index) + 5;
      if (x < 0 || y < 0 || x > this.#width || y > this.#height) return false;
      let entry = this.#labels[index];
      if (entry === undefined) {
        const title = graph.titles[index]!;
        const text = title.length > LABEL_LENGTH ? `${title.slice(0, LABEL_LENGTH - 1)}…` : title;
        entry = { text, width: context.measureText(text).width };
        this.#labels[index] = entry;
      }
      const half = entry.width / 2 + 4;
      const box = [x - half, y - 2, x + half, y + LABEL_HEIGHT] as const;
      if (
        !always &&
        taken.some(
          (other) =>
            box[0] < other[2] && box[2] > other[0] && box[1] < other[3] && box[3] > other[1],
        )
      ) {
        return false;
      }
      taken.push(box);
      context.strokeText(entry.text, x, y);
      context.fillText(entry.text, x, y);
      return true;
    };
    if (this.#highlight !== null) label(this.#highlight, true);
    if (center !== null && center !== this.#highlight) label(center, true);
    if (near.size > 0) {
      let room = 30;
      for (const index of near) {
        if (room === 0) break;
        if (shown[index] === 1 && index !== this.#highlight && label(index)) room -= 1;
      }
      return;
    }
    let room = scale < 0.6 ? 12 : scale < 1.2 ? 30 : 100;
    for (const index of this.#ranked) {
      if (room === 0) break;
      if (shown[index] === 1 && index !== center && label(index)) room -= 1;
    }
  }
}
