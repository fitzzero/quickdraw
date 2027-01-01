// The push kit on a real server and a test database: a person's browsers, and
// what is sent to them. What a browser's push service would get is kept by a
// transport of the test's own (`__tests__/fixture.ts`). How a push leaves the
// server is in `transport.test.ts`, and what a server says that can't send in
// `start.test.ts`.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { isPushServiceUrl, type ErrorCode } from "../../../index";
import { describeAccessMatrix } from "../../../testing";
import { deferred } from "../../__tests__/fixtures";
import { push, type PushMessage } from "../../index";
import {
  addressOf,
  person,
  pushTests,
  refusal,
  subscriptionOf,
  tellContract,
} from "./__tests__/fixture";

const t = pushTests();

const message: PushMessage = { to: "ada", title: "Ada & Bo", body: "Bo: Coming?" };

/** What a refused call rejects with. */
const withCode = (code: ErrorCode): unknown => expect.objectContaining({ code });

describe("a person's browsers", () => {
  it("are kept by their address: one that asks again has one row, with its new keys", async () => {
    const { app } = await t.start();
    const ada = app.as(person("ada"));
    await expect(ada.pushService.subscribePush(subscriptionOf("laptop"))).resolves.toEqual({
      success: true,
    });
    const [first] = await t.h().prisma.pushSubscription.findMany();
    expect(first).toMatchObject({ userId: "ada", ...subscriptionOf("laptop").keys });
    await ada.pushService.subscribePush({
      endpoint: addressOf("laptop"),
      keys: { p256dh: "renewed", auth: "renewed" },
    });
    expect(await t.h().prisma.pushSubscription.findMany()).toMatchObject([
      { id: first?.id, userId: "ada", p256dh: "renewed", auth: "renewed" },
    ]);
  });

  it("go to whoever is signed in there now", async () => {
    const { app } = await t.start();
    await app.as(person("ada")).pushService.subscribePush(subscriptionOf("shared"));
    await app.as(person("bo")).pushService.subscribePush(subscriptionOf("shared"));
    expect(await t.h().prisma.pushSubscription.findMany()).toMatchObject([{ userId: "bo" }]);
  });

  it("are taken back by the person alone", async () => {
    const { app } = await t.start();
    await t.browserOf("ada", "laptop");
    await t.browserOf("ada", "phone");
    const endpoint = addressOf("laptop");
    await app.as(person("bo")).pushService.unsubscribePush({ endpoint });
    expect(await t.stored()).toEqual([addressOf("laptop"), addressOf("phone")]);
    await app.as(person("ada")).pushService.unsubscribePush({ endpoint });
    expect(await t.stored()).toEqual([addressOf("phone")]);
  });

  it("are fifty at most: one more takes the place of the oldest", async () => {
    const { app } = await t.start();
    for (let n = 10; n < 60; n += 1) {
      await t.h().prisma.pushSubscription.create({
        data: { id: `id-${n}`, userId: "ada", endpoint: addressOf(`${n}`), p256dh: "p", auth: "a" },
      });
    }
    await t.browserOf("bo", "phone");
    await app.as(person("ada")).pushService.subscribePush(subscriptionOf("new"));
    const left = await t.stored();
    expect(left).toHaveLength(51);
    expect(left).not.toContain(addressOf("10"));
    expect(left).toEqual(expect.arrayContaining(["11", "59", "new", "phone"].map(addressOf)));
    // The same one again is no more
    await app.as(person("ada")).pushService.subscribePush(subscriptionOf("11"));
    expect(await t.stored()).toEqual(left);
  });

  it.each([
    "http://fcm.googleapis.com/fcm/send/abc",
    "https://fcm.googleapis.com:8443/fcm/send/abc",
    "https://fcm.googleapis.com.example.com/abc",
    "https://fcm.googleapis.com@evil.example.com/abc",
    "https://evil.example.com/abc",
    "https://127.0.0.1/abc",
    "http://169.254.169.254/latest/meta-data",
  ])("have the address of a browser's push service, and never %s", async (endpoint) => {
    const { app, logger } = await t.start();
    await expect(
      app.as(person("ada")).pushService.subscribePush({ ...subscriptionOf("x"), endpoint }),
    ).rejects.toMatchObject({
      code: "VALIDATION",
      data: { issues: [{ path: ["endpoint"] }] },
    });
    expect(await t.stored()).toEqual([]);
    // The host, so somebody can add it. The rest is the browser's secret
    const [said] = logger.at("warn");
    expect(said?.message).toContain("its push service isn't a known one");
    expect(said?.meta).toEqual({ category: "quickdraw.push", host: new URL(endpoint).host });
  });

  it("may have another address when the app says so", async () => {
    const { app } = await t.start({ hosts: ["*.example.org"] });
    const endpoint = "https://push.example.org/1";
    expect(isPushServiceUrl(endpoint)).toBe(false);
    const ada = app.as(person("ada"));
    await ada.pushService.subscribePush({ ...subscriptionOf("x"), endpoint });
    await expect(ada.pushService.sendTestPush()).resolves.toEqual({ sent: 1 });
  });
});

