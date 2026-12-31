// The live members of a mock client (`mockClient.ts`): `useEntity`,
// `useEntities` and each collection's `useCollection`, showing what the test
// set through their controls (`mockRow`, `mockScope`, ...) instead of
// subscribing over a socket, and the stream, channel and event members
// (`mockRealtime.ts`). They return what the real hooks return
// (`client/live/useEntity.ts`, `client/live/useCollection.ts`): a row or a
// scope nobody set is loading, a view runs the contract's predicate over the
// index rows made from the items, and a component re-renders when the test
// changes what it shows.

import { useSyncExternalStore } from "react";
import type { EntitySnapshot } from "../client/live/holding";
import type {
  UseEntitiesResult,
  UseEntityOptions,
  UseEntityResult,
} from "../client/live/memberTypes";
import type { ContractFacts } from "../contract/facts";
import type { QuickdrawError } from "../protocol/errors";
import { mockAdminNamespace } from "./mockAdmin";
import { idle, mockCollectionMember } from "./mockCollections";
import { mockRealtimeMembers } from "./mockRealtime";
import type { EntityMock, MockScope, SessionState } from "./mockTypes";

export { forgetMockRefusals } from "./mockRefusals";

/** What one mocked row shows: the row, its removal, or an error. */
type RowState =
  | { readonly row: { readonly id: string } }
  | { readonly removed: true }
  | { readonly error: QuickdrawError };

/** What one mocked scope shows: its items, or an error. */
export type ScopeState =
  | (MockScope & { readonly items: readonly { readonly id: string }[] })
  | { readonly error: QuickdrawError };

/** The rows, scopes and session of one mock client, and the hooks' views of them. */
export interface MockStore {
  readonly subscribe: (listener: () => void) => () => void;
  /** The value `build` makes for `key`, the same object until the store changes. */
  read<T>(key: string, build: () => T): T;
  row(service: string, id: string): RowState | undefined;
  setRow(service: string, id: string, state: RowState): void;
  scope(service: string, collection: string, scope: string): ScopeState | undefined;
  setScope(service: string, collection: string, scope: string, state: ScopeState): void;
  /**
   * A mocked value by key: a feed's items, a channel's sent messages
   * (`mockRealtime.ts`), a room's users (`mockSession.tsx`).
   */
  value(key: string): unknown;
  setValue(key: string, value: unknown): void;
  /** Who the mock acts for (`mockSession.tsx`): the same object until it is set again. */
  session(): SessionState;
  setSession(session: SessionState): void;
  /**
   * Forgets every row, scope and value, and puts back the session the mock
   * started with; `quiet` tells no hook that shows them (they are about to
   * unmount).
   */
  clear(quiet?: boolean): void;
}

function keyOf(...parts: readonly string[]): string {
  return parts.join("\u0000");
}

/** Creates the store of one mock client, whose session starts as `base`. */
export function createMockStore(base: SessionState): MockStore {
  let session = base;
  const rows = new Map<string, RowState>();
  const scopes = new Map<string, ScopeState>();
  const values = new Map<string, unknown>();
  const views = new Map<string, unknown>();
  const listeners = new Set<() => void>();
  const changed = (): void => {
    views.clear();
    for (const listener of [...listeners]) {
      listener();
    }
  };
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    read<T>(key: string, build: () => T): T {
      if (!views.has(key)) {
        views.set(key, build());
      }
      return views.get(key) as T;
    },
    row: (service, id) => rows.get(keyOf(service, id)),
    setRow(service, id, state) {
      rows.set(keyOf(service, id), state);
      changed();
    },
    scope: (service, collection, scope) => scopes.get(keyOf(service, collection, scope)),
    setScope(service, collection, scope, state) {
      scopes.set(keyOf(service, collection, scope), state);
      changed();
    },
    value: (key) => values.get(key),
    setValue(key, value) {
      values.set(key, value);
      changed();
    },
    session: () => session,
    setSession(next) {
      session = next;
      changed();
    },
    clear(quiet = false) {
      rows.clear();
      scopes.clear();
      values.clear();
      session = base;
      if (quiet) {
        views.clear();
      } else {
        changed();
      }
    },
  };
}

/** What is shown of a mocked row. */
function rowResult(state: RowState | undefined, active: boolean): EntitySnapshot<unknown> {
  if (state === undefined) {
    return { data: undefined, isLoading: active, isRemoved: false, error: null };
  }
  if ("row" in state) {
    return { data: state.row, isLoading: false, isRemoved: false, error: null };
  }
  if ("removed" in state) {
    return { data: undefined, isLoading: false, isRemoved: true, error: null };
  }
  return { data: undefined, isLoading: false, isRemoved: false, error: state.error };
}

