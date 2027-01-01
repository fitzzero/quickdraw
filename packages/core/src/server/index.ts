// Server exports for @fitzzero/quickdraw-core/server
//
// The 5.0 method runtime (docs/rfcs/0003-v5.md sections 3, 4.1 and 9), then
// the 4.1 server modules 5.0 keeps unchanged. Auth helpers live in
// ./server/auth and Express rate limits in ./server/express (section 1).

// initQuickdraw, defineService and the in-process caller
export {
  initQuickdraw,
  type ContextFactory,
  type InitArgs,
  type InitOptions,
  type Quickdraw,
} from "./init";
export type {
  AccessMap,
  DefineService,
  MethodAccess,
  MethodImplementation,
  PrincipalFor,
  RowFormsOf,
  ServiceDefinition,
} from "./defineService";
export type {
  AffectsOption,
  CollectionOption,
  CollectionOptions,
  CollectionRequires,
  CollectionsRequired,
  HandlerOutputOf,
  HandlerRow,
  JsonColumnValue,
  ProjectCheck,
  ProjectionOption,
  RowFor,
} from "./serviceTypes";
export type { AffectsLink, AnyService, Service, ServiceMethod, ShareMode } from "./service";

// Projections, field tiers and entity subscriptions (RFC 0003 section 6)
export type { ProjectedOutput, Projection } from "./emit/projection";
export type { TierGroup, Tiers } from "./emit/tiers";
export type { ChangeLogOptions } from "./emit/changeLog";
export type { EntitySubscription, EntitySubscriptions } from "./emit/subscriptions";

// Collections: scopes, deltas, snapshots and resume, the index and items by
// id (RFC 0003 section 7); change topics (section 11.3)
export {
  DEFAULT_BULK_THRESHOLD,
  type CollectionScope,
  type ServiceCollection,
} from "./collections/define";
export type { ScopeSubscription, ScopeSubscriptions } from "./collections/scopes";
export { RESUME_MAX_AGE_MS, RESUME_MAX_DELTAS } from "./collections/buffer";
export { INDEX_MAX_ROWS } from "./collections/index";
export { MAX_ITEM_IDS } from "./collections/items";
export type { TopicWatch, TopicWatches } from "./topicIndex";
export type {
  ContextExtensionOf,
  DbOf,
  MaybePromise,
  McpContext,
  McpContextOf,
  Principal,
  PrincipalKindOf,
  PrincipalOf,
  QuickdrawTypes,
  Transport,
} from "./types";
export type {
  AnyContext,
  BaseContext,
  ContextAccess,
  ContextRooms,
  ContextServices,
  DisconnectUserHandler,
  HandlerArgs,
  HandlerContext,
  RunContext,
  RunOptions,
  ServiceStart,
  ServiceStop,
  TouchOptions,
  UserDisconnect,
} from "./context";

// Presence, streams, channels and typed room events (RFC 0003 section 12.5):
// `ctx.rooms`, `ctx.presence` / `server.presence`, `qd.stream(...).push`, and
// the channel handlers and stream options of `defineService`
export type {
  AppRooms,
  ChannelAccess,
  ChannelContext,
  ChannelHandler,
  ChannelImplementation,
  ChannelOptions,
  ChannelRoomOf,
  ChannelsRequired,
  HostLeave,
  HostLeaveHandler,
  Presence,
  RoomLeave,
  RoomLeaveHandler,
  RoomLeaveReason,
  RoomLeft,
  RoomTarget,
  ServerRooms,
  ServiceChannel,
  ServiceStream,
  StreamHandle,
  StreamImplementation,
  StreamOptions,
  StreamPushArgs,
  StreamPushManyArgs,
  StreamSeed,
  StreamSeedContext,
  StreamSubscribersArgs,
  StreamSubscriptions,
  StreamValidation,
} from "./realtime/types";
export { CHANNEL_ABUSE_MULTIPLIER, CHANNEL_ABUSE_WINDOW_MS } from "./realtime/channels";
export { MAX_APP_ROOMS, PRESENCE_MAX_LAST_SEEN } from "./realtime/presence";
export { STREAM_MAX_SCOPES } from "./realtime/seeds";
export { MAX_STREAMS_PER_SOCKET } from "./realtime/streamSubscribe";
export {
  MAX_ENTITY_IDS_PER_SOCKET,
  MAX_SCOPES_PER_SOCKET,
  MAX_TOPICS_PER_SOCKET,
} from "../protocol/version";
export type { CallOptions, Caller, CallerFor, MethodCaller, ServiceCaller } from "./caller";

// The dispatcher and its pipeline
export {
  createDispatcher,
  type ContractOfServices,
  type DbOfServices,
  type Dispatcher,
  type DispatcherCollections,
  type DispatcherBaseOptions,
  type DispatcherOptions,
  type PrincipalOfServices,
} from "./dispatcher";
export type { RegisteredMethod, Registry } from "./registry";
export {
  toCallReply,
  type DispatchRequest,
  type DispatchResult,
  type SharedData,
} from "./pipeline/request";
export {
  DEFAULT_LIMITS,
  type DispatcherLimits,
  type LimitsOptions,
  type PipelineOptions,
  type SubscriptionLimits,
} from "./pipeline/settings";