describe("a test notification", () => {
  it("goes to each of one's own browsers, though one has the app open", async () => {
    const { app } = await t.start();
    await t.browserOf("ada", "laptop");
    await t.browserOf("ada", "phone");
    await t.browserOf("bo", "phone-of-bo");
    const { call } = await app.connect(person("ada"));
    await expect(call.pushService.sendTestPush({})).resolves.toEqual({ sent: 2 });
    expect(t.sent.map(({ endpoint }) => endpoint).sort()).toEqual([
      addressOf("laptop"),
      addressOf("phone"),
    ]);
    expect(t.sent[0]?.payload).toEqual({
      title: "Test notification",
      body: "Notifications work on this device.",
      url: "/",
      tag: "test-push",
    });
  });

  it("says what the app wants it to say", async () => {
    const { app } = await t.start({ testNotification: { body: "It works.", url: "/account" } });
    await t.browserOf("ada", "laptop");
    await app.as(person("ada")).pushService.sendTestPush();
    expect(t.sent[0]?.payload).toMatchObject({
      title: "Test notification",
      body: "It works.",
      url: "/account",
    });
  });

  it("says how many took it", async () => {
    const { app } = await t.start();
    await expect(app.as(person("ada")).pushService.sendTestPush()).resolves.toEqual({ sent: 0 });
    await t.browserOf("ada", "laptop");
    await t.browserOf("ada", "phone");
    t.answers.set(addressOf("phone"), () => {
      throw refusal(503);
    });
    await expect(app.as(person("ada")).pushService.sendTestPush()).resolves.toEqual({ sent: 1 });
  });
});