/** What `useEntities` shows of the mocked rows `ids`. */
function rowsResult(
  store: MockStore,
  service: string,
  ids: readonly string[],
  active: boolean,
): UseEntitiesResult<unknown> {
  const data: unknown[] = [];
  const byId = new Map<string, unknown>();
  const errors = new Map<string, QuickdrawError>();
  let isLoading = false;
  for (const id of ids) {
    const shows = active && id !== "";
    const shown = rowResult(shows ? store.row(service, id) : undefined, shows);
    data.push(shown.data);
    if (shown.data !== undefined) {
      byId.set(id, shown.data);
    }
    if (shown.error !== null) {
      errors.set(id, shown.error);
    }
    isLoading ||= shown.isLoading;
  }
  return { data, byId, isLoading, error: errors.values().next().value ?? null, errors };
}

function useMockRow(
  store: MockStore,
  service: string,
  id: string | null | undefined,
  options: UseEntityOptions = {},
): UseEntityResult<unknown> {
  const rowId = typeof id === "string" ? id : "";
  const active = options.enabled !== false && rowId !== "";
  const read = (): UseEntityResult<unknown> =>
    store.read(keyOf("row", service, rowId, String(active)), () => ({
      ...rowResult(active ? store.row(service, rowId) : undefined, active),
      refresh: idle,
    }));
  return useSyncExternalStore(store.subscribe, read, read);
}

function useMockRows(
  store: MockStore,
  service: string,
  ids: readonly string[],
  options: UseEntityOptions = {},
): UseEntitiesResult<unknown> {
  const rowIds = ids.map((id) => (typeof id === "string" ? id : ""));
  const active = options.enabled !== false;
  const read = (): UseEntitiesResult<unknown> =>
    store.read(keyOf("rows", service, String(active), ...rowIds), () =>
      rowsResult(store, service, rowIds, active),
    );
  return useSyncExternalStore(store.subscribe, read, read);
}

/** The id of a row the test passed to `mockRow`. */
function idOf(row: unknown): string {
  const id: unknown = typeof row === "object" && row !== null ? (row as { id?: unknown }).id : "";
  if (typeof id !== "string" || id === "") {
    throw new TypeError("mockRow: the row needs a string id");
  }
  return id;
}

/** The controls of a mocked service's rows. */
function rowControls(store: MockStore, service: string): EntityMock<unknown> {
  return Object.freeze({
    mockRow(row: unknown) {
      store.setRow(service, idOf(row), { row: row as { readonly id: string } });
    },
    mockRemoved(id: string) {
      store.setRow(service, id, { removed: true });
    },
    mockError(id: string, error: QuickdrawError) {
      store.setRow(service, id, { error });
    },
  });
}

/**
 * The live members of each contract's service on a mock client, as
 * `buildCaller` takes them: the entity hooks for a contract with an entity,
 * each carrying the controls of the rows it shows, one member per
 * collection, and `admin` for a contract with the admin kit (its `adminMeta`
 * queries run on `queryClient`, the mock's cache).
 */
export function mockLiveMembers(
  store: MockStore,
  queryClient: Parameters<typeof mockAdminNamespace>[2],
): (
  contract: ContractFacts,
  methods: Readonly<Record<string, object>>,
) => Readonly<Record<string, object>> {
  return (contract, methods) => {
    const service = contract.name;
    const members: [string, object][] = [];
    if (contract.entity !== undefined) {
      const controls = rowControls(store, service);
      const useEntity = (id: string | null | undefined, options?: UseEntityOptions) =>
        useMockRow(store, service, id, options);
      const useEntities = (ids: readonly string[], options?: UseEntityOptions) =>
        useMockRows(store, service, ids, options);
      members.push(["useEntity", Object.freeze(Object.assign(useEntity, controls))]);
      members.push(["useEntities", Object.freeze(Object.assign(useEntities, controls))]);
    }
    for (const [collection, def] of Object.entries(contract.collections)) {
      members.push([collection, mockCollectionMember(store, { service, collection, def })]);
    }
    members.push(...mockRealtimeMembers(store, contract));
    members.push(...Object.entries(mockAdminNamespace(contract, methods, queryClient, store)));
    return Object.freeze(Object.fromEntries(members));
  };
}
