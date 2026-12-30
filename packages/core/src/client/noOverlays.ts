// What shows while no optimistic mutation changes anything, apart from the overlays themselves: whoever only shows data
// needs no more of them.

import type { OverlayView } from "./optimistic";

/**
 * The overlays of nothing: what a server renders (no mutation runs there),
 * and so what the browser hydrates (`context.ts`), and what a live store
 * shows until it has a mutation (`live/overlaySlot.ts`).
 */
export const NO_OVERLAYS: OverlayView = Object.freeze({
  apply: <T>(row: T) => row,
  added: () => Object.freeze([]),
  refused: () => Object.freeze([]),
});
