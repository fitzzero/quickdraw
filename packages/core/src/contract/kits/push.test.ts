// The push kit's contract half: the entries `push.contract` makes, what their
// schemas take and say of themselves, the options it refuses, and the hosts a
// push may go to.

import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  defineContract,
  hasJsonSchema,
  isPushServiceUrl,
  isStandardSchema,
  mutation,
  push,
  PUSH_ADMIN_METHODS,
  PUSH_METHODS,
  PUSH_SERVICE_HOSTS,
  validate,
  type StandardSchemaV1,
} from "../../index";
import * as browser from "../../index.browser";
import { adminSpecOf } from "./admin";
import { pushSpecOf } from "./push";

const endpoint = "https://fcm.googleapis.com/fcm/send/ada-laptop";
const keys = { p256dh: "BPublicKey", auth: "secret" };

/** The value a schema parsed, or the paths of what it says is wrong. */
async function check(schema: StandardSchemaV1, value: unknown) {
  const result = await validate(schema, value);
  return result.issues === undefined
    ? { value: result.value }
    : { paths: result.issues.map((issue) => issue.path ?? []) };
}

/** What a schema says of itself, as JSON Schema. */
function jsonOf(
  schema: unknown,
  side: "input" | "output" = "input",
  target = "draft-2020-12",
): unknown {
  if (!isStandardSchema(schema) || !hasJsonSchema(schema)) {
    throw new Error("It can't describe itself");
  }
  return schema["~standard"].jsonSchema[side]({ target });
}

describe("push.contract", () => {
  it("makes the three methods, all of them mutations, and nothing of an admin's", () => {
    const made = push.contract();
    expect(Object.keys(made)).toEqual([...PUSH_METHODS]);
    expect(Object.values(made).map(({ kind }) => kind)).toEqual(PUSH_METHODS.map(() => "mutation"));
    expect(Object.isFrozen(made)).toBe(true);
    expect(PUSH_METHODS.map((name) => pushSpecOf(made[name]))).toEqual([...PUSH_METHODS]);
    expect(pushSpecOf(mutation({ input: z.object({}), output: z.null() }))).toBeUndefined();
    expect(pushSpecOf(undefined)).toBeUndefined();
    // Without an entity: a contract for browsers alone needs none
    expect(defineContract("pushService", { methods: made }).entity).toBeUndefined();
  });

  it("leaves the test out when it is told to", () => {
    expect(Object.keys(push.contract({ test: false }))).toEqual([
      "subscribePush",
      "unsubscribePush",
    ]);
    expect(Object.keys(push.contract({ test: true, admin: false }))).toEqual([...PUSH_METHODS]);
  });

  it("adds the admin methods that make and change no row", () => {
    const contract = defineContract("pushService", {
      entity: push.entity,
      methods: { ...push.contract({ admin: true }) },
    });
    expect(Object.keys(contract.methods)).toEqual([...PUSH_METHODS, ...PUSH_ADMIN_METHODS]);
    expect(adminSpecOf(contract.methods.adminList)).toMatchObject({
      entity: push.entity,
      filter: ["userId"],
      sort: ["createdAt"],
      editable: [],
      grants: false,
    });
    const fields = adminSpecOf(contract.methods.adminMeta)?.fields ?? [];
    expect(fields.map(({ name, type }) => `${name}: ${type}`)).toEqual([
      "id: string",
      "userId: string",
      "endpoint: string",
      "p256dh: string",
      "auth: string",
      "createdAt: date",
      "updatedAt: date",
    ]);
  });

  it("takes an entity of the app's, and what an admin may see of it", () => {
    const device = z.object({ id: z.string(), userId: z.string(), label: z.string() });
    const made = push.contract({
      admin: {
        entity: device,
        filter: ["label"],
        sort: ["label"],
        expose: ["adminList", "adminMeta"],
        describe: { adminList: "Lists the devices." },
      },
      describe: { sendTestPush: "Tries it." },
    });
    expect(Object.keys(made)).toEqual([...PUSH_METHODS, "adminList", "adminMeta"]);
    expect(adminSpecOf(made.adminList)).toMatchObject({
      entity: device,
      filter: ["label"],
      sort: ["label"],
    });
    expect(made.adminList.describe).toBe("Lists the devices.");
    expect(made.sendTestPush.describe).toBe("Tries it.");
    // What's undefined is left out, as in a page
    const plain = push.contract({ admin: { filter: undefined, expose: undefined } } as never);
    expect(Object.keys(plain)).toEqual([...PUSH_METHODS, ...PUSH_ADMIN_METHODS]);
    expect(adminSpecOf((plain as Readonly<Record<string, unknown>>).adminList)?.filter).toEqual([
      "userId",
    ]);
  });

  it.each<[string, unknown, string]>([
    ["no object", "all", "options must be { test?, admin?, describe? }"],
    ["an unknown option", { tests: true }, 'options: unknown option "tests"'],
    ["a test that is no boolean", { test: "yes" }, "test must be true or false"],
    ["an admin that is no object", { admin: "all" }, "admin must be true, false or {"],
    [
      "a list that an admin could edit",
      { admin: { editable: ["endpoint"] } },
      'admin: unknown option "editable"',
    ],
    [
      "an admin method that makes a row",
      { admin: { expose: ["adminList", "adminCreate"] } },
      'admin: expose names "adminCreate"; an admin reads and deletes what browsers made',
    ],
    [
      "a filter that is no field",
      { admin: { filter: ["user"] } },
      'admin.contract: filter: "user" is not a field of the entity',
    ],
    ["no admin method at all", { admin: { expose: [] } }, "expose must name one or more"],
    ["a describe that is no object", { describe: "Push" }, "describe must be {"],
    [
      "a describe of a method that isn't there",
      { test: false, describe: { sendTestPush: "Tries it." } },
      'describe: unknown option "sendTestPush"',
    ],
    [
      "an empty describe",
      { describe: { subscribePush: "" } },
      'describe for "subscribePush" must be a non-empty string',
    ],
  ])("refuses %s", (_what, options, message) => {
    expect(() => push.contract(options as never)).toThrow(message);
  });
});