describe("push.send", () => {
  it("goes to each browser of whoever is away, and to nobody who has the app open", async () => {
    const { app } = await t.start();
    await t.browserOf("ada", "laptop");
    await t.browserOf("ada", "phone");
    await t.browserOf("bo", "phone-of-bo");
    await app.connect(person("bo"));
    await app.as(null).tellService.tell({ ...message, to: ["ada", "bo", "ada", "cy"] });
    await vi.waitFor(() => {
      expect(t.sent).toHaveLength(2);
    });
    await expect(
      push.deliver(app.server, { ...message, to: ["bo"], evenWhenOpen: true }),
    ).resolves.toBe(1);
    expect(t.sent.map(({ endpoint }) => endpoint).sort()).toEqual([
      addressOf("laptop"),
      addressOf("phone"),
      addressOf("phone-of-bo"),
    ]);
  });

  it("brings a browser what its service worker shows", async () => {
    const { app } = await t.start();
    await t.browserOf("ada", "laptop");
    await push.deliver(app.server, { to: "ada", title: "Hello" });
    await push.deliver(app.server, {
      ...message,
      url: "/chats/1",
      tag: "chat-1",
      icon: null,
      badge: "/sign.png",
    });
    expect(t.sent).toEqual([
      { ...subscriptionOf("laptop"), payload: { title: "Hello", url: "/" } },
      {
        ...subscriptionOf("laptop"),
        payload: {
          title: "Ada & Bo",
          body: "Bo: Coming?",
          url: "/chats/1",
          tag: "chat-1",
          icon: null,
          badge: "/sign.png",
        },
      },
    ]);
  });

  it("has the pictures of its service, unless a message has its own", async () => {
    const { app } = await t.start({ icon: "/logo.png", badge: null });
    await t.browserOf("ada", "laptop");
    await push.deliver(app.server, message);
    await push.deliver(app.server, { ...message, icon: "/bo.png" });
    expect(t.sent.map(({ payload: { icon, badge } }) => [icon, badge])).toEqual([
      ["/logo.png", null],
      ["/bo.png", null],
    ]);
  });

  it.each<[string, string, string]>([
    ["a text of 140 characters stays", "x".repeat(140), "x".repeat(140)],
    ["a longer one ends in …", "x".repeat(141), `${"x".repeat(139)}…`],
    ["an endless one too", "x".repeat(1_000_000), `${"x".repeat(139)}…`],
    ["140 emoji are 140 characters", "🎉".repeat(140), "🎉".repeat(140)],
    ["no emoji is cut in two", "🎉".repeat(200), `${"🎉".repeat(139)}…`],
    ["nor one behind a letter", `a${"🎉".repeat(200)}`, `a${"🎉".repeat(138)}…`],
  ])("%s", async (_what, text, shown) => {
    const { app } = await t.start();
    await t.browserOf("ada", "laptop");
    await push.deliver(app.server, { to: "ada", title: text, body: text });
    expect(t.sent[0]?.payload).toMatchObject({ title: shown, body: shown });
  });

  it("cuts where the service says", async () => {
    const { app } = await t.start({ maxBodyLength: 5 });
    await t.browserOf("ada", "laptop");
    await push.deliver(app.server, { to: "ada", title: "Hello", body: "Hello!" });
    expect(t.sent[0]?.payload).toMatchObject({ title: "Hello", body: "Hell…" });
  });

  it("asks the app who has it open, when the app knows better", async () => {
    const { app } = await t.start({ isUserOnline: (id) => id === "ada" });
    await t.browserOf("ada", "laptop");
    await t.browserOf("bo", "phone");
    await app.connect(person("bo"));
    await expect(push.deliver(app.server, { ...message, to: ["ada", "bo"] })).resolves.toBe(1);
    expect(t.sent[0]?.endpoint).toBe(addressOf("phone"));
  });

  it("tells those nobody knows about, and says so once", async () => {
    const { app, logger } = await t.start({
      isUserOnline: (id) =>
        id === "cy" ? Promise.resolve(true) : Promise.reject(new Error("no answer")),
    });
    await t.browserOf("ada", "laptop");
    await t.browserOf("bo", "phone");
    await t.browserOf("cy", "tablet");
    await expect(push.deliver(app.server, { ...message, to: ["ada", "bo", "cy"] })).resolves.toBe(
      2,
    );
    expect(logger.at("warn")).toHaveLength(1);
    expect(logger.at("warn")[0]?.meta).toMatchObject({ error: "no answer" });
  });

  it("goes to everybody when the service says so, unless a message says otherwise", async () => {
    const { app } = await t.start({ evenWhenOpen: true });
    await t.browserOf("ada", "laptop");
    await app.connect(person("ada"));
    await expect(push.deliver(app.server, message)).resolves.toBe(1);
    await expect(push.deliver(app.server, { ...message, evenWhenOpen: false })).resolves.toBe(0);
  });

  it("asks nothing and sends nothing when it is for nobody", async () => {
    const { app } = await t.start();
    const read = vi.spyOn(t.h().db.pushSubscription, "findMany");
    await expect(push.deliver(app.server, { ...message, to: [] })).resolves.toBe(0);
    await app.connect(person("ada"));
    await expect(push.deliver(app.server, message)).resolves.toBe(0);
    expect(read).not.toHaveBeenCalled();
  });

  it("reads five hundred people at once, and no more", async () => {
    const { app } = await t.start();
    await t.browserOf("ada", "laptop");
    await t.browserOf("bo", "phone");
    const read = vi.spyOn(t.h().db.pushSubscription, "findMany");
    const others = Array.from({ length: 1_100 }, (_, n) => `nobody-${n}`);
    await expect(
      push.deliver(app.server, { ...message, to: ["ada", ...others, "bo"] }),
    ).resolves.toBe(2);
    expect(read.mock.calls.map(([asked]) => asked?.take)).toEqual([25_000, 25_000, 5_100]);
  });

  it("sends to twenty at a time", async () => {
    const { app } = await t.start({
      transport: async () => {
        under += 1;
        most = Math.max(most, under);
        await new Promise((resolve) => {
          setTimeout(resolve, 2);
        });
        under -= 1;
      },
    });
    let under = 0;
    let most = 0;
    for (let n = 0; n < 45; n += 1) {
      await t.browserOf("ada", `${n}`);
    }
    await expect(push.deliver(app.server, message)).resolves.toBe(45);
    expect(most).toBe(20);
  });
});

