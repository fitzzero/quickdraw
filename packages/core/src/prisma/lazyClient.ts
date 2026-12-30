/**
 * A client that `get` gives with each use: a module can export it before
 * there is a database, and after `close()` it leads to the next one.
 */
export function lazyClient<C extends object>(get: () => C): C {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a lazy proxy types itself by its target: no client exists until the first use, and the empty target is never read
  return new Proxy({} as C, {
    get: (_target, property): unknown => Reflect.get(get(), property),
  });
}
