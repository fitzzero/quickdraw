// The client without React: @fitzzero/quickdraw-core/client/core (RFC 0003
// section 11). A Node script, a CLI or a worker that opens a connection and
// calls methods imports this entry with neither React nor TanStack Query
// installed: nothing it reaches imports them, at run time or in its types,
// and it carries no "use client" directive, so a server-side runtime loads
// it as plain code (scripts/dist-smoke.mjs checks all three, and runs a
// script against a built server with React and TanStack refused).
//
// A script holds live data here too: `liveStoreOf` runs the live stores the
// hooks use over a cache of its own, and `holdCollection`, `holdEntity`,
// `holdEntities` and `holdStream` read rows, collection scopes and stream feeds from it. What
// `mutationOf` sends shows there at once, as `useMutation`'s does in the
// hooks, and `editsOf` keeps what somebody types until the server has it.
//
// `./client` re-exports all of it, the same functions, beside what needs
// React or a TanStack `QueryClient`: the provider and the typed client's
// hooks, the invalidation coordinator, and the overlays, the cache session
// and the live data of a `QueryClient` (`overlaysOf`, `sessionOf`,
// `liveDataOf`). Those take a `QueryClient` in their types, so they stay
// there; a module here imports none of them (`peer/`, `host/` and the live
// store included).

// Isomorphic helpers, the HTTP server caller and the cache keys (also on ./utils).
export * from "../utils";

// The auth routes kit's browser side (sign in, sign out) and bearer-token
// storage, which reads localStorage where there is one.
export {
  clearAuthToken,
  getAuthToken,
  setAuthToken,
  authProviders,
  signInUrl,
  signOut,
  signOutEverywhere,
  waysToSignIn,
  type AuthProviderInfo,
  type AuthProvidersOptions,
  type AuthRoutesTarget,
  type SignInUrlOptions,
  type WaysToSignIn,
  type WaysToSignInOptions,
} from "./auth";
// Who is at the page: signed in, signed out, or somebody else than before (RFC 0003 section 11.5).
export {
  whoIsHere,
  type HereSnapshot,
  type HereStatus,
  type WhoIsHere,
  type WhoIsHereOptions,
} from "./whoIsHere";
// Notifications that come while no page is open (RFC 0003 section 12.7): the app's service worker, and switching them
// on and off in this browser. A file of its own, so that a page which only registers the worker loads no switch.
export {
  isPushOn,
  PushError,
  pushSupport,
  registerServiceWorker,
  switchPushOff,
  switchPushOn,
  type PushReason,
  type PushServer,
  type PushSupport,
} from "./browserPush";
// The switch for them on a page, and in a sentence why there are none here or what went wrong.
export {
  pushOf,
  whyOfPush,
  type LivePush,
  type PushAttempt,
  type PushOptions,
  type PushSnapshot,
  type PushTarget,
} from "./pushOf";

// The connection and calls.
export {
  createQuickdrawConnection,
  type ConnectionAuth,
  type ConnectionRefusal,
  type ConnectionState,
  type ConnectionStatus,
  type QuickdrawConnection,
  type QuickdrawConnectionOptions,
  type QuickdrawSocket,
  type SocketClientOptions,
} from "./connection";
export { DEFAULT_BACKOFF_MS, type BackoffKind, type BackoffWindows } from "./backoff";
export {
  call,
  callData,
  isNotModified,
  isUnknownOutcome,
  shouldRetry,
  type CallRequest,
  type CallResult,
} from "./call";
// Why a call failed, as a sentence for a person (RFC 0003 section 11.2).
export { whyOf, type Reason } from "./why";
export {
  callMethod,
  type MethodInput,
  type MethodRequest,
  type MutationCallOptions,
  type QueryCallOptions,
} from "./callMethod";
export { reloadOncePerSession } from "./reload";
export { newId } from "./newId";
export type { JoinWait, TopicWatch } from "./watch";
export {
  DEFAULT_SUBSCRIPTION_LANE,
  type LaneCallback,
  type SubscriptionEvent,
  type SubscriptionLane,
} from "./lane";