describe("the schemas of the push kit", () => {
  const { subscribePush, unsubscribePush, sendTestPush } = push.contract();

  it("take what a browser says of its subscription, and drop what the server has no use for", async () => {
    const asked = { endpoint, expirationTime: null, keys: { ...keys, later: "a key of its own" } };
    expect(await check(subscribePush.input, asked)).toEqual({ value: { endpoint, keys } });
    expect(await check(unsubscribePush.input, asked)).toEqual({ value: { endpoint } });
  });

  it.each([
    ["nothing", undefined, [[]]],
    ["no parts at all", {}, [["endpoint"], ["keys", "p256dh"], ["keys", "auth"]]],
    ["a path", { endpoint: "/fcm/send/1", keys }, [["endpoint"]]],
    ["an endless address", { endpoint: `${endpoint}${"x".repeat(2_048)}`, keys }, [["endpoint"]]],
    [
      "keys that are empty",
      { endpoint, keys: { p256dh: "", auth: 1 } },
      [
        ["keys", "p256dh"],
        ["keys", "auth"],
      ],
    ],
    ["an endless key", { endpoint, keys: { ...keys, auth: "x".repeat(513) } }, [["keys", "auth"]]],
    [
      "a list of keys",
      { endpoint, keys: ["p", "a"] },
      [
        ["keys", "p256dh"],
        ["keys", "auth"],
      ],
    ],
  ])("refuse %s", async (_what, value, paths) => {
    expect(await check(subscribePush.input, value)).toEqual({ paths });
  });

  it("refuse to take back what has no address", async () => {
    expect(await check(unsubscribePush.input, null)).toEqual({ paths: [[]] });
    expect(await check(unsubscribePush.input, {})).toEqual({ paths: [["endpoint"]] });
  });

  it("need nothing for a test", async () => {
    expect(await check(sendTestPush.input, undefined)).toEqual({ value: undefined });
    expect(await check(sendTestPush.input, {})).toEqual({ value: undefined });
    expect(await check(sendTestPush.input, { to: "bo" })).toEqual({ paths: [["to"]] });
  });

  it("say what the server answers", async () => {
    expect(await check(subscribePush.output, { success: true })).toEqual({
      value: { success: true },
    });
    expect(await check(subscribePush.output, { success: false })).toEqual({ paths: [[]] });
    expect(await check(sendTestPush.output, { sent: 2 })).toEqual({ value: { sent: 2 } });
    expect(await check(sendTestPush.output, { sent: -1 })).toEqual({ paths: [["sent"]] });
  });

  it("describe themselves as JSON Schema, for MCP tools and the API's pages", () => {
    const schemas = Object.values(push.contract({ admin: true })).flatMap(({ input, output }) => [
      input,
      output as unknown,
    ]);
    for (const schema of schemas) {
      expect(jsonOf(schema, "input", "draft-07")).toMatchObject({
        $schema: "http://json-schema.org/draft-07/schema#",
      });
      expect(jsonOf(schema, "output", "draft-2020-12")).toMatchObject({
        $schema: "https://json-schema.org/draft/2020-12/schema",
      });
    }
    expect(jsonOf(subscribePush.input)).toMatchObject({
      properties: {
        endpoint: { type: "string", format: "uri", maxLength: 2_048 },
        keys: { required: ["p256dh", "auth"] },
      },
      required: ["endpoint", "keys"],
    });
    // A browser says more of it, and that is no mistake
    expect(jsonOf(subscribePush.input)).not.toHaveProperty("additionalProperties");
    expect(jsonOf(subscribePush.input, "output")).toHaveProperty("additionalProperties", false);
    expect(jsonOf(unsubscribePush.input, "output")).toHaveProperty("additionalProperties", false);
  });
});

