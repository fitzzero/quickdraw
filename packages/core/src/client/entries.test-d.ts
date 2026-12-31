// Type tests for the client's two entries (RFC 0003 section 11). `./client`
// exports every name it did before the React-free `./client/core` was split
// from it: the list below re-exports each one, so a name `./client` stops
// exporting fails `bun run typecheck`. `./client/core` holds the same
// functions as `./client`, and none of the layers that take React or a
// TanStack `QueryClient` (scripts/dist-smoke.mjs checks the built entries,
// their imports and declarations included).

import { describe, expectTypeOf, test } from "vitest";
import { z } from "zod";
import { defineContract, mutation, query } from "../index";
import * as core from "./core";
import * as client from "./index";

// What ./client exported in 5.1.1 (with host mode and peer links, #119): every
// name, values and types alike.
export type {
  AddItemOptions,
  AdminKeysOf,
  AdminListRequest,
  AdminMembers,
  AdminMutationMember,
  AdminQueryMember,
  AdminRow,
  AdminScreen,
  AdminServiceInfo,
  AdminWriteData,
  AuthProviderInfo,
  AuthRoutesTarget,
  BackoffKind,
  BackoffWindows,
  BreadcrumbItem,
  CacheSession,
  CallRequest,
  CallResult,
  ChannelMember,
  CollectionController,
  CollectionEntry,
  CollectionHub,
  CollectionItem,
  CollectionMember,
  CollectionQueryKey,
  CollectionShape,
  CollectionState,
  CollectionTarget,
  ConnectionAuth,
  ConnectionRefusal,
  ConnectionState,
  ConnectionStatus,
  CoordinatorOptions,
  DEFAULT_BACKOFF_MS,
  DEFAULT_ICE_SERVERS,
  DEFAULT_INVALIDATION_WINDOW_MS,
  DEFAULT_SUBSCRIPTION_LANE,
  DeltaBatch,
  DeltaOptions,
  DeltaResult,
  EntityEntry,
  EntityMembers,
  EntityQueryKey,
  EntityStore,
  EventBus,
  EventHandler,
  EventMember,
  GlobalStreamMember,
  HelloChange,
  Host,
  HostChannelContext,
  HostChannelHandler,
  HostDefinition,
  HostImplementation,
  HostListener,
  HostPeer,
  HostStream,
  HostStreamOptions,
  IndexRow,
  InvalidateOptions,
  InvalidationCoordinator,
  JWTPayload,
  JoinMember,
  JoinStatus,
  JoinWait,
  KEY_ROOT,
  KeptResult,
  LaneCallback,
  LiveData,
  LiveMembers,
  MethodKeyPrefix,
  MethodMember,
  MethodMutationOptions,
  MethodQueryKey,
  MethodQueryOptions,
  MutationCallOptions,
  MutationMember,
  MutationVariables,
  NavItem,
  OnRefused,
  OptimisticCache,
  OptimisticCacheOf,
  OptimisticUpdate,
  OverlayStore,
  OverlayView,
  PENDING_STREAM,
  PageReply,
  PeerClock,
  PeerCloseReason,
  PeerConnectionConfig,
  PeerIceServer,
  PeerLabel,
  PeerLink,
  PeerLinkEvents,
  PeerLinkLag,
  PeerLinkLagOptions,
  PeerLinkOptions,
  PeerLinkState,
  PeerLinkStats,
  PeerPath,
  PeerRequest,
  PresenceStore,
  QueryCallOptions,
  QueryMember,
  QuickdrawClient,
  QuickdrawConnection,
  QuickdrawConnectionOptions,
  QuickdrawInvalidate,
  QuickdrawProvider,
  QuickdrawProviderProps,
  QuickdrawSocket,
  QuickdrawStatus,
  RECONNECT_JITTER_MS,
  RealtimeMembers,
  ReconnectRefetchOptions,
  RefusedAddition,
  RefusedItem,
  RelayMode,
  ResumeReason,
  SEARCH_DEBOUNCE_MS,
  STREAM_DEFAULT_MAX,
  STREAM_MAX_ITEMS,
  ScopeHolding,
  ScopeOptions,
  ScopedStreamMember,
  SearchMember,
  SearchMemberOf,
  ServerCallOptions,
  ServerCaller,
  ServerCallerHeaders,
  ServerCallerOptions,
  ServerMethod,
  ServerMutation,
  ServerQuery,
  ServiceClient,
  ServiceKeyPrefix,
  SignInUrlOptions,
  SocketClientOptions,
  StreamMember,
  StreamState,
  StreamStore,
  StreamTarget,
  SubscriptionEvent,
  SubscriptionLane,
  TopicWatch,
  UseAdminServicesOptions,
  UseAdminServicesResult,
  UseChannelResult,
  UseCollectionOptions,
  UseCollectionResult,
  UseEntitiesResult,
  UseEntityOptions,
  UseEntityResult,
  UseEventOptions,
  UseJoinOptions,
  UseJoinResult,
  UseSearchOptions,
  UseSearchResult,
  UseStreamOptions,
  UseStreamResult,
  adminOf,
  applyCollectionDeltas,
  applyCollectionFrames,
  applyCollectionItems,
  applyCollectionKept,
  applyCollectionPage,
  applyCollectionSnapshot,
  authProviders,
  buildBreadcrumbs,
  call,
  callData,
  clearAuthToken,
  collectionKey,
  createInvalidationCoordinator,
  createPeerLink,
  createQuickdrawClient,
  createQuickdrawConnection,
  createServerCaller,
  defineHost,
  emptyCollection,
  entityKey,
  feedKey,
  findNavItemByHref,
  findParentNavItem,
  formatCurrency,
  formatDate,
  formatDateTime,
  formatNumber,
  formatPercent,
  getAuthToken,
  hostOf,
  isNotModified,
  isUnknownOutcome,
  liveDataOf,
  methodKey,
  methodKeyPrefix,
  newId,
  onHostChange,
  onPeerRequest,
  overlaysOf,
  parseJWTPayload,
  refetchOnAccessChanges,
  reloadOncePerSession,
  routeRequiresAuth,
  serviceKeyPrefix,
  sessionOf,
  setAuthToken,
  shouldRetry,
  signInUrl,
  signOut,
  signOutEverywhere,
  truncate,
  useAdminServices,
  useJoin,
  usePresence,
  useQuickdraw,
} from "./index";