// A script's live data (RFC 0003 section 11.5): the live stores of one
// connection over a cache of their own, and what a script holds of them.
export { liveStoreOf, type LiveStore } from "./live/liveStore";
export type { LiveData } from "./live/stores";
export { holdCollection, type HoldCollectionTarget } from "./live/holdCollection";
export { holdEntity, type HoldEntityTarget } from "./live/holdEntity";
export { holdEntities, type EntitiesHolding, type HoldEntitiesTarget } from "./live/holdEntities";
export { holdStream, type HoldStreamTarget } from "./live/holdStream";
export type {
  CollectionHolding,
  CollectionSnapshot,
  EntitiesSnapshot,
  EntityHolding,
  EntitySnapshot,
  Holding,
  QueryHolding,
  QuerySnapshot,
  QueryUpdater,
  Refreshable,
  Releasable,
  StreamHolding,
  StreamSnapshot,
} from "./live/holding";
// A query that asks again when what it watches changes (RFC 0003 section 11.3).
export { holdQuery, type HoldQueryTarget, type QueryName } from "./live/holdQuery";
// The search kit's method, as somebody types (RFC 0003 section 12.2).
export { holdSearch } from "./live/holdSearch";
export type {
  HoldSearchTarget,
  SearchHolding,
  SearchName,
  SearchSnapshot,
} from "./live/searchTypes";
// The admin kit's client half (RFC 0003 section 12.4): the services an admin may see, and their pages.
export { holdAdminServices, type AdminServicesHolding } from "./live/holdAdminServices";
export type {
  AdminContractKeysOf,
  AdminServiceInfo,
  AdminServicesOptions,
  AdminServicesSnapshot,
} from "./adminServices";
export { adminScreenOf } from "./adminScreenOf";
export type {
  AdminListRequest,
  AdminRow,
  AdminScreenTarget,
  AdminWriteData,
  LiveAdminMutation,
  LiveAdminQuery,
  LiveAdminScreen,
} from "./adminScreenTypes";
// Rooms without React (RFC 0003 section 12.5): stays in one over every
// connection, sends on a contract's channels, hears its events, and says who
// is there. These, and `holdStream`, take the live data of a React page too
// (`useQuickdraw().live`, on ./client).
export { holdJoin, type HoldJoinTarget, type JoinHolding } from "./live/holdJoin";
export type { JoinSnapshot, JoinStatus } from "./joins";
export { channelOf, type ChannelTarget, type LiveChannel } from "./live/channelOf";
export { onEvent, type OnEventTarget } from "./live/onEvent";
export { holdPresence, type HoldPresenceTarget } from "./live/holdPresence";
// A mutation that shows at once in what a live store holds (RFC 0003 section 11.4).
export { mutationOf, type LiveMutation, type MutationTarget } from "./mutationOf";
export type { MutationName, MutationVariables, OptimisticCacheOf } from "./mutationTypes";
// Inputs that save: what somebody changes of a row, kept until the server has it (RFC 0003 section 11.4).
export {
  editsOf,
  type ChangesOf,
  type ChoiceInput,
  type Edits,
  type EditsIn,
  type EditsTarget,
  type LiveEdits,
  type OptionOf,
  type RowEdits,
  type Stands,
  type TextInput,
  type ToggleInput,
} from "./editsOf";
export type { AddItemOptions, OnRefused, OptimisticCache, OptimisticUpdate } from "./optimistic";
export type { RefusedItem } from "./refused";

// Peer links between two sockets of an app room (RFC 0003 section 12.5):
// WebRTC data channels, or the server's relay when those cannot form.
export {
  createPeerLink,
  DEFAULT_ICE_SERVERS,
  onPeerRequest,
  type PeerClock,
  type PeerCloseReason,
  type PeerConnectionConfig,
  type PeerIceServer,
  type PeerLabel,
  type PeerLink,
  type PeerLinkEvents,
  type PeerLinkLag,
  type PeerLinkLagOptions,
  type PeerLinkOptions,
  type PeerLinkState,
  type PeerLinkStats,
  type PeerPath,
  type PeerRequest,
  type RelayMode,
} from "./peer/index";
// Host mode (RFC 0003 section 12.5): a client serves a contract's
// host-served channels and streams as the host of an app room.
export {
  defineHost,
  hostOf,
  onHostChange,
  type Host,
  type HostChannelContext,
  type HostChannelHandler,
  type HostDefinition,
  type HostImplementation,
  type HostListener,
  type HostPeer,
  type HostStream,
  type HostStreamOptions,
} from "./host/index";
