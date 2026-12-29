// What is known of a query a live store holds (`heldQuery.ts`), and what is
// shown of it (RFC 0003 sections 11.4 and 11.5): its last answer, with the
// overlays of the store's optimistic mutations over the rows of its service
// it returns, as `useQuery` lays them (`../queryHooks.ts`).
//
// Pure functions, React-free, and TanStack-free.

import type { MethodOutput } from "../../contract/methods";
import type { QuickdrawError } from "../../protocol/errors";
import type { OverlayView } from "../optimistic";
import { rowShapeOf, showRows } from "../overlayRows";
import { readAtOf } from "../versions";
import type { QuerySnapshot } from "./holding";

/** What is known of a held query. */
export interface QueryEntry {
  /** True once it was answered: `data` is the answer. */
  readonly answered: boolean;
  readonly data: unknown;
  /** Why its last read failed. */
  readonly error: QuickdrawError | null;
}

/** The entry of a query nothing is known of. */
export const UNREAD: QueryEntry = Object.freeze({ answered: false, data: undefined, error: null });

/** What is shown of `entry`, whose method's output is `output`, under `overlays`. */
export function shownQuery(
  { answered, data, error }: QueryEntry,
  output: MethodOutput | undefined,
  overlays: OverlayView,
): QuerySnapshot<unknown> {
  const shape = answered ? rowShapeOf(output) : undefined;
  return {
    data: shape === undefined ? data : showRows(overlays, shape, data, readAtOf(data)),
    error,
    isLoading: !answered && error === null,
  };
}
