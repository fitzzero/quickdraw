// The root export as a page gets it (the "browser" condition in package.json): the same names as `index.ts`, whose types it
// has. A contract is made without its checks there, and the kits bring no schema of theirs (`contract/page/definers.ts`).
export { QUICKDRAW_VERSION } from "./version";
export { ACCESS_LEVELS, isAccessLevel } from "./contract/access";
export { consoleLogger, createConsoleLogger } from "./contract/logger";
export {
  hasJsonSchema,
  isStandardSchema,
  TODO_SCHEMA_VENDOR,
  todoSchema,
  validate,
} from "./contract/standardSchema";
export { listOf, nullable } from "./contract/methods";
export {
  DEFAULT_COLLECTION_LIMIT,
  DEFAULT_COLLECTION_MAX_LIMIT,
  via,
} from "./contract/collections";
export {
  admin,
  crud,
  defineContract,
  mutation,
  push,
  query,
  search,
  sharing,
} from "./contract/page/definers";
export {
  CHANNEL_DEFAULT_RATE,
  GLOBAL_STREAM,
  STREAM_MAX_SEED,
  isScopedStream,
} from "./contract/realtime";
export {
  CRUD_METHODS,
  SHARING_METHODS,
  ADMIN_METHODS,
  ADMIN_FIELD_TYPES,
  ADMIN_NEVER_WRITABLE,
  SHARE_LEVELS,
  CRUD_MAX_IDS,
  LIST_DEFAULT_LIMIT,
  LIST_MAX_LIMIT,
  SEARCH_DEFAULT_LIMIT,
  SEARCH_MAX_LIMIT,
  SEARCH_DEFAULT_MIN_LENGTH,
  SEARCH_MAX_QUERY_LENGTH,
  ADMIN_DEFAULT_PAGE_SIZE,
  ADMIN_MAX_PAGE_SIZE,
  ADMIN_MAX_PAGE,
  PUSH_ADMIN_METHODS,
  PUSH_METHODS,
} from "./contract/kits/constants";
export { PUSH_SERVICE_HOSTS, isPushServiceUrl } from "./contract/kits/pushHosts";
export {
  CLIENT_EVENTS,
  RESERVED_ROOM_PREFIXES,
  SERVER_EVENTS,
  SERVICE_TOPIC,
  collectionRoom,
  collectionTopic,
  entityRoom,
  streamRoom,
  topicRoom,
  userRoom,
} from "./contract/names";
export {
  ERROR_CODES,
  QuickdrawError,
  fromWire,
  httpStatus,
  isErrorCode,
  toWire,
} from "./protocol/errors";
export {
  PROTOCOL_MISMATCH,
  PROTOCOL_VERSION,
  isAuthenticationRefused,
  isAuthenticationUnavailable,
  isProtocolMismatch,
  isQdHandshake,
} from "./protocol/version";
export { isCallEnvelope, isCancel } from "./protocol/envelope";