const id = z.object({ id: z.string() });
const note = id.extend({ content: z.string() });
const noteContract = defineContract("noteService", {
  entity: note,
  methods: {
    get: query({ input: id, output: "entity" }),
    update: mutation({ input: note, output: "entity" }),
  },
});
type Notes = typeof noteContract;

describe("./client and ./client/core", () => {
  test("./client/core's functions are ./client's", () => {
    expectTypeOf(core.createQuickdrawConnection).toEqualTypeOf(client.createQuickdrawConnection);
    expectTypeOf(core.call).toEqualTypeOf(client.call);
    expectTypeOf(core.callData).toEqualTypeOf(client.callData);
    expectTypeOf(core.callMethod).toEqualTypeOf(client.callMethod);
    expectTypeOf(core.liveStoreOf).toEqualTypeOf(client.liveStoreOf);
    expectTypeOf(core.mutationOf).toEqualTypeOf(client.mutationOf);
    expectTypeOf(core.editsOf).toEqualTypeOf(client.editsOf);
    expectTypeOf(core.holdSearch).toEqualTypeOf(client.holdSearch);
    expectTypeOf(core.holdAdminServices).toEqualTypeOf(client.holdAdminServices);
    expectTypeOf(core.adminScreenOf).toEqualTypeOf(client.adminScreenOf);
    expectTypeOf(core.whoIsHere).toEqualTypeOf(client.whoIsHere);
    expectTypeOf(core.waysToSignIn).toEqualTypeOf(client.waysToSignIn);
    expectTypeOf(core.newId).toEqualTypeOf(client.newId);
    expectTypeOf(core.createPeerLink).toEqualTypeOf(client.createPeerLink);
    expectTypeOf(core.defineHost).toEqualTypeOf(client.defineHost);
    expectTypeOf(core.createServerCaller).toEqualTypeOf(client.createServerCaller);
    expectTypeOf<core.QuickdrawConnection>().toEqualTypeOf<client.QuickdrawConnection>();
  });

  test("./client/core has the types of a call, a mutation and its optimistic update", () => {
    expectTypeOf<core.MethodRequest<Notes, "get">>().toEqualTypeOf<
      client.MethodRequest<Notes, "get">
    >();
    expectTypeOf<core.MutationName<Notes>>().toEqualTypeOf<client.MutationName<Notes>>();
    expectTypeOf<core.MutationTarget<Notes, "update">>().toEqualTypeOf<
      client.MutationTarget<Notes, "update">
    >();
    expectTypeOf<core.LiveMutation<Notes, "update">>().toEqualTypeOf<
      client.LiveMutation<Notes, "update">
    >();
    expectTypeOf<core.MutationVariables<Notes, "update">>().toEqualTypeOf<
      client.MutationVariables<Notes, "update">
    >();
    expectTypeOf<core.OptimisticCacheOf<Notes>>().toEqualTypeOf<client.OptimisticCacheOf<Notes>>();
    expectTypeOf<core.OptimisticCache>().toEqualTypeOf<client.OptimisticCache>();
    expectTypeOf<core.OptimisticUpdate<string>>().toEqualTypeOf<client.OptimisticUpdate<string>>();
    expectTypeOf<core.AddItemOptions>().toEqualTypeOf<client.AddItemOptions>();
    expectTypeOf<core.OnRefused>().toEqualTypeOf<client.OnRefused>();
    expectTypeOf<core.RefusedItem<string>>().toEqualTypeOf<client.RefusedItem<string>>();
  });

  test("./client/core leaves out the layers that need React or a QueryClient", () => {
    expectTypeOf(core).not.toHaveProperty("createQuickdrawClient");
    expectTypeOf(core).not.toHaveProperty("QuickdrawProvider");
    expectTypeOf(core).not.toHaveProperty("createInvalidationCoordinator");
    expectTypeOf(core).not.toHaveProperty("overlaysOf");
    expectTypeOf(core).not.toHaveProperty("sessionOf");
    expectTypeOf(core).not.toHaveProperty("liveDataOf");
  });
});