describe("a browser that takes no more", () => {
  it.each([404, 410])("is forgotten when its push service answers %d", async (status) => {
    const { app, logger } = await t.start();
    await t.browserOf("ada", "gone");
    await t.browserOf("ada", "phone");
    t.answers.set(addressOf("gone"), () => {
      throw refusal(status);
    });
    await expect(push.deliver(app.server, message)).resolves.toBe(1);
    expect(await t.stored()).toEqual([addressOf("phone")]);
    expect(logger.at("warn")).toEqual([]);
    expect(logger.at("info").at(-1)).toMatchObject({
      message: "Browsers that take no notifications any more are forgotten",
      meta: { sent: 1, forgotten: 1, failed: 0, reasons: { [status]: 1 } },
    });
  });

  it("stays when something else went wrong, and the log says what, once", async () => {
    const { app, logger } = await t.start();
    for (const [name, error] of [
      ["busy", refusal(503)],
      ["late", new DOMException("The operation was aborted due to timeout", "TimeoutError")],
      ["nowhere", new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } })],
      ["odd", "no error at all"],
      ["odder", null],
    ] as const) {
      await t.browserOf("ada", name);
      t.answers.set(addressOf(name), () => Promise.reject(error as Error));
    }
    await t.browserOf("ada", "phone");
    await expect(push.deliver(app.server, message)).resolves.toBe(1);
    expect(await t.stored()).toHaveLength(6);
    expect(logger.at("warn")).toEqual([
      {
        level: "warn",
        message: "Some notifications didn't arrive",
        meta: {
          category: "quickdraw.push",
          sent: 1,
          failed: 5,
          forgotten: 0,
          reasons: {
            503: 1,
            "The operation was aborted due to timeout": 1,
            ECONNREFUSED: 1,
            "no error at all": 1,
            null: 1,
          },
        },
      },
    ]);
  });

  it("is forgotten, and never asked, when its address is no push service's", async () => {
    const { app, logger } = await t.start();
    await t.browserOf("ada", "old", "https://evil.example.com/1?secret");
    await t.browserOf("ada", "phone");
    await expect(push.deliver(app.server, message)).resolves.toBe(1);
    expect(t.sent.map(({ endpoint }) => endpoint)).toEqual([addressOf("phone")]);
    expect(await t.stored()).toEqual([addressOf("phone")]);
    expect(logger.at("info").at(-1)?.meta).toMatchObject({
      reasons: { "no push service: evil.example.com": 1 },
    });
    expect(JSON.stringify(logger.entries)).not.toContain("secret");
  });

  it("is a write that an admin screen sees, long after the reply", async () => {
    const { app } = await t.start();
    const { id } = await t.browserOf("ada", "gone");
    const gone = deferred<never>();
    t.answers.set(addressOf("gone"), () => gone.promise);
    const { socket } = await app.connect(person("bo", { serviceAccess: { pushService: "Admin" } }));
    await socket.emitWithAck("qd:sub", { s: "pushService", ids: [id] });
    await app.as(null).tellService.tell(message);
    gone.reject(refusal(410));
    await app.frames.waitFor({ event: "qd:e", userId: "bo" });
    expect(await t.stored()).toEqual([]);
  });
});

