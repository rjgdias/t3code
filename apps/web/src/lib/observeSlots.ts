import { observeResize } from "./observeResize";

/**
 * How many controls of one width fit in `row`. `probe` is an invisible element as wide as a
 * control, so the count also follows the interface font size, which the row's own width does not.
 */
export function observeSlots(
  row: Element,
  probe: Element,
  onChange: (slots: number) => void,
): () => void {
  return observeResize([row, probe], () => {
    const slot = probe.getBoundingClientRect().width;
    // Fractions of a pixel must not cost a control that fits.
    if (slot > 0) onChange(Math.floor(row.getBoundingClientRect().width / slot + 0.01));
  });
}
