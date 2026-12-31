import type { QueryHolding } from "@fitzzero/quickdraw-core/client/core";

/** A held count for a test that needs no server. */
export const held: QueryHolding<number> = {
  current: () => ({ data: 3, error: null, isLoading: false }),
  refresh: () => Promise.resolve(),
  release: () => undefined,
  setData: () => undefined,
};
