// TanStack Query keys (RFC 0003 section 11.5): a method call's result is
// cached under `["qd", service, "m", method, input]`, a live entity under
// `["qd", service, "e", id]` and a live collection scope under
// `["qd", service, "c", collection, scope]`, with the service's wire name
// (the contract's `name`) and the input as the caller passed it. TanStack
// hashes a key with sorted object keys, so two inputs with the same fields
// share one cache entry whatever their key order. 4.1 put
// `JSON.stringify(payload)` in the key
// (4.1 `src/client/useServiceQuery.ts:88-91`), which made the cache depend
// on key order and hid the input from `queryKey` filters. `hashKey` here
// gives what TanStack's own does, for code that compares two inputs without
// it (`keys.test.ts` holds the two together).
//
// React-free: the hooks, the server-side caller and non-React code build the
// same keys from here, so a query prefetched on the server is the one the
// hook reads.

/** The first element of every key the client caches under. */
export const KEY_ROOT = "qd";

/** The key of one method call's result: `["qd", service, "m", method, input]`. */
export type MethodQueryKey<Input = unknown> = readonly [
  root: typeof KEY_ROOT,
  service: string,
  kind: "m",
  method: string,
  input: Input,
];

/** The prefix of every key of one method: matches all its inputs in a `queryKey` filter. */
export type MethodKeyPrefix = readonly [
  root: typeof KEY_ROOT,
  service: string,
  kind: "m",
  method: string,
];

/** The prefix of every key of one service: its method calls, and later its entities and collections. */
export type ServiceKeyPrefix = readonly [root: typeof KEY_ROOT, service: string];

/** The key a call of `service.method` with `input` is cached under. */
export function methodKey<Input>(
  service: string,
  method: string,
  input: Input,
): MethodQueryKey<Input> {
  return [KEY_ROOT, service, "m", method, input];
}

/** The prefix of the keys of every call of `service.method`, for `invalidateQueries` and the like. */
export function methodKeyPrefix(service: string, method: string): MethodKeyPrefix {
  return [KEY_ROOT, service, "m", method];
}

/** The prefix of every key of `service`. */
export function serviceKeyPrefix(service: string): ServiceKeyPrefix {
  return [KEY_ROOT, service];
}

/** The key a live entity is cached under: `["qd", service, "e", id]`. */
export type EntityQueryKey = readonly [
  root: typeof KEY_ROOT,
  service: string,
  kind: "e",
  id: string,
];

/** The key a live collection scope is cached under: `["qd", service, "c", collection, scope]`. */
export type CollectionQueryKey = readonly [
  root: typeof KEY_ROOT,
  service: string,
  kind: "c",
  collection: string,
  scope: string,
];

/** The key row `id` of `service` is cached under while `useEntity` or `useEntities` holds it. */
export function entityKey(service: string, id: string): EntityQueryKey {
  return [KEY_ROOT, service, "e", id];
}

/** The key one scope of a collection is cached under while `useCollection` holds it. */
export function collectionKey(
  service: string,
  collection: string,
  scope: string,
): CollectionQueryKey {
  return [KEY_ROOT, service, "c", collection, scope];
}

/** True for an object literal, or one made as JSON is read: not an array, nor an instance of a class. */
export function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype;
}

/** A key as text: the same for two keys whose inputs hold the same fields, in whatever order. */
export function hashKey(key: readonly unknown[]): string {
  return JSON.stringify(key, (_field, value: unknown) =>
    isPlainObject(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((field) => [field, value[field]]),
        )
      : value,
  );
}

/**
 * A copy of `input`, for whoever sends it again later: what the caller does
 * with its object after changes no field of it. Lists and plain objects are
 * copied, and anything else (a `Date`, bytes) is taken as it is.
 */
export function copyOf<Input>(input: Input): Input {
  if (Array.isArray(input)) {
    return input.map(copyOf) as Input;
  }
  return isPlainObject(input)
    ? (Object.fromEntries(
        Object.entries(input).map(([field, value]) => [field, copyOf(value)]),
      ) as Input)
    : input;
}
