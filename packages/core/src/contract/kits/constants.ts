// The names and numbers of the kits, apart from their schemas: a page that asks for one of them loads nothing else of a
// kit. `/* @__PURE__ */` lets a bundler drop those that nobody asks for.

/* oxlint-disable no-inline-comments -- `@__PURE__` stands beside what it is about */

import type { AdminMethodName } from "./admin";
import type { AdminFieldType } from "./adminFields";
import type { CrudMethodName } from "./crud";
import type { PushAdminMethodName, PushMethodName } from "./push";
import type { AclMethodName, MembersMethodName } from "./sharing";
import type { ShareLevel } from "./sharingSchemas";

/** Every method of the read/write kit, in the order of RFC 0003 section 12.1. */
export const CRUD_METHODS: readonly CrudMethodName[] = /* @__PURE__ */ Object.freeze([
  "get",
  "getMany",
  "list",
  "create",
  "update",
  "delete",
  "reorder",
  "bulkUpdate",
  "bulkDelete",
]);

/** Every method of each mode: those of RFC 0003 section 12.3, then the by-name one. */
export const SHARING_METHODS: {
  readonly acl: readonly AclMethodName[];
  readonly members: readonly MembersMethodName[];
} = /* @__PURE__ */ Object.freeze({
  acl: /* @__PURE__ */ Object.freeze<AclMethodName[]>([
    "share",
    "unshare",
    "setLevel",
    "listShares",
    "shareByName",
  ]),
  members: /* @__PURE__ */ Object.freeze<MembersMethodName[]>([
    "invite",
    "remove",
    "leave",
    "setRole",
    "listMembers",
    "inviteByName",
  ]),
});

/** The admin kit's methods, in the order `expose` defaults to. `grants: true` adds `adminSetGrants` after them. */
export const ADMIN_METHODS: readonly AdminMethodName[] = /* @__PURE__ */ Object.freeze([
  "adminList",
  "adminGet",
  "adminCreate",
  "adminUpdate",
  "adminDelete",
  "adminMeta",
  "adminSubscribers",
  "adminReemit",
]);

/** Every admin field type. */
export const ADMIN_FIELD_TYPES: readonly AdminFieldType[] = /* @__PURE__ */ Object.freeze([
  "string",
  "number",
  "boolean",
  "date",
  "enum",
  "json",
  "relation",
]);

/**
 * Fields no admin call writes, whatever the service configures: the row's key
 * and its timestamps, which the database sets (4.1's non-editable fields,
 * 4.1 `src/server/utils/zodToAdminFields.ts:7`).
 */
export const ADMIN_NEVER_WRITABLE: readonly string[] = /* @__PURE__ */ Object.freeze([
  "id",
  "createdAt",
  "updatedAt",
  "created_at",
  "updated_at",
]);

/** The push kit's methods, in the order the contract has them: each is about the caller's own browsers. */
export const PUSH_METHODS: readonly PushMethodName[] = /* @__PURE__ */ Object.freeze([
  "subscribePush",
  "unsubscribePush",
  "sendTestPush",
]);

/**
 * The admin kit's methods that the push kit can add. None of them makes or changes a row: only a browser has what a push
 * needs.
 */
export const PUSH_ADMIN_METHODS: readonly PushAdminMethodName[] = /* @__PURE__ */ Object.freeze([
  "adminList",
  "adminGet",
  "adminDelete",
  "adminMeta",
  "adminSubscribers",
  "adminReemit",
]);

/** The levels `share` and `setLevel` grant, lowest first. */
export const SHARE_LEVELS: readonly ShareLevel[] = /* @__PURE__ */ Object.freeze([
  "Read",
  "Moderate",
  "Admin",
]);

/** The most ids one `getMany`, `bulkUpdate` or `bulkDelete` call may name. */
export const CRUD_MAX_IDS = 200;

/** `list`'s page size when the caller gives none. */
export const LIST_DEFAULT_LIMIT = 50;

/** The largest page `list` returns: a larger `limit` is clamped to it. */
export const LIST_MAX_LIMIT = 200;

/** `search`'s page size when the caller gives none. */
export const SEARCH_DEFAULT_LIMIT = 20;

/** The largest page `search` returns: a larger `limit` is clamped to it. */
export const SEARCH_MAX_LIMIT = 100;

/** How long a query must be, once trimmed, unless the contract says otherwise. */
export const SEARCH_DEFAULT_MIN_LENGTH = 2;

/** The longest query `search` accepts, in characters. */
export const SEARCH_MAX_QUERY_LENGTH = 256;

/** `adminList`'s page size when the caller gives none: 4.1's. */
export const ADMIN_DEFAULT_PAGE_SIZE = 20;

/** The largest page `adminList` returns: a larger `pageSize` is clamped to it. */
export const ADMIN_MAX_PAGE_SIZE = 100;

/** The highest page number `adminList` takes: past it the offset alone is a slow scan. */
export const ADMIN_MAX_PAGE = 1_000_000;