describe("where a push is sent from", () => {
  beforeEach(async () => {
    await t.browserOf("ada", "laptop");
  });

  it("is a handler, a server, its dispatcher, qd, or what qd.run gives", async () => {
    const { app } = await t.start();
    const { server } = app;
    await expect(push.deliver(server, message)).resolves.toBe(1);
    await expect(push.deliver(server.dispatcher, message)).resolves.toBe(1);
    await expect(server.dispatcher.run((ctx) => push.deliver(ctx, message))).resolves.toBe(1);
    const { qd } = await import("./__tests__/fixture");
    await expect(push.deliver(qd, message)).resolves.toBe(1);
    await expect(qd.run(async (ctx) => await push.deliver(ctx, message))).resolves.toBe(1);
  });

  it("is another service's start, which may come before the kit's", async () => {
    await t.start({}, message);
    await vi.waitFor(() => {
      expect(t.sent).toHaveLength(1);
    });
  });

  it("is a transaction, which doesn't wait for it, and can't take it back", async () => {
    const { app, logger } = await t.start();
    await expect(app.as(null).tellService.regret(message)).rejects.toEqual(withCode("INTERNAL"));
    await vi.waitFor(() => {
      expect(t.sent).toHaveLength(1);
    });
    expect(logger.at("warn")).toEqual([]);
  });

  it("is a server: a process without one sends nothing, and says so to whoever wants to know", async () => {
    const { qd, pushContract } = await import("./__tests__/fixture");
    const { captureLogger } = await import("../../__tests__/fixtures");
    const service = qd.defineService(
      pushContract,
      push.service(pushContract, { transport: t.transport }),
    );
    const logger = captureLogger();
    const dispatcher = qd.createDispatcher({ services: [service], db: t.h().db, logger });
    await expect(push.deliver(dispatcher, message)).resolves.toBe(0);
    expect(logger.at("debug").map((entry) => entry.message)).toContain(
      "Only a server sends notifications, and this process has none",
    );
    // Its methods answer all the same
    const ada = dispatcher.caller(person("ada"));
    await ada.pushService.subscribePush(subscriptionOf("phone"));
    await expect(ada.pushService.sendTestPush()).resolves.toEqual({ sent: 0 });
    expect(await t.stored()).toHaveLength(2);
  });

  it.each<[string, unknown, string]>([
    ["nothing", undefined, "push.send: the first argument must be"],
    ["something else", { log: console }, "push.send: the first argument must be"],
  ])("is never %s", (_what, from, said) => {
    expect(() => {
      push.send(from as never, message);
    }).toThrow(said);
  });

  it("is a server with a push service", async () => {
    const { qd } = await import("./__tests__/fixture");
    const tell = qd.defineService(tellContract, {
      methods: {
        tell: { access: "public", handler: () => null },
        regret: { access: "public", handler: () => null },
      },
    });
    const dispatcher = qd.createDispatcher({ services: [tell], db: t.h().db });
    const said = "no service here is a push service. Add yours to the server's services";
    expect(() => {
      push.send(dispatcher, message);
    }).toThrow(`push.send: ${said}`);
    await expect(push.deliver(dispatcher, message)).rejects.toThrow(`push.deliver: ${said}`);
  });

  it.each<[string, object, string]>([
    ["nobody", { to: undefined }, "to must be a user's id, or a list of them"],
    ["somebody without an id", { to: ["ada", null] }, "to must be a user's id"],
    ["no title", { title: undefined }, "title must be a text"],
  ])("has a message: not one with %s", async (_what, part, said) => {
    const { app } = await t.start();
    expect(() => {
      push.send(app.server, { ...message, ...part });
    }).toThrow(`push.send: ${said}`);
    await expect(push.deliver(app.server, { ...message, ...part })).rejects.toThrow(said);
  });

  it("hears in the log of what fails as a whole", async () => {
    const { app, logger } = await t.start();
    vi.spyOn(t.h().db.pushSubscription, "findMany").mockRejectedValueOnce(new Error("no table"));
    push.send(app.server, message);
    await vi.waitFor(() => {
      expect(logger.at("error")).toMatchObject([
        { message: "Sending notifications failed", meta: { error: { message: "no table" } } },
      ]);
    });
  });
});

