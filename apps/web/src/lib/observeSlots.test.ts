import { afterEach, expect, it, vi } from "vite-plus/test";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("counts again when the font size changes the controls but not the row", async () => {
  let deliver: ResizeObserverCallback = () => {};
  const defaultView = {
    ResizeObserver: class {
      constructor(callback: ResizeObserverCallback) {
        deliver = callback;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  };
  vi.stubGlobal("ResizeObserver", defaultView.ResizeObserver);
  const { observeSlots } = await import("./observeSlots");
  const element = (width: number) => {
    const box = { width };
    return {
      box,
      node: {
        getBoundingClientRect: () => box,
        ownerDocument: { defaultView },
      } as unknown as Element,
    };
  };
  const row = element(200);
  const probe = element(32);
  const counts: number[] = [];
  const stop = observeSlots(row.node, probe.node, (slots) => counts.push(slots));
  const resize = (target: Element) =>
    deliver([{ target } as unknown as ResizeObserverEntry], {} as ResizeObserver);
  resize(row.node);
  probe.box.width = 40;
  resize(probe.node);
  stop();
  expect(counts).toEqual([6, 5]);
});
