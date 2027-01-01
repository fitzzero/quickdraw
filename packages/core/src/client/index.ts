"use client";

// Client exports for @fitzzero/quickdraw-core/client (RFC 0003 section 11).
//
// The directive above must stay the first statement: esbuild keeps an entry
// point's directives, so it opens dist/client/index.js and marks the whole
// entry as client code for React Server Components
// (scripts/dist-smoke.mjs checks it). A server component therefore cannot
// call anything exported here; it imports `createServerCaller` and the
// helpers from `@fitzzero/quickdraw-core/utils`, which this entry re-exports
// for client code.
//
// The layers, none of which needs the DOM:
// - `./client/core`: the connection, calls, the auth helpers, peer links,
//   host mode and a script's live store (`liveStoreOf`, the holdings,
//   `mutationOf` and `editsOf`), with ./utils; no React and no TanStack, for Node scripts,
//   CLIs and workers, which import that entry instead of this one;
// - the invalidation coordinator, and the overlays (`overlaysOf`), the cache
//   session and the live data (`liveDataOf`) of a `QueryClient`, still
//   without React but on a TanStack `QueryClient`, for React Native and Node
//   clients that keep one;
// - the provider and the typed client's hooks, on top.

// The client without React or TanStack (also on ./client/core), the same
// functions: the connection, calls, auth helpers, peer links, host mode, a
// script's live store and its mutations, the types of an optimistic update,
// and everything on ./utils.
export * from "./core";

// Invalidation and optimistic overlays, without React.
export {
  DEFAULT_INVALIDATION_WINDOW_MS,
  RECONNECT_JITTER_MS,
  createInvalidationCoordinator,
  type CoordinatorOptions,
  type InvalidateOptions,
  type InvalidationCoordinator,
  type ReconnectRefetchOptions,
} from "./coordinator";
export { overlaysOf } from "./queryOverlays";
export type { OverlayStore, OverlayView, RefusedAddition } from "./optimistic";
export {
  refetchOnAccessChanges,
  sessionOf,
  type AccessChangeRefetchOptions,
  type CacheSession,
  type HelloChange,
} from "./session";
// The `placeholderData` of an app's own TanStack hook over a member's `key` and `call`: never a
// result another user's session left (a member's `useQuery` and `useSearch` guard their own).
export { placeholderFromSession } from "./queryHooks";

// Live entities and collections, without React: the state the hooks show
// (cached under `entityKey` and `collectionKey`), the pure merge functions
// behind it, and the stores a connection and `QueryClient` share.
export {
  applyDeltas as applyCollectionDeltas,
  applyFrames as applyCollectionFrames,
  applyItems as applyCollectionItems,
  applyKept as applyCollectionKept,
  applyPage as applyCollectionPage,
  applySnapshot as applyCollectionSnapshot,
  emptyCollection,
  type CollectionItem,
  type CollectionState,
  type DeltaBatch,
  type DeltaOptions,
  type DeltaResult,
  type KeptResult,
  type PageReply,
} from "./live/collectionStore";
export type { CollectionShape, IndexRow } from "./live/collectionIndex";
export type { CollectionEntry, CollectionTarget } from "./live/collectionLoads";
export type { CollectionController, ResumeReason } from "./live/collectionController";
export type { CollectionHub, ScopeHolding, ScopeOptions } from "./live/collections";
export type { EntityEntry } from "./live/entities";
export type { EntityStore } from "./live/entityStore";
export { liveDataOf, type LiveData } from "./live/liveData";
// Stream feeds, typed event handlers and app-room presence, without React
// (RFC 0003 section 12.5): the stores the realtime hooks read.
export {
  PENDING_STREAM,
  STREAM_DEFAULT_MAX,
  STREAM_MAX_ITEMS,
  feedKey,
  type StreamState,
  type StreamStore,
  type StreamTarget,
} from "./live/streams";
export type { EventBus, EventHandler } from "./live/events";
export type { PresenceStore } from "./live/presence";

// The typed client and its provider.
export { createQuickdrawClient } from "./createClient";
export type {
  AdminMembers,
  CollectionMember,
  EntityMembers,
  LiveMembers,
  MethodMember,
  MutationMember,
  QueryMember,
  QuickdrawClient,
  QuickdrawInvalidate,
  ServiceClient,
} from "./clientTypes";
export type { UseCollectionOptions, UseCollectionResult } from "./live/useCollection";
export type { UseEntitiesResult, UseEntityOptions, UseEntityResult } from "./live/useEntity";
// Streams, channels, typed events and presence (RFC 0003 section 12.5):
// `qd.<service>.<stream>.useStream`, `.<channel>.useChannel`,
// `.<event>.useEvent`, and `usePresence(room)`.
export type {
  ChannelMember,
  EventMember,
  GlobalStreamMember,
  RealtimeMembers,
  ScopedStreamMember,
  StreamMember,
} from "./live/memberTypes";
export type { UseChannelResult } from "./live/useChannel";
export type { UseEventOptions } from "./live/useEvent";
export type { UseStreamOptions, UseStreamResult } from "./live/useStream";
export { usePresence } from "./live/usePresence";
// Joining an app room again on every connection: `useJoin(qd.game.watchWorld, input)`.
export {
  useJoin,
  type JoinMember,
  type JoinStatus,
  type UseJoinOptions,
  type UseJoinResult,
} from "./join";
// The switch for notifications in this browser (RFC 0003 section 12.7): `usePush(qd.pushService, { key })`.
export { usePush, type PushMembers } from "./usePush";
export { SEARCH_DEBOUNCE_MS } from "./live/searchResults";
export type {
  SearchMember,
  SearchMemberOf,
  UseSearchOptions,
  UseSearchResult,
} from "./live/searchTypes";
// The admin kit's client half (RFC 0003 section 12.4): `qd.<service>.admin`
// on the typed client, the services an admin screen can show, and one
// shape of every service's admin members for a screen driven by `adminMeta`.
export {
  useAdminServices,
  type AdminKeysOf,
  type UseAdminServicesOptions,
  type UseAdminServicesResult,
} from "./admin";
export {
  adminOf,
  type AdminMutationMember,
  type AdminQueryMember,
  type AdminScreen,
} from "./adminScreen";
export type { MethodMutationOptions, MethodQueryOptions } from "./hooks";
export {
  QuickdrawProvider,
  useQuickdraw,
  type QuickdrawProviderProps,
  type QuickdrawStatus,
} from "./provider";
