// `editsOf(store, { contract, method })` (RFC 0003 section 11.4): one line ties an input to the server. It keeps what somebody
// changes in a contract's rows until the server has it, and says for each field what to show: the value, whether one can change
// it, and what's wrong with it, in the server's words. The row comes from where the page has it already (`holdEntity`,
// `holdCollection`), so there's no second copy of it, and a list of a thousand rows needs one of these.
//
// It sends with `mutationOf`, which shows each change at once in what the store holds. The rules are in `editsRules.ts`, what a
// page gets of them in `edits.ts`, and what they know of the connection in `editsWorld.ts`.
//
// React-free, and TanStack-free.

import type { AnyContract } from "../contract/defineContract";
import type { InputOf } from "../contract/infer";
import { createEdits } from "./edits";
import type { EditedRow, EditsRules } from "./editsState";
import type { ChangesOf, EditsTarget, LiveEdits } from "./editsTypes";
import { worldOf } from "./editsWorld";
import type { LiveStore } from "./live/liveStore";
import { mutationOf, type MutationTarget } from "./mutationOf";
import type { MutationName } from "./mutationTypes";
import type { OptimisticCache } from "./optimistic";

export type {
  ChangesOf,
  ChoiceInput,
  Edits,
  EditsIn,
  EditsTarget,
  LiveEdits,
  OptionOf,
  RowEdits,
  Stands,
  TextInput,
  ToggleInput,
} from "./editsTypes";

/** Shows what `input` changes over its row, whatever the method answers. */
const patchWith =
  (key: string | undefined) =>
  (input: unknown, cache: Pick<OptimisticCache, "patchEntity">): void => {
    const { id, ...fields } = input as EditedRow;
    cache.patchEntity(id, key === undefined ? fields : (fields[key] as typeof fields));
  };

/**
 * Keeps what somebody changes in the rows of `target.contract` until mutation `target.method` has saved it. `current().of(row)`
 * gives the inputs of a row, each with the shape that a drawn input takes, and `subscribe` tells of each change at once: keep
 * what it gives in the page's state. Throws a `TypeError` for a method that the contract does not declare, and for a query.
 *
 * @example
 * const mine = editsOf(live, { contract: user, method: "update" });
 * const stop = mine.subscribe((edits) => draw(me, edits));
 * // in `draw`:
 * const name = edits.of(me).text("name"); // { value, onType, onEnter, onEscape, onLeave, wrong }
 */
export function editsOf<
  C extends AnyContract,
  M extends MutationName<C>,
  const K extends keyof InputOf<C, M> & string = never,
>(store: LiveStore, target: EditsTarget<C, M, K>): LiveEdits<ChangesOf<C, M, K>> {
  const { contract, method, saves = "each", ...rest } = target;
  // The rules know no contract, so its types stay out here
  const rules = { ...rest, saves } as unknown as EditsRules;
  const isNew = saves === "new";
  const mutation = mutationOf(store, {
    contract,
    method,
    optimistic: isNew ? false : patchWith(rules.key),
    isRefused: (answer: unknown) => rules.refused?.(answer) !== undefined,
  } as MutationTarget<C, M>);
  const send = mutation.mutateAsync as (input: unknown) => Promise<unknown>;
  // A row that isn't there yet has nowhere to show
  const world = worldOf(store, isNew ? undefined : contract.name, send);
  const { current, subscribe } = createEdits(world, rules);
  return Object.freeze({ current, subscribe }) as unknown as LiveEdits<ChangesOf<C, M, K>>;
}
