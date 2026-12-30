// What a live store's first mutation brings it (`mutationOf.ts`): the overlays of optimistic updates, and how a
// refused item is shown. Only `mutationOf.ts` imports this file, so a page without a mutation loads none of it.

import type { BroughtOverlays } from "./live/overlaySlot";
import { createOverlays } from "./optimistic";
import { refusedItems } from "./refused";

/** The overlays for a live store's slot (`live/overlaySlot.ts`). */
export function bringOverlays(...from: Parameters<typeof createOverlays>): BroughtOverlays {
  const store = createOverlays(...from);
  return { store, items: (refused) => refusedItems(store, refused) };
}