// Access control (RFC 0003 section 4): the method access forms, the access
// policies a service declares, and the engine that decides both
export { custom } from "./access/forms";
export { owner } from "./access/policies/owner";
export { jsonAcl, type JsonAclOptions } from "./access/policies/jsonAcl";
export { members, type MembersOptions } from "./access/policies/members";
export { inherit, type InheritOptions } from "./access/policies/inherit";
export { anyOf } from "./access/policies/anyOf";
export {
  resolver,
  type ResolverMembership,
  type ResolverOptions,
  type ResolverReads,
} from "./access/policies/resolver";
export { everyone } from "./access/policies/everyone";
export type {
  AccessFilter,
  AccessPolicy,
  AnyAccessPolicy,
  ForeignColumns,
  ForeignColumnsOf,
  MembershipRead,
  ModelColumn,
  ModelName,
  ParentLink,
  PolicyFor,
  PolicyKind,
  PolicyReads,
  PolicyTools,
  RowLevel,
  RowLevels,
} from "./access/policy";
export type { DispatcherAccess } from "./access/api";
export type { AccessOptions } from "./access/engine";
export type { AccessChange, AccessChangeListener } from "./access/changes";
export { createBasicAccessEngine, type BasicAccessEngineOptions } from "./access/basicEngine";
export { meetsLevel, serviceGrant } from "./access/levels";
export type {
  AccessEngine,
  AccessFor,
  AccessForm,
  AccessRequest,
  AuthenticatedAccess,
  CustomAccess,
  EntryAccess,
  IdKeyOf,
  IdSelector,
  PublicAccess,
  RowAccess,
  RowForms,
  ScopeAccess,
  ServiceAccess,
  WatchAccess,
} from "./access/types";

// Kits (RFC 0003 section 12): the read/write kit's server half, whose
// contract half is `crud.contract` on the root export; guards and ordinals
// for hand-written handlers
export { crud } from "./kits/crud/handlers";
export { nextOrdinal, ORDINAL_STEP, type NextOrdinalOptions } from "./kits/crud/ordinal";
export { requireRow } from "./kits/guards";
export type { CrudPrepare } from "./kits/crud/create";
export type { KitHandler, KitHandlerArgs } from "./kits/crud/runtime";
export type {
  CrudAccess,
  CrudCreateOf,
  CrudHandlersOptions,
  CrudImplementations,
  CrudKindOf,
  CrudMethodsOf,
  KitContext,
} from "./kits/crud/types";
// The search kit's server half (RFC 0003 section 12.2), whose contract half
// is `search.contract` on the root export
export { search } from "./kits/search/handlers";
export type {
  SearchAccess,
  SearchContract,
  SearchHandlersOptions,
  SearchIdsOptions,
  SearchImplementations,
  SearchMethodsOf,
  SearchStrategy,
  SearchStrategyContext,
} from "./kits/search/types";
// The sharing and membership kit's server half (RFC 0003 section 12.3), whose
// contract half is `sharing.contract` on the root export
export { sharing } from "./kits/sharing/handlers";
export type {
  SharingAccess,
  SharingByNameOf,
  SharingChange,
  SharingChangeKind,
  SharingContract,
  SharingDefaultAccess,
  SharingHandlersOptions,
  SharingImplementations,
  SharingKindOf,
  SharingMethodsOf,
  SharingOnChange,
  SharingOptionsArgs,
  SharingResolveUser,
  SharingUserLookup,
} from "./kits/sharing/types";

// The admin kit's server half (RFC 0003 section 12.4), whose contract half is
// `admin.contract` on the root export
export { admin } from "./kits/admin/handlers";
export { ADMIN_HIDDEN_FIELDS, displayNameOf, labelOf } from "./kits/admin/meta";
export type {
  AdminAccess,
  AdminContract,
  AdminDefaultAccess,
  AdminFieldOf,
  AdminFieldOverride,
  AdminHandlersOptions,
  AdminImplementations,
  AdminOnCommitted,
  AdminOnWrite,
  AdminOutputOf,
  AdminPrepare,
  AdminPrepareCall,
  AdminTransactionOptions,
  AdminWrite,
} from "./kits/admin/types";

