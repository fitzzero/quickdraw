// What the client reads of a contract: names, and a few facts. A page gets nothing else (`page/definers.ts`,
// `../bundler/cut.ts`), so whoever wants the client to read more adds it to these lists first: the client's types come
// from them, and `cut.test.ts` asks that each option of a contract is either here or cut. A peer that hosts a room is
// the exception (`../client/host`): it checks what the others send, and takes the whole contract.

/* oxlint-disable no-inline-comments -- `@__PURE__` stands beside what it is about */

import type { CollectionDef } from "./collections";
import type { AnyContract } from "./defineContract";
import { adminKindOf, searchMarkOf, type SearchMark } from "./kits/marks";
import type { MethodDef } from "./methods";
import { isHostServed, type ChannelDef, type StreamDef } from "./realtime";
import { isStandardSchema } from "./standardSchema";

/** The options of each part of a contract that the client reads. */
export const FACTS = /* @__PURE__ */ Object.freeze({
  method: ["kind", "output", "watch"],
  collection: ["scope", "item", "order", "where", "index", "views", "maxLimit"],
  stream: ["scope", "serve", "access"],
  channel: ["serve", "requires"],
} as const);

type FactsOf<Def, Part extends keyof typeof FACTS> = Pick<
  Def,
  Extract<(typeof FACTS)[Part][number], keyof Def>
>;
interface Named<Fact> {
  readonly [name: string]: Fact;
}

/** `output` for the rows it names: of a schema, only that it is one. */
export type MethodFacts = FactsOf<MethodDef, "method">;
export type CollectionFacts = FactsOf<CollectionDef, "collection">;
/** `access` only for the `room` of a stream that a host serves: it says where that host is. */
export type StreamFacts = FactsOf<StreamDef, "stream">;
/** `requires` only for the `room` of a channel that a host serves. */
export type ChannelFacts = FactsOf<ChannelDef, "channel">;

/** All that the client reads of a contract. Every contract is one of these, and so is a page's. */
export interface ContractFacts {
  readonly name: string;
  /** Whether there is one, and which of the schemas it is. */
  readonly entity: unknown;
  /** The names, and which of the schemas each one is. */
  readonly projections: Named<unknown>;
  readonly methods: Named<MethodFacts>;
  readonly collections: Named<CollectionFacts>;
  readonly streams: Named<StreamFacts>;
  readonly channels: Named<ChannelFacts>;
  /** The names. */
  readonly events: Named<unknown>;
}

type Plain = Readonly<Record<string, unknown>>;

/** `value` with a word in the place of what can't be compared: a schema, and a function. */
function plain(value: unknown): unknown {
  if (isStandardSchema(value)) {
    return "a schema";
  }
  if (typeof value === "function") {
    return "a function";
  }
  if (Array.isArray(value)) {
    return value.map(plain);
  }
  return typeof value === "object" && value !== null ? mapped({ ...value }, plain) : value;
}

/** Each member of `value` through `make`, without those that are `undefined`. */
function mapped<Value>(value: Named<Value>, make: (one: Value) => unknown): Plain {
  const members = Object.entries(value).map(([name, one]) => [name, make(one)] as const);
  return Object.fromEntries(members.filter(([, one]) => one !== undefined));
}

function picked(def: object, options: readonly string[]): Plain {
  return mapped(
    Object.fromEntries(Object.entries(def).filter(([key]) => options.includes(key))),
    plain,
  );
}

/**
 * What the client reads of `contract`, as a plain value: `"a function"` for a function, and for a schema only which of
 * the contract's it is. A contract that `forPages` cut has the same facts as the whole one.
 *
 * @example
 * expect(factsOf(pagesTask)).toEqual(factsOf(task));
 */
export function factsOf(contract: AnyContract | ContractFacts): Plain {
  const { entity, projections }: ContractFacts = contract;
  const nameOf = (schema: unknown): string | undefined =>
    schema === undefined || schema === entity
      ? "entity"
      : Object.keys(projections).find((name) => projections[name] === schema);
  const search = ({ item, scope, minLength }: SearchMark): Plain =>
    mapped({ item: nameOf(item) ?? "none of the contract's", scope, minLength }, plain);
  const hosted = (def: StreamFacts & ChannelFacts, part: "stream" | "channel"): Plain =>
    picked(
      def,
      FACTS[part].filter((key) => isHostServed(def) || (key !== "access" && key !== "requires")),
    );
  return {
    name: contract.name,
    entity: entity !== undefined,
    projections: mapped(projections, nameOf),
    methods: mapped(contract.methods, (method) => {
      const mark = searchMarkOf(method);
      return mapped(
        {
          ...picked(method, FACTS.method),
          admin: adminKindOf(method),
          search: mark === undefined ? undefined : search(mark),
        },
        (fact) => fact,
      );
    }),
    collections: mapped(contract.collections, (def) => picked(def, FACTS.collection)),
    streams: mapped(contract.streams, (def) => hosted(def, "stream")),
    channels: mapped(contract.channels, (def) => hosted(def, "channel")),
    events: Object.keys(contract.events),
  };
}
