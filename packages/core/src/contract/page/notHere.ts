// Stands where a schema was, in a page that got a contract without them. Whatever makes another schema out of it gives
// another one of these. Whoever asks it about a value, or about itself, gets a sentence.

/* oxlint-disable no-inline-comments -- `@__PURE__` stands beside what it is about */

import { PAGE_VENDOR } from "./vendor";
import { isAsked, tells } from "./words";

const fail = (): never => {
  throw new Error(
    "Contract schemas are not sent to the browser; check browser values with a plain guard instead.",
  );
};

const standard = /* @__PURE__ */ Object.freeze({
  version: 1,
  vendor: PAGE_VENDOR,
  validate: fail,
  jsonSchema: /* @__PURE__ */ Object.freeze({ input: fail, output: fail }),
});

/** It has no `then`, or an `await` would never end. */
const isNothing = (name: string | symbol): name is symbol =>
  typeof name === "symbol" || name === "then";

/**
 * It stands for zod itself, for a schema, or for the fields of one (`task.shape`), where any name is a field:
 * `z.enum` makes a schema, `levels.enum` tells of one, and `task.shape.enum` is one again.
 */
type StandsFor = "zod" | "schema" | "fields";

function standIn(is: StandsFor): unknown {
  return new Proxy(fail, {
    has: (_, name) => name === "~standard",
    ownKeys: fail,
    apply: () => standIn("schema"),
    get: (_, name): unknown => {
      if (name === "~standard") {
        return standard;
      }
      if (isNothing(name)) {
        return undefined;
      }
      if (is === "fields") {
        return standIn("schema");
      }
      if (tells(name, is)) {
        return fail();
      }
      if (is === "schema" && name === "shape") {
        return standIn("fields");
      }
      if (name === "meta") {
        return (...given: unknown[]) => (given.length === 0 ? fail() : standIn("schema"));
      }
      return isAsked(name) ? fail : standIn(is);
    },
  });
}

/** Takes the place of zod, or of something that zod exports. Called, it's a schema. */
export const notHere: unknown = /* @__PURE__ */ standIn("zod");

/** Takes the place of what zod exports to ask a schema, such as `parse` of `zod/mini`. */
export const refuse: unknown = /* @__PURE__ */ new Proxy(fail, {
  get: (_, name) => (isNothing(name) ? undefined : fail()),
});
