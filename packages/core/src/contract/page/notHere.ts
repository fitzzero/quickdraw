// Stands where a schema was, in a page that got a contract without them. Whatever makes another schema out of it gives
// another one of these. Whoever asks it about a value, or about itself, gets a sentence.

/* oxlint-disable no-inline-comments -- `@__PURE__` stands beside what it is about */

import { PAGE_VENDOR } from "./vendor";
import { isAsked, tells } from "./words";

const SENTENCE =
  "Contract schemas are not sent to the browser; check browser values with a plain guard instead.";

/** Whoever catches the error may go on with a wrong value, and never say so. The console always hears it. */
const fail = (): never => {
  // oxlint-disable-next-line no-console -- a page has no other place where somebody looks
  console.error(SENTENCE);
  throw new Error(SENTENCE);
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

/** What somebody reads who only looks at a function: React's Fast Refresh does it with each export of a module. */
const LOOKS = /^(?:prototype|name|displayName|\$\$typeof|toJSON)$/u;

/**
 * It stands for zod itself, for a schema, or for the fields of one (`task.shape`), where any name is a field:
 * `z.enum` makes a schema, `levels.enum` tells of one, and `task.shape.enum` is one again.
 */
type StandsFor = "zod" | "schema" | "fields";

/** Whether only what isn't here knows if it has a member `name`, as for `"title" in task.shape`. */
const isUnknown = (name: string | symbol, is: StandsFor): boolean =>
  typeof name === "string" &&
  (is === "fields" || isAsked(name) || tells(name, is) || (is === "schema" && name === "shape"));

/**
 * A function of its own behind each stand-in. A proxy may only say of a function what's true of it, so with one behind
 * all of them, whatever is done to one stand-in could change what the others may answer.
 */
const behind = (): (() => never) => () => fail();

function standIn(is: StandsFor): unknown {
  /** The same field each time, as zod gives it: which schema an item is, is a fact. */
  const members = new Map<string, unknown>();
  const member = (name: string, of: StandsFor): unknown => {
    if (!members.has(name)) {
      members.set(name, standIn(of));
    }
    return members.get(name);
  };
  const self: unknown = new Proxy(behind(), {
    has: (_, name) => (isUnknown(name, is) ? fail() : name === "~standard"),
    // Undefined for all else: also for `name` and `length`, which the function behind this has
    getOwnPropertyDescriptor: (_, name) => (isUnknown(name, is) ? fail() : undefined),
    // Nobody would get it back. A library that gives zod's classes a method of its own goes on
    set: () => is === "zod" || fail(),
    // As with `set`: a library can give zod's classes a method this way, too
    defineProperty: () => is === "zod" || fail(),
    preventExtensions: fail,
    ownKeys: fail,
    apply: () => standIn("schema"),
    get: (_, name): unknown => {
      if (name === "~standard") {
        return standard;
      }
      if (name === Symbol.toPrimitive) {
        // Whoever only prints it isn't asking
        return () => "[a schema that is not sent to the browser]";
      }
      // Zod's own classes keep theirs, for a library that writes a method into it
      if (isNothing(name) || (is !== "zod" && name === "prototype")) {
        return undefined;
      }
      if (is === "fields") {
        return name === "hasOwnProperty" ? fail : member(name, "schema");
      }
      if (tells(name, is)) {
        return fail();
      }
      if (is === "schema" && name === "shape") {
        return member(name, "fields");
      }
      if (is === "schema" && name === "brand") {
        // Zod gives the same schema back: only its type is another one
        return () => self;
      }
      if (name === "meta") {
        return (...given: unknown[]) => (given.length === 0 ? fail() : standIn("schema"));
      }
      return isAsked(name) ? fail : standIn(is);
    },
  });
  return self;
}

/** Takes the place of zod, or of something that zod exports. Called, it's a schema. */
export const notHere: unknown = /* @__PURE__ */ standIn("zod");

/** Takes the place of a schema that nobody wrote into the page, such as the `input` of a kit's method. */
export const noSchema: unknown = /* @__PURE__ */ standIn("schema");

/** Takes the place of what zod exports to ask a schema, such as `parse` of `zod/mini`. */
export const refuse: unknown = /* @__PURE__ */ new Proxy(/* @__PURE__ */ behind(), {
  defineProperty: fail,
  preventExtensions: fail,
  get: (_, name) => (isNothing(name) || LOOKS.test(name) ? undefined : fail()),
});
