// A server whose push service can't send doesn't start, and says why: a table
// that isn't what the kit needs, and keys that are none. And what `push.service`
// refuses before there is a server at all.

import { createECDH } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as webPush from "web-push";
import { z } from "zod";
import { withoutModel, withSchemaText } from "../../../prisma/__tests__/withSchemaText";
import { defineContract, mutation, push as contractHalf } from "../../../index";
import { createTestApp } from "../../../testing/index";
import { captureLogger } from "../../__tests__/fixtures";
import { push, type PushServiceOptions } from "../../index";
import { pushTableProblems } from "./tables";
import {
  person,
  pushContract,
  pushTests,
  qd,
  subscriptionOf,
  type Types,
} from "./__tests__/fixture";

const t = pushTests();

const KEYS = ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"];

beforeEach(() => {
  for (const name of KEYS) {
    vi.stubEnv(name, undefined);
  }
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** Nothing but the methods for browsers: no admin screen, and so no entity. */
const plainContract = defineContract("browserService", {
  methods: { ...contractHalf.contract({ test: false }) },
});

/** Starts a server with the push service alone, over `db`. */
async function start(
  db: Types["db"],
  options: PushServiceOptions = { transport: t.transport },
  contract: typeof pushContract | typeof plainContract = pushContract,
) {
  const logger = captureLogger();
  const service =
    contract === pushContract
      ? qd.defineService(pushContract, push.service(pushContract, options))
      : qd.defineService(plainContract, push.service(plainContract, options));
  const app = await createTestApp({ services: [service], db, logger });
  t.end(() => app.close());
  return { app, logger };
}

/** The test's client with another schema's text. Whatever it's asked beside that is the test's. */
const withText = (edit: (text: string) => string): Types["db"] => withSchemaText(t.h().db, edit);

describe("the table", () => {
  it.each<[string, (text: string) => string, string]>([
    [
      "isn't there",
      (text) => withoutModel(text, "PushSubscription"),
      "The Prisma schema has no model PushSubscription. Add it",
    ],
    [
      "has no keys",
      (text) => text.replace(/^ +p256dh .*\n/mu, ""),
      "The Prisma schema has no PushSubscription.p256dh. Add it as String",
    ],
    [
      "has keys of another type",
      (text) => text.replace(/^( +auth +)String/mu, "$1Bytes"),
      "PushSubscription.auth is Bytes in the Prisma schema. Make it String",
    ],
    [
      "may have an address twice",
      (text) => text.replace(/^( +endpoint +String +)@unique/mu, "$1"),
      "PushSubscription.endpoint isn't @unique in the Prisma schema. Make it so",
    ],
    [
      "lacks a time that the admin screen shows",
      (text) =>
        text.replace(/(model PushSubscription \{[^}]*)\n +updatedAt +DateTime @updatedAt/u, "$1"),
      "The Prisma schema has no PushSubscription.updatedAt. Add it as DateTime",
    ],
  ])("is refused when it %s", async (_what, edit, said) => {
    const text = vi.fn(edit);
    await expect(start(withText(text))).rejects.toThrow(`pushService could not start: ${said}`);
    // It did change what the schema says
    expect(text.mock.results[0]?.value).not.toBe(text.mock.calls[0]?.[0]);
  });

  it("needs no times where no admin looks", async () => {
    const edit = (text: string): string =>
      text
        .replace(/(model PushSubscription \{[^}]*)\n +updatedAt +DateTime @updatedAt/u, "$1")
        .replace(/(model PushSubscription \{[^}]*)\n +createdAt +DateTime[^\n]*/u, "$1");
    const { app } = await start(withText(edit), undefined, plainContract);
    await app.as(person("ada")).browserService.subscribePush(subscriptionOf("laptop"));
    expect(await t.stored()).toHaveLength(1);
  });

  it("is all that's wrong, in one go", async () => {
    const edit = (text: string): string =>
      text.replace(/^ +p256dh .*\n/mu, "").replace(/^( +endpoint +String +)@unique/mu, "$1");
    await expect(start(withText(edit))).rejects.toThrow(
      /no PushSubscription\.p256dh\. Add it as String; PushSubscription\.endpoint isn't @unique/u,
    );
  });

  it("has to be there in a client that says nothing of its schema", () => {
    const table = { upsert: vi.fn(), findMany: vi.fn() };
    const said = ["The database has no table pushSubscription. Add it"];
    for (const db of [undefined, {}, { pushSubscription: table }]) {
      expect(pushTableProblems(db, "pushSubscription", pushContract)).toEqual(said);
    }
    const all = { pushSubscription: { ...table, deleteMany: vi.fn() } };
    expect(pushTableProblems(all, "pushSubscription", pushContract)).toEqual([]);
  });
});

describe("the keys", () => {
  it("may be missing: everything works, and nobody gets a notification", async () => {
    const { app, logger } = await start(t.h().db, {});
    const ada = app.as(person("ada"));
    await ada.pushService.subscribePush(subscriptionOf("laptop"));
    await expect(ada.pushService.sendTestPush()).resolves.toEqual({ sent: 0 });
    expect(await t.stored()).toHaveLength(1);
    expect(logger.at("info").filter(({ message }) => message.includes("VAPID"))).toMatchObject([
      {
        message:
          "Nobody gets notifications: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT aren't set",
      },
    ]);
    expect(logger.at("warn")).toEqual([]);
  });

  it("are all there, or none of them", async () => {
    vi.stubEnv("VAPID_PUBLIC_KEY", "p");
    await expect(start(t.h().db, {})).rejects.toThrow(
      "pushService could not start: VAPID_PRIVATE_KEY and VAPID_SUBJECT are missing: VAPID_PUBLIC_KEY is set",
    );
    // Whoever sends in another way has no use for them
    const { app } = await start(t.h().db);
    await expect(app.as(person("ada")).pushService.sendTestPush()).resolves.toEqual({ sent: 0 });
  });

  it("are looked at as the server starts, and send after that", async () => {
    const { publicKey, privateKey } = webPush.generateVAPIDKeys();
    vi.stubEnv("VAPID_PUBLIC_KEY", publicKey);
    vi.stubEnv("VAPID_PRIVATE_KEY", "AAAA");
    vi.stubEnv("VAPID_SUBJECT", "mailto:push@example.com");
    await expect(start(t.h().db, {})).rejects.toThrow(
      "pushService could not start: The VAPID keys can't be used:",
    );
    vi.stubEnv("VAPID_PRIVATE_KEY", privateKey);
    const { app, logger } = await start(t.h().db, {});
    const asked = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null));
    await t.browserOf("ada", "laptop");
    // This browser's keys are made up, so nothing leaves the server, now or later
    await expect(app.as(person("ada")).pushService.sendTestPush()).resolves.toEqual({ sent: 0 });
    expect(asked).not.toHaveBeenCalled();
    expect(await t.stored()).toEqual([]);
    expect(logger.at("warn")).toEqual([]);
    expect(logger.at("info").at(-1)?.meta).toMatchObject({ sent: 0, failed: 0, forgotten: 1 });
  });

  /** The laptop, with keys that a push can be encrypted for. */
  const realBrowser = () => ({
    ...subscriptionOf("laptop"),
    keys: {
      p256dh: createECDH("prime256v1").generateKeys("base64url"),
      auth: Buffer.alloc(16, "a").toString("base64url"),
    },
  });

  /** What Google's push service says, to a browser that it knows too. */
  const gone = async () => await Promise.resolve(new Response(null, { status: 410 }));

  /** The waits between the pushes pass a hundred times faster, and nothing else. */
  function hurry(): void {
    const { setTimeout: wait } = globalThis;
    const faster = (run: () => void, ms = 0) => wait(run, ms > 2000 ? ms : ms / 100);
    vi.spyOn(globalThis, "setTimeout").mockImplementation(faster as typeof setTimeout);
  }

  /** A server with keys. */
  async function startWithKeys() {
    const { publicKey, privateKey } = webPush.generateVAPIDKeys();
    vi.stubEnv("VAPID_PUBLIC_KEY", publicKey);
    vi.stubEnv("VAPID_PRIVATE_KEY", privateKey);
    vi.stubEnv("VAPID_SUBJECT", "mailto:push@example.com");
    return await start(t.h().db, {});
  }

  /** A server with keys, and Ada's browser with real ones, which is as new as can be. */
  async function startWithNewBrowser() {
    const { app, logger } = await startWithKeys();
    const ada = app.as(person("ada"));
    await ada.pushService.subscribePush(realBrowser());
    return { app, logger, ada };
  }

  it("send with patience to a browser that has just been switched on, and nobody forgets it", async () => {
    const asked = vi
      .spyOn(globalThis, "fetch")
      .mockImplementationOnce(gone)
      .mockResolvedValueOnce(new Response(null))
      .mockImplementation(gone);
    hurry();
    const { logger, ada } = await startWithNewBrowser();
    await expect(ada.pushService.sendTestPush()).resolves.toEqual({ sent: 1 });
    expect(asked).toHaveBeenCalledTimes(2);
    await expect(ada.pushService.sendTestPush()).resolves.toEqual({ sent: 0 });
    expect(asked).toHaveBeenCalledTimes(6);
    expect(logger.at("warn")[0]?.meta).toMatchObject({
      failed: 1,
      forgotten: 0,
      reasons: { "The push service doesn't know the new browser yet": 1 },
    });
    expect(await t.stored()).toHaveLength(1);
  });

  it.each([
    ["the same person has no patience: once gone, it's forgotten", "ada", 1, 0],
    ["somebody else has patience, as with a new one", "bo", 4, 1],
  ])("send to a stored browser, and after a visit of %s", async (_what, who, pushes, left) => {
    const asked = vi.spyOn(globalThis, "fetch").mockImplementation(gone);
    hurry();
    const { endpoint, keys } = realBrowser();
    // As an earlier process left it
    await t.h().prisma.pushSubscription.create({ data: { userId: "ada", endpoint, ...keys } });
    const { app } = await startWithKeys();
    const { pushService } = app.as(person(who));
    await pushService.subscribePush({ endpoint, keys });
    await expect(pushService.sendTestPush()).resolves.toEqual({ sent: 0 });
    expect(asked).toHaveBeenCalledTimes(pushes);
    expect(await t.stored()).toHaveLength(left);
  });

  it("have no patience once the server closes: what waits goes out at once", async () => {
    const asked = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null));
    const { app } = await startWithNewBrowser();
    const began = performance.now();
    const sent = push.deliver(app.server, { to: "ada", title: "Bye", evenWhenOpen: true });
    await app.close();
    await expect(sent).resolves.toBe(1);
    expect(asked).toHaveBeenCalledOnce();
    expect(performance.now() - began).toBeLessThan(1500);
  });
});

