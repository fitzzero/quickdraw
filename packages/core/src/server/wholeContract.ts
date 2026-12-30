// A server takes a whole contract only. In a page `defineContract` checks nothing and its kits bring no schema
// (`../contract/page/definers.ts`), and a server gets that one when it's bundled like a page.

import type { AnyContract } from "../contract/defineContract";

type UnknownRecord = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether `defineContract` made `value`, and not a page's: only the whole one freezes what it makes. */
export function isWholeContract(value: unknown): value is AnyContract {
  return (
    isRecord(value) &&
    typeof value.name === "string" &&
    value.name.length > 0 &&
    isRecord(value.methods) &&
    Object.isFrozen(value)
  );
}

export const NEEDS_WHOLE_CONTRACT =
  "the first argument must be a contract from defineContract, and a whole one. If it comes from there, this process got the package's file for a browser (the `browser` condition), whose contracts check nothing: bundle a server for Node, or leave @fitzzero/quickdraw-core out of its bundle";