describe("a server that closes", () => {
  it("waits for what is on its way, and then for what its last calls send", async () => {
    const { app, logger } = await t.start();
    await t.browserOf("ada", "slow");
    await t.browserOf("bo", "phone");
    const slow = deferred<never>();
    t.answers.set(addressOf("slow"), () => slow.promise);
    push.send(app.server, message);
    let isClosed = false;
    const closed = app.close().then(() => {
      isClosed = true;
    });
    // Its services have been told to end by now
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    push.send(app.server, { ...message, to: "bo" });
    expect(isClosed).toBe(false);
    slow.reject(refusal(410));
    await closed;
    // Both are done: the one that is gone is forgotten
    expect(await t.stored()).toEqual([addressOf("phone")]);
    expect(t.sent.map(({ endpoint }) => endpoint)).toEqual([addressOf("phone")]);
    expect(logger.at("error")).toEqual([]);
  });
});

describe("who may call", () => {
  it("is a person, for their own browsers, and an admin for all, but never an agent", async () => {
    const { app } = await t.start();
    const { id } = await t.browserOf("cy", "tablet");
    const admin = { serviceAccess: { pushService: "Admin" } } as const;
    const own = ["ada", "admin"];
    const fresh = async () => ({ id: (await t.browserOf("cy", crypto.randomUUID())).id });
    await describeAccessMatrix(app, {
      service: app.server.dispatcher.registry.services.get("pushService") as never,
      principals: {
        ada: person("ada"),
        admin: person("bo", admin),
        agent: person("ada", { kind: "agent" }),
        agentAdmin: person("bo", { kind: "agent", ...admin }),
        nobodyKnows: { userId: "ada" },
      },
      cases: [
        { method: "subscribePush", input: subscriptionOf("laptop"), allow: own },
        { method: "unsubscribePush", input: { endpoint: addressOf("laptop") }, allow: own },
        { method: "sendTestPush", input: {}, allow: own },
        { method: "adminList", input: {}, allow: ["admin"] },
        { method: "adminGet", input: { id }, allow: ["admin"] },
        { method: "adminMeta", input: {}, allow: ["admin"] },
        { method: "adminSubscribers", input: { id }, allow: ["admin"] },
        { method: "adminReemit", input: { id }, allow: ["admin"] },
        { method: "adminDelete", input: fresh, allow: ["admin"] },
      ] as never,
    });
  });

  it("is another kind of principal when the app says so", async () => {
    const { app } = await t.start({ kinds: ["member"] } as never);
    await app.as(person("ada", { kind: "member" })).pushService.subscribePush(subscriptionOf("x"));
    await expect(
      app.as(person("ada")).pushService.subscribePush(subscriptionOf("x")),
    ).rejects.toEqual(withCode("FORBIDDEN"));
  });

  it("sees on an admin screen what is stored, and can only delete it", async () => {
    const { app } = await t.start({ displayName: "Browsers" });
    await t.browserOf("ada", "laptop");
    const { id } = await t.browserOf("bo", "phone");
    const admin = app.as(person("cy", { serviceAccess: { pushService: "Admin" } })).pushService;
    const meta = await admin.adminMeta();
    expect(meta.displayName).toBe("Browsers");
    expect(meta.fields.filter(({ editable }) => editable)).toEqual([]);
    const page = await admin.adminList({
      filter: { userId: "bo" },
      sort: { field: "createdAt", direction: "desc" },
    });
    expect(page).toMatchObject({ total: 1, items: [{ id, endpoint: addressOf("phone") }] });
    await admin.adminDelete({ id });
    expect(await t.stored()).toEqual([addressOf("laptop")]);
  });
});