describe("push.service", () => {
  it("is one in a server", async () => {
    const both = [
      qd.defineService(pushContract, push.service(pushContract, { transport: t.transport })),
      qd.defineService(plainContract, push.service(plainContract, { transport: t.transport })),
    ];
    await expect(
      createTestApp({ services: both, db: t.h().db, logger: captureLogger() }),
    ).rejects.toThrow("The server has another push service already");
  });

  it("may have more methods beside the kit's", async () => {
    const contract = defineContract("pushService", {
      methods: {
        ...contractHalf.contract(),
        quiet: mutation({ input: z.object({}), output: z.literal("shh") }),
      },
    });
    const service = qd.defineService(contract, {
      ...push.service(contract, { transport: t.transport }),
      methods: {
        ...push.handlers(contract),
        quiet: { access: "authenticated", handler: () => "shh" as const },
      },
    });
    const app = await createTestApp({ services: [service], db: t.h().db });
    t.end(() => app.close());
    const ada = app.as(person("ada")).pushService;
    await ada.subscribePush(subscriptionOf("laptop"));
    await expect(ada.quiet({})).resolves.toBe("shh");
    await expect(ada.sendTestPush()).resolves.toEqual({ sent: 1 });
  });

  it("starts what its methods need: they don't stand alone", () => {
    expect(() =>
      qd.defineService(plainContract, {
        model: "pushSubscription",
        methods: { ...push.handlers(plainContract) },
      }),
    ).toThrow(
      "the push kit's methods don't send on their own: spread push.service(contract) into the service",
    );
  });

  it("is made for its own contract", () => {
    const other = defineContract("otherService", {
      methods: { ...contractHalf.contract({ test: false }) },
    });
    expect(() => qd.defineService(other, push.service(plainContract) as never)).toThrow(
      "its push kit methods were made for another contract; pass otherService's own contract to push.service",
    );
  });

  it.each<[string, unknown, unknown, string]>([
    ["no contract", {}, undefined, "the first argument must be a contract from defineContract"],
    [
      "a contract without the kit",
      defineContract("noteService", { methods: {} }),
      undefined,
      "noteService has no methods of push.contract: spread ...push.contract() into its methods",
    ],
    [
      "a contract with the kit's method under another name",
      defineContract("noteService", {
        methods: { register: contractHalf.contract().subscribePush },
      }),
      undefined,
      "noteService has no methods of push.contract",
    ],
    [
      "an admin screen without an entity",
      defineContract("noteService", { methods: { ...contractHalf.contract({ admin: true }) } }),
      undefined,
      "noteService has an admin screen and no entity: give the contract entity: push.entity",
    ],
    ["options that are none", plainContract, "all", "options must be { model?, kinds?"],
    [
      "an unknown option",
      plainContract,
      { icons: "/a.png" },
      'options has an unknown key "icons"; the options are model, kinds',
    ],
    ["a model that is none", plainContract, { model: "" }, "model must be the name of a model"],
    ["a transport that is none", plainContract, { transport: {} }, "transport must be a function"],
    ["hosts that are addresses", plainContract, { hosts: ["https://a.example"] }, "hosts must be"],
    ["a host with a path", plainContract, { hosts: ["a.example/push"] }, "hosts must be"],
    ["a host with a port", plainContract, { hosts: ["a.example:8443"] }, "hosts must be"],
    ["every host", plainContract, { hosts: ["*."] }, "hosts must be"],
    ["an online check that is none", plainContract, { isUserOnline: true }, "isUserOnline must"],
    ["a word for a yes", plainContract, { evenWhenOpen: "yes" }, "evenWhenOpen must be true or"],
    ["an icon that is none", plainContract, { icon: 1 }, "icon must be an address, or null"],
    ["no length at all", plainContract, { maxBodyLength: 0 }, "maxBodyLength must be a number"],
    ["a test that is a text", plainContract, { testNotification: "Hi" }, "testNotification must"],
  ])("refuses %s", (_what, contract, options, said) => {
    expect(() => push.service(contract as typeof plainContract, options as never)).toThrow(said);
    expect(() => push.service(contract as typeof plainContract, options as never)).toThrow(
      /^push\.service: /u,
    );
  });
});