// The push kit's server half: notifications for whoever is away. Its contract half is `push.contract` on the
// root export, and a page's half `pushOf` on ./client/core and `usePush` on ./client
export { push } from "./kits/push/push";
export {
  MAX_SUBSCRIPTIONS_PER_USER,
  PUSH_BODY_MAX_CHARS,
  type PushMessage,
  type PushNotificationPayload,
  type PushSource,
} from "./kits/push/send";
export type { PushDatabase, PushSubscriptionTable } from "./kits/push/tables";
export {
  createWebPushTransport,
  PUSH_TIMEOUT_MS,
  PUSH_TTL_SECONDS,
  PushRefusedError,
  vapidProblems,
  type PushTransport,
  type WebPushTransportOptions,
} from "./kits/push/transport";
export type {
  PushContract,
  PushHandlerArgs,
  PushImplementations,
  PushMethodsOf,
  PushServiceDefinition,
  PushServiceOptions,
  TestNotification,
} from "./kits/push/types";
export type { PushRoutes, PushRoutesOptions } from "./kits/push/routes";
export { pushWorkerScript, type PushWorkerOptions } from "./kits/push/worker";

// The seams later cards implement: tracked writes, "not modified" versions
// and the completion record
export {
  ANY_FIELD,
  type UnitOfWork,
  type UnitOfWorkFactory,
  type UnitOfWorkScope,
  type WriteRecord,
} from "./uow/types";
export type { FlushInfo, FlushSink } from "./uow/flushSink";
export type { StatementCount } from "./uow/unitOfWork";
export type { TrackingOptions } from "./pipeline/tracking";

// The storage adapter tracked database clients carry (RFC 0003 section 5.4);
// `trackPrisma` is on ./prisma
export {
  storageOf,
  type CountArgs,
  type FindManyArgs,
  type LinkInterest,
  type StorageAdapter,
  type StorageRow,
  type StorageWhere,
} from "./storage";
export type { VersionRequest, VersionSource } from "./pipeline/notModified";
export type {
  CallOutcome,
  CallRecord,
  CallStages,
  CollectionReadKind,
  CollectionReadRecord,
  CollectionReadStart,
  FlushRecord,
} from "./pipeline/metrics";

// Development warnings (N+1 statements, unbounded reads, oversized replies,
// untracked writes) and the event-loop stall watchdog. The OpenTelemetry
// bridge for `onCall` is its own entry, ./server/otel.
export {
  DevWarningError,
  formatDevWarning,
  N_PLUS_ONE_STATEMENTS,
  type DevWarning,
  type DevWarningKind,
} from "./devWarnings";
export {
  DEFAULT_STALL_INTERVAL_MS,
  DEFAULT_STALL_MAX_MS,
  DEFAULT_STALL_THRESHOLD_MS,
  MIN_STALL_INTERVAL_MS,
  STALL_RESOLUTION_MS,
  type SlowMethod,
  type StallReport,
  type StallWatchdogOptions,
} from "./observability/stallWatchdog";
export type { CallStatsOptions } from "./observability/callStats";
export type {
  ServerTracing,
  TracedWork,
  TraceDone,
  TraceIds,
  TraceStart,
} from "./observability/tracing";

// The server factory and its transports (RFC 0003 sections 3, 8 and 10):
// Socket.IO, HTTP and the 4.x legacy shim. The in-process transport is the
// dispatcher's caller.
export {
  createServer,
  type HttpApp,
  type QuickdrawServer,
  type RotateOptions,
  type ServerOnlyOptions,
  type ServerOptions,
} from "./createServer";
export {
  createHttpRouter,
  type HttpMiddleware,
  type HttpRouter,
  type HttpRouterOptions,
  type HttpTransportOptions,
} from "./transports/http";
export type {
  AuthenticateRequest,
  AuthenticateResult,
  HttpAuthenticateRequest,
  HttpCredentialSource,
  ServerAuth,
  ServiceAccessSource,
  ServiceGrants,
  SocketAuthenticateRequest,
} from "./transports/auth";
export { recordSocketSession } from "./transports/auth";
export type { QuickdrawIo, QuickdrawServerSocket, QuickdrawSocketData } from "./transports/types";
export type {
  DisconnectUserOptions,
  SocketCors,
  SocketOptions,
  SocketRateLimitOptions,
} from "./transports/socketServer";
export type { LegacyReply, LegacyWireOptions } from "./transports/legacy";

// Redis adapter for horizontal scaling, and the cluster's shared state
// behind it (the revision counter, last-seen times): docs/deploying.md
export {
  setupRedisAdapter,
  isRedisAdapterAvailable,
  type RedisAdapterOptions,
  type RedisAdapterResult,
} from "./redis";
export type { ClusterClient, ClusterOptions, IoRedisLike } from "./cluster/revisions";

// Rate limiting
export {
  createRateLimiter,
  applyRateLimitMiddleware,
  createTieredRateLimiter,
  type RateLimitKeyBy,
  type RateLimitOptions,
  type RateLimiter,
} from "./rateLimit";

// Environment validation utilities
export {
  validateEnv,
  checkEnv,
  requireEnv,
  type ValidateEnvOptions,
  type EnvValidationResult,
} from "./utils/env";

// Encryption utilities (AES-256-GCM, requires ENCRYPTION_KEY)
export { encrypt, decrypt, isEncrypted, decryptIfEncrypted, tryDecrypt } from "./utils/encryption";
