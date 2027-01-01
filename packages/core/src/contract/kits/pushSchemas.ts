// The inputs and outputs of the push kit (`push.ts`), and the row of its table. A subscription is what a browser made, and
// browsers say more of one than a server needs (`expirationTime`), or will say it one day. So this asks for the parts
// that a push needs, and drops what else is there. Whether the address is a push service's is the server's to say
// (`pushHosts.ts`): its log then has the host that it refused.

import type { StandardSchemaV1 } from "../standardSchema";
import {
  idJson,
  invalid,
  isRecord,
  kitSchema,
  objectJson,
  type JsonSchema,
  type KitSchema,
} from "./schemas";

export { emptyInput as sendTestPushInput } from "./schemas";

/** What a push to one browser needs: the address of its push service, and the keys that only this browser reads it with. */
export interface PushSubscriptionInput {
  /** The address that the browser's push service gave it. It's a secret of this browser: whoever has it can reach it. */
  readonly endpoint: string;
  readonly keys: {
    /** The browser's public key, in base64url. */
    readonly p256dh: string;
    /** What the browser knows its senders by, in base64url. */
    readonly auth: string;
  };
}

/** `unsubscribePush`'s input: the address of one of the caller's browsers. */
export interface UnsubscribePushInput {
  readonly endpoint: string;
}

/** What `subscribePush` and `unsubscribePush` answer. Whatever else happened is an error. */
export interface PushDone {
  readonly success: true;
}

/** What `sendTestPush` answers: how many of the caller's browsers took the notification. */
export interface TestPushResult {
  readonly sent: number;
}

/** One row of the table: one browser of one person. */
export interface PushSubscriptionRow {
  readonly id: string;
  readonly userId: string;
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
  /** In ISO 8601, as quickdraw sends every date. */
  readonly createdAt: string;
  readonly updatedAt: string;
}

type Issues = StandardSchemaV1.Issue[];

/** The longest address and the longest key. Those of today's browsers are far shorter. */
const MAX_ENDPOINT = 2_048;
const MAX_KEY = 512;

function textIssues(value: unknown, max: number, path: readonly PropertyKey[]): Issues {
  if (typeof value !== "string" || value.length === 0) {
    return [{ message: "Expected a non-empty string", path }];
  }
  return value.length > max ? [{ message: `At most ${max} characters`, path }] : [];
}

function isUrl(value: string): boolean {
  try {
    return new URL(value).href !== "";
  } catch {
    return false;
  }
}

function endpointIssues(value: unknown): Issues {
  const path = ["endpoint"];
  const issues = textIssues(value, MAX_ENDPOINT, path);
  return issues.length === 0 && !isUrl(value as string)
    ? [{ message: "Expected a URL", path }]
    : issues;
}

const ENDPOINT: JsonSchema = Object.freeze({
  type: "string",
  format: "uri",
  minLength: 1,
  maxLength: MAX_ENDPOINT,
});
const KEY: JsonSchema = Object.freeze({ type: "string", minLength: 1, maxLength: MAX_KEY });

/** An object that needs all of `properties`, and may have more in it. */
function openJson(properties: Readonly<Record<string, JsonSchema>>): JsonSchema {
  return { type: "object", properties: { ...properties }, required: Object.keys(properties) };
}

/** `subscribePush`'s input: what the browser's subscription says of itself (`toJSON()`). */
export function subscribePushInput(): KitSchema<PushSubscriptionInput> {
  return kitSchema<PushSubscriptionInput>(
    (value) => {
      if (!isRecord(value)) {
        return invalid("Expected a browser's push subscription");
      }
      const { endpoint, keys } = value;
      const { p256dh, auth } = isRecord(keys) ? keys : {};
      const issues = [
        ...endpointIssues(endpoint),
        ...textIssues(p256dh, MAX_KEY, ["keys", "p256dh"]),
        ...textIssues(auth, MAX_KEY, ["keys", "auth"]),
      ];
      return issues.length > 0
        ? { issues }
        : { value: { endpoint, keys: { p256dh, auth } } as PushSubscriptionInput };
    },
    {
      input: () => openJson({ endpoint: ENDPOINT, keys: openJson({ p256dh: KEY, auth: KEY }) }),
      output: () =>
        objectJson(
          { endpoint: ENDPOINT, keys: objectJson({ p256dh: KEY, auth: KEY }, ["p256dh", "auth"]) },
          ["endpoint", "keys"],
        ),
    },
  );
}

/** `unsubscribePush`'s input. */
export function unsubscribePushInput(): KitSchema<UnsubscribePushInput> {
  return kitSchema<UnsubscribePushInput>(
    (value) => {
      if (!isRecord(value)) {
        return invalid("Expected an object");
      }
      const issues = endpointIssues(value.endpoint);
      return issues.length > 0
        ? { issues }
        : { value: { endpoint: value.endpoint } as UnsubscribePushInput };
    },
    {
      input: () => openJson({ endpoint: ENDPOINT }),
      output: () => objectJson({ endpoint: ENDPOINT }, ["endpoint"]),
    },
  );
}

/** `{ success: true }`. */
export function pushDoneOutput(): KitSchema<PushDone> {
  return kitSchema<PushDone>(
    (value) =>
      isRecord(value) && value.success === true
        ? { value: { success: true } }
        : invalid("Expected { success: true }"),
    { input: () => objectJson({ success: { type: "boolean", const: true } }, ["success"]) },
  );
}

/** `{ sent }`. */
export function testPushOutput(): KitSchema<TestPushResult> {
  return kitSchema<TestPushResult>(
    (value) =>
      isRecord(value) && Number.isSafeInteger(value.sent) && (value.sent as number) >= 0
        ? { value: { sent: value.sent as number } }
        : invalid("Expected how many browsers took it", ["sent"]),
    { input: () => objectJson({ sent: { type: "integer", minimum: 0 } }, ["sent"]) },
  );
}

const TEXT: JsonSchema = Object.freeze({ type: "string" });
/** The admin kit shows a string of this format as a date. */
const DATE: JsonSchema = Object.freeze({ type: "string", format: "date-time" });

/** The columns of {@link PushSubscriptionRow}, as JSON Schema. */
const COLUMNS: Readonly<Record<keyof PushSubscriptionRow, JsonSchema>> = Object.freeze({
  id: idJson(),
  userId: TEXT,
  endpoint: TEXT,
  p256dh: TEXT,
  auth: TEXT,
  createdAt: DATE,
  updatedAt: DATE,
});

/** What's wrong with one column of a row. */
function columnIssues(name: string, { format }: JsonSchema, value: unknown): Issues {
  if (typeof value !== "string" || value.length === 0) {
    return [{ message: "Expected a non-empty string", path: [name] }];
  }
  return format === "date-time" && Number.isNaN(Date.parse(value))
    ? [{ message: "Expected a date in ISO 8601", path: [name] }]
    : [];
}

/** The row of the table, which a contract with an admin screen takes as its `entity`. */
export const pushEntity: KitSchema<PushSubscriptionRow> = kitSchema<PushSubscriptionRow>(
  (value) => {
    if (!isRecord(value)) {
      return invalid("Expected a stored push subscription");
    }
    const issues = Object.entries(COLUMNS).flatMap(([name, json]) =>
      columnIssues(name, json, value[name]),
    );
    return issues.length > 0 ? { issues } : { value: value as unknown as PushSubscriptionRow };
  },
  { input: () => objectJson(COLUMNS, Object.keys(COLUMNS)) },
);
