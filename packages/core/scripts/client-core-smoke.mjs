// The React-free client entry where neither React nor TanStack Query can be
// loaded. dist-smoke.mjs runs it, in a process of its own, after
// `bun run build`; by hand:
//
//   node packages/core/scripts/client-core-smoke.mjs
//
// A module hook (`refuse-react.mjs`, imported first) refuses `react`,
// `react-dom` and every `@tanstack/` package for the whole process, to
// `import` and `require` alike, as if they were not installed: `./client/core`,
// or anything it loads at any time, importing one of them fails this script.
// With the hook on, it serves a few methods, a stream, a channel and an event
// with the built server (`./server`, which needs neither), then reaches them
// through `./client/core`: a query over a v5 socket with
// `createQuickdrawConnection`, `callData` and `callMethod`, and over HTTP with
// the `createServerCaller` it re-exports from `./utils`; then, through a live
// store (`liveStoreOf`), the stream's seed (`holdStream`), a held query
// (`holdQuery`), what comes back from a room for a message (`holdJoin`,
// `channelOf` and `onEvent`), a mutation (`mutationOf`), and an input that
// saves (`editsOf`). `whoIsHere` says who it is, and `pushOf` switches
// notifications on in a browser that is made up here. Its connection closed,
// the script must end by itself: the edit the mutation showed at once would
// wait 10 s for the server's own copy, and the switch for a service worker.

import "./refuse-react.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// The hook is on: both are installed here (./client's devDependencies).
await assert.rejects(import("react"), /refused react/);
await assert.rejects(import("@tanstack/react-query"), /refused @tanstack\/react-query/);

const packageDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const { name } = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));
const core = await import(`${name}/client/core`);
const root = await import(name);
const server = await import(`${name}/server`);