describe("push.entity", () => {
  const row = {
    id: "1",
    userId: "ada",
    endpoint,
    ...keys,
    createdAt: "2027-01-01T00:00:00.000Z",
    updatedAt: "2027-01-01T00:00:00.000Z",
  };

  it("is a stored row", async () => {
    expect(await check(push.entity, row)).toEqual({ value: row });
    expect(await check(push.entity, null)).toEqual({ paths: [[]] });
    expect(await check(push.entity, { ...row, id: "", auth: 1 })).toEqual({
      paths: [["id"], ["auth"]],
    });
    expect(await check(push.entity, { ...row, createdAt: "yesterday" })).toEqual({
      paths: [["createdAt"]],
    });
  });

  it("is a schema in a page too, which has none of this", () => {
    expect(browser.push.entity).toHaveProperty("~standard");
  });
});

describe("the hosts a push may go to", () => {
  it.each([
    "https://fcm.googleapis.com/fcm/send/abc",
    "https://fcm.googleapis.com:443/wp/abc",
    "https://jmt17.google.com/fcm/send/abc",
    "https://updates.push.services.mozilla.com/wpush/v2/abc",
    "https://web.push.apple.com/abc",
    "https://sg2p.notify.windows.com/w/?token=abc",
    "https://WEB.PUSH.APPLE.COM/abc",
  ])("are a browser's push service: %s", (address) => {
    expect(isPushServiceUrl(address)).toBe(true);
  });

  it.each([
    ["http", "http://fcm.googleapis.com/fcm/send/abc"],
    ["another port", "https://fcm.googleapis.com:8443/fcm/send/abc"],
    ["a name that ends otherwise", "https://fcm.googleapis.com.example.com/abc"],
    ["a name that only ends alike", "https://notpush.apple.com/abc"],
    ["the domain above the hosts", "https://push.apple.com/abc"],
    ["a push service as the user's name", "https://fcm.googleapis.com@evil.example.com/abc"],
    ["a name and a password", "https://ada:secret@fcm.googleapis.com/abc"],
    ["a push service in the query", "https://evil.example.com/?fcm.googleapis.com"],
    ["a push service in the path", "https://evil.example.com/fcm.googleapis.com"],
    ["an address of the machine", "https://127.0.0.1/abc"],
    ["what answers for a cloud's machines", "http://169.254.169.254/latest/meta-data"],
    ["no address", "fcm.googleapis.com"],
    ["nothing", ""],
  ])("are nobody else: %s", (_what, address) => {
    expect(isPushServiceUrl(address)).toBe(false);
  });

  it("are more when an app says so", () => {
    const more = ["push.example.org", "*.example.com"];
    expect(isPushServiceUrl("https://push.example.org/abc", more)).toBe(true);
    expect(isPushServiceUrl("https://a.example.com/abc", more)).toBe(true);
    expect(isPushServiceUrl("https://example.com/abc", more)).toBe(false);
    expect(isPushServiceUrl("https://fcm.googleapis.com/abc", more)).toBe(true);
    expect(isPushServiceUrl("https://push.example.org/abc")).toBe(false);
  });

  it("are the same in a page", () => {
    expect(browser.PUSH_SERVICE_HOSTS).toBe(PUSH_SERVICE_HOSTS);
    expect(browser.isPushServiceUrl).toBe(isPushServiceUrl);
  });
});
