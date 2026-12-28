import { createNoteGraphLayout, type LayoutRequest, type LayoutResponse } from "./noteGraphLayout";

const BATCH_MS = 12;
const FRAME_MS = 16;

let layout: ReturnType<typeof createNoteGraphLayout> | null = null;
let id = 0;
let animate = true;
let paused = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let length = 0;
let buffer: Float32Array<ArrayBuffer> | null = null;
let reported = true;
/** Slows a graph someone touched to the pace of the screen. */
let paced = false;

function post() {
  if (layout === null || buffer === null || reported) return;
  const { settled, heat } = layout;
  if (!animate && !settled) return;
  layout.write(buffer);
  const response: LayoutResponse = { id, positions: buffer, heat };
  buffer = null;
  reported = settled;
  self.postMessage(response, { transfer: [response.positions.buffer] });
}

function step() {
  timer = undefined;
  if (layout === null || paused) return;
  const until = performance.now() + (paced ? 0 : BATCH_MS);
  while (!layout.settled) {
    layout.tick();
    if (performance.now() >= until) break;
  }
  post();
  if (layout.settled) paced = false;
  else timer = setTimeout(step, paced ? FRAME_MS : 0);
}

function start() {
  if (timer === undefined) timer = setTimeout(step, 0);
}

self.addEventListener("message", ({ data }: MessageEvent<LayoutRequest>) => {
  switch (data.type) {
    case "load":
      layout = createNoteGraphLayout(data);
      id = data.id;
      animate = data.animate;
      length = data.size * 2;
      buffer = new Float32Array(length);
      reported = false;
      paced = false;
      start();
      return;
    case "hold":
      layout?.hold(data.index, data.x, data.y);
      reported = false;
      paced = true;
      start();
      return;
    case "release":
      layout?.release();
      start();
      return;
    case "pause":
      paused = data.paused;
      if (!paused) start();
      return;
    case "drawn":
      // One of a graph that was replaced since has another length.
      if (data.buffer.length !== length) return;
      buffer ??= data.buffer;
      post();
  }
});