const text = {
  "~standard": {
    version: 1,
    vendor: "smoke",
    validate: (value) =>
      typeof value === "string" ? { value } : { issues: [{ message: "Expected a string" }] },
  },
};
const echo = root.defineContract("echoService", {
  methods: {
    say: root.query({ input: text, output: text }),
    enter: root.mutation({ input: text, output: text }),
  },
  streams: { news: { item: text, seed: 2, access: "public" } },
  channels: { shout: { payload: text, requires: { room: () => "cave" } } },
  events: { echoed: { payload: text } },
});
const anything = {
  "~standard": { version: 1, vendor: "smoke", validate: (value) => ({ value }) },
};
const notes = root.defineContract("noteService", {
  entity: anything,
  methods: { rename: root.mutation({ input: anything, output: "entity" }) },
});
const qd = server.initQuickdraw();
const echoService = qd.defineService(echo, {
  methods: {
    say: { access: "public", handler: ({ input }) => input.toUpperCase() },
    enter: {
      access: "public",
      handler: ({ input, ctx }) => {
        ctx.rooms.join(input);
        return input;
      },
    },
  },
  channels: {
    shout: (payload) => {
      app.rooms.emit("cave", echo, "echoed", payload.toUpperCase());
    },
  },
});
const noteService = qd.defineService(notes, {
  project: { entity: { keys: ["id", "title"] } },
  methods: {
    rename: { access: "public", handler: ({ input }) => ({ ...input, body: "not projected" }) },
  },
});
const pushes = root.defineContract("pushService", { methods: { ...root.push.contract() } });
const browsers = [];
const pushService = qd.defineService(pushes, {
  methods: {
    subscribePush: {
      access: "authenticated",
      handler: ({ input }) => {
        browsers.push(input.endpoint);
        return { success: true };
      },
    },
    unsubscribePush: { access: "authenticated", handler: () => ({ success: true }) },
    sendTestPush: { access: "authenticated", handler: () => ({ sent: browsers.length }) },
  },
});
const quiet = { debug() {}, info() {}, warn() {}, error() {}, child: () => quiet };
const app = server.createServer({
  services: [echoService, noteService, pushService],
  // Whoever says who they are: a channel takes no message from an anonymous socket.
  auth: { authenticate: ({ auth }) => (auth.user === undefined ? null : { userId: auth.user }) },
  logger: quiet,
});
await new Promise((listening) => {
  app.httpServer.listen(0, "127.0.0.1", listening);
});
const url = `http://127.0.0.1:${app.httpServer.address().port}`;
for (const item of ["first", "second", "third"]) {
  app.stream(echo, "news").push(item);
}
try {
  const connection = core.createQuickdrawConnection({
    url,
    auth: { user: "ada" },
    transports: ["websocket"],
  });
  const live = core.liveStoreOf(connection);
  const here = core.whoIsHere(connection);
  assert.equal(here.current().is, "connecting");
  // Never let go of: its timer must not keep the script alive
  const known = new Promise((resolve) => {
    here.subscribe(({ is, userId }) => {
      if (is === "signed in") {
        resolve(userId);
      }
    });
  });
  connection.open();
  try {
    assert.equal(await known, "ada");
    assert.equal(
      await core.callData(connection, { service: "echoService", method: "say", input: "core" }),
      "CORE",
    );
    assert.equal(
      await core.callMethod(connection, { contract: echo, method: "say", input: "typed" }),
      "TYPED",
    );
    const seed = await new Promise((resolve, reject) => {
      const news = core.holdStream(live, { contract: echo, stream: "news" }, (feed) => {
        if (feed.error !== null) {
          news.release();
          reject(feed.error);
        } else if (!feed.isLoading) {
          news.release();
          resolve(feed.items);
        }
      });
    });
    assert.deepEqual(seed, ["second", "third"]);
    const held = await new Promise((resolve) => {
      const said = core.holdQuery(live, { contract: echo, method: "say", input: "held" }, (say) => {
        if (say.data !== undefined) {
          said.release();
          resolve(say.data);
        }
      });
    });
    assert.equal(held, "HELD");
    const shout = core.channelOf(live, { contract: echo, channel: "shout" });
    const echoed = await new Promise((resolve) => {
      core.onEvent(live, { contract: echo, event: "echoed" }, resolve);
      // Neither is let go of: the script must end all the same.
      core.holdJoin(live, { contract: echo, method: "enter", input: "cave" }, ({ isJoined }) => {
        if (isJoined) {
          shout.send("hello");
        }
      });
    });
    assert.equal(echoed, "HELLO");
    const rename = core.mutationOf(live, { contract: notes, method: "rename" });
    assert.deepEqual(await rename.mutateAsync({ id: "n1", title: "Renamed" }), {
      id: "n1",
      title: "Renamed",
    });
    const edits = core.editsOf(live, { contract: notes, method: "rename" });
    const title = () => edits.current().of({ id: "n1", title: "Renamed" }).text("title");
    await new Promise((resolve) => {
      const stop = edits.subscribe(({ is }) => {
        if (is === "saved") {
          stop();
          resolve();
        }
      });
      title().onType("Typed");
      assert.equal(title().value, "Typed");
      title().onEnter();
    });
    const switchOf = () => core.pushOf(connection, { contract: pushes, key: "BL3-_w" });
    assert.equal(switchOf().current().support, "no_browser_support");
    const endpoint = "https://fcm.googleapis.com/fcm/send/smoke";
    const subscription = {
      endpoint,
      toJSON: () => ({ endpoint, keys: { p256dh: "k", auth: "a" } }),
    };
    const registration = {
      pushManager: { getSubscription: async () => null, subscribe: async () => subscription },
    };
    Object.defineProperty(navigator, "serviceWorker", {
      value: {
        ready: Promise.resolve(registration),
        register: async () => registration,
        getRegistration: async () => registration,
      },
    });
    Object.assign(globalThis, {
      PushManager: {},
      Notification: { permission: "granted", requestPermission: async () => "granted" },
    });
    const bell = switchOf();
    assert.equal(await bell.turn(), undefined);
    assert.equal(bell.current().toggle.on, true);
    assert.deepEqual(browsers, [endpoint]);
    assert.equal(await bell.test(), "Test notification sent.");
  } finally {
    connection.close();
  }
  const caller = core.createServerCaller({ echo }, { url });
  assert.equal(await caller.echo.say.call("http"), "HTTP");
} finally {
  await app.close();
}
const closedAt = performance.now();
process.once("exit", () => {
  assert.ok(performance.now() - closedAt < 5000, "the script ran on after its connection closed");
});
console.log(
  `ok ${name}/client/core calls a built server over a v5 socket and over HTTP, holds its stream, a query and a room, sends a mutation, saves an input in a live store and switches notifications on, with React and TanStack Query refused`,
);
