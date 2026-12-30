// What the client has to know of a method that a kit made. It stands on the method itself, so the client reads it without
// the kit and its schemas, and a copy of the method keeps it. The server's half of a kit has a list of its own, with more
// in it (`adminSpecOf`, `searchSpecOf`).

import type { RowSchema } from "../defineContract";
import type { AdminMethodName } from "./admin";

/** What `useSearch` needs of a method the search kit made. */
export interface SearchMark {
  /** The item's schema; `undefined` for the entity. */
  readonly item: RowSchema | undefined;
  /** The collection whose scopes a call may keep to. */
  readonly scope: string | undefined;
  readonly minLength: number;
}

/** Which method of the admin kit `method` is, or `undefined` for any other. */
export function adminKindOf(method: object): AdminMethodName | undefined {
  return (method as { readonly "~admin"?: AdminMethodName })["~admin"];
}

/** What the search kit made `method` for, or `undefined` for any other method. */
export function searchMarkOf(method: object): SearchMark | undefined {
  return (method as { readonly "~search"?: SearchMark })["~search"];
}
