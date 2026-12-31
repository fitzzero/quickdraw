// A sign-in that an app leaves to quickdraw (`managedSignIn.ts`), on a
// database: a browser goes all the way through it, but for Google, Discord and
// GitHub, which are made up here. The rules about who somebody is are in
// `../auth/users.test.ts`. What `start` and `startMcp` make of it, in a
// process of their own, is in `start.test.ts` and `mcp.test.ts`.

import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { PrismaClient } from "../../../test/prisma/generated/client";
import * as generated from "../../../test/prisma/generated/client";
import { defineContract, query } from "../../index";
import type { Tracked } from "../../prisma";
import { withoutModel, withSchemaText } from "../../prisma/__tests__/withSchemaText";
import { openDatabase } from "../../prisma/postgres";
import { createRecordingSink, testServer } from "../../testing";
import { connectV5, type ClientSocket } from "../../testing/socket";
import { people } from "../auth/__tests__/people";
import {
  createMemorySessionStore,
  guest,
  issueSession,
  withFreeName,
  type AuthProfile,
} from "../auth";
import {
  consent,
  cookiesSet,
  cookieValue,
  get,
  locationOf,
  post,
  start,
} from "../auth/routes/__tests__/harness";
import { isEncrypted } from "../utils/encryption";
import { initQuickdraw, type Principal } from "../index";
import type { AnyDefined, AppDatabase } from "./app";
import { defineApp, type AppDefinition, type SignIn } from "./index";
import { resolveSignIn } from "./managedSignIn";
import { Refusal } from "./refusal";

type Types = { db: Tracked<PrismaClient> };

const at = people();

const about = defineContract("aboutService", {
  methods: {
    me: query({ input: z.object({}), output: z.unknown() }),
    manage: query({ input: z.object({}), output: z.literal(true) }),
  },
});
const other = defineContract("otherService", {
  methods: { all: query({ input: z.object({}), output: z.literal(true) }) },
});

const qd = initQuickdraw<Types>();
const services = [
  qd.defineService(about, {
    methods: {
      me: { access: "authenticated", handler: ({ ctx }) => ctx.principal },
      manage: { access: { service: "Admin" }, handler: () => true },
    },
  }),
  qd.defineService(other, { methods: { all: { access: "public", handler: () => true } } }),
] as const;

/** Clients that nobody may look at: those of an app whose `DATABASE_URL` isn't there yet. */
const closed = new Proxy(
  {},
  {
    get: () => {
      throw new Error("somebody looked at a client before the app was started");
    },
  },
);
const database = {
  db: closed as Types["db"],
  prisma: closed as PrismaClient,
  close: () => Promise.resolve(),
};

type Definition = AppDefinition<Types, typeof services, typeof database>;

const WEB = "http://localhost:3000";

/** What this process may have set, unless a test sets it. */
const SETTINGS = [
  "ADMIN_EMAILS",
  "API_URL",
  "COOKIE_DOMAIN",
  "ENABLE_DEV_CREDENTIALS",
  "ENABLE_MOCK_OAUTH",
  "ENCRYPTION_KEY",
  "EXTRA_ALLOWED_ORIGINS",
  "GITHUB_CLIENT_ID",
  "GITHUB_CLIENT_SECRET",
  "JWT_SECRET",
  "PORT",
  "TRUST_PROXY",
];

const ends: (() => unknown)[] = [];

beforeEach(() => {
  for (const name of SETTINGS) {
    vi.stubEnv(name, undefined);
  }
  vi.stubEnv("CLIENT_URL", WEB);
  vi.stubEnv("SERVICE_DEFAULT_ACCESS", "aboutService:Read");
  for (const name of ["GOOGLE", "DISCORD"]) {
    vi.stubEnv(`${name}_CLIENT_ID`, "id");
    vi.stubEnv(`${name}_CLIENT_SECRET`, "secret");
  }
});

afterEach(async () => {
  for (const end of ends.splice(0).reverse()) {
    await end();
  }
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The database of a test, in the place of the app's own. */
const ofTest = () => ({ db: at.h().db, prisma: at.h().prisma, close: database.close });

const appWith = (signIn: Definition["signIn"]) =>
  defineApp(qd, { name: "acme", database, services, signIn });

/** A port that was free a moment ago: the demo asks this very server, by its settings. */
async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => {
    probe.listen(0, "127.0.0.1", resolve);
  });
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => {
    probe.close(resolve);
  });
  return port;
}

/** Builds an app with this sign-in over the test's database, and listens with it. */
async function served(signIn: Definition["signIn"]) {
  const port = await freePort();
  vi.stubEnv("BACKEND_PORT", String(port));
  const app = await appWith(signIn).build({ database: ofTest(), logger: at.logger() });
  ends.push(() => app.close());
  await new Promise<void>((resolve) => {
    app.server.httpServer.listen(port, resolve);
  });
  return { ...app, url: `http://localhost:${port}` };
}

/** Somebody as a provider knows them. */
interface Somebody {
  readonly id: string;
  readonly email: string;
  readonly isVerified: boolean;
  readonly name?: string;
}

const HOSTS: Readonly<Record<string, (who: Somebody) => unknown>> = {
  "www.googleapis.com": ({ id, email, isVerified, name }) => ({
    id,
    email,
    name: name ?? "",
    picture: "https://example.com/picture.png",
    verified_email: isVerified,
  }),
  "discord.com": ({ id, email, isVerified, name }) => ({
    id,
    username: name ?? "",
    email,
    verified: isVerified,
  }),
};

/** Google and Discord, as far as a sign-in asks them. The code that they give says who it is. */
function openProviders(): void {
  const { fetch: ask } = globalThis;
  vi.stubGlobal("fetch", async (address: string | URL, init: RequestInit = {}) => {
    const { hostname } = new URL(address);
    if (hostname === "localhost" || hostname === "127.0.0.1") {
      return await ask(address, init);
    }
    if (init.method === "POST") {
      const code = (init.body as URLSearchParams).get("code");
      return Response.json({ access_token: code, refresh_token: "again", token_type: "Bearer" });
    }
    const token = new Headers(init.headers).get("authorization")?.replace("Bearer ", "") ?? "";
    const who = JSON.parse(Buffer.from(token, "base64url").toString()) as Somebody;
    return Response.json(HOSTS[hostname]?.(who));
  });
}

/** Where the browser is after a sign-in, and the session that it has then. */
function landing(callback: Response) {
  const session = cookiesSet(callback).get("session")?.value;
  return { lands: locationOf(callback).replace(WEB, ""), session: session ?? "" };
}

/** Goes to a provider and comes back as `who`. */
async function signInAt(url: string, provider: "google" | "discord", who: Somebody) {
  const started = await get(`${url}/auth/${provider}/start?returnTo=${WEB}`);
  const state = new URL(locationOf(started)).searchParams.get("state") ?? "";
  const code = Buffer.from(JSON.stringify(who)).toString("base64url");
  const back = `${url}/auth/${provider}/callback?${new URLSearchParams({ code, state })}`;
  return landing(await get(back, `qd_oauth=${cookieValue(started, "qd_oauth")}`));
}

/** Takes one of the users that the demo shows. */
async function signInAsDemo(url: string, email: string) {
  const started = await start(url, WEB);
  return landing(await get((await consent(started, email)).href, started.stateCookie));
}

/** Calls a method as the page of a session does. */
async function call(url: string, session: string, method: string): Promise<unknown> {
  const headers = { origin: WEB };
  const reply = await post(`${url}/qd/aboutService/${method}`, {
    cookie: `session=${session}`,
    body: {},
    headers,
  });
  const { d, e } = (await reply.json()) as { d?: unknown; e?: { code: string } };
  return e?.code ?? d;
}

async function connect(url: string, auth: Record<string, unknown>): Promise<ClientSocket> {
  const { socket } = await connectV5(url, auth, 5000);
  ends.push(() => socket.disconnect());
  return socket;
}

const signOut = (url: string, path: "logout" | "logout-all", session: string) =>
  post(`${url}/auth/${path}`, { cookie: `session=${session}`, headers: { origin: WEB } });

/** What a provider of the app's own hands over, but for the address. */
const PROFILE = {
  providerAccountId: "1001",
  name: "Ada",
  image: null,
  tokens: { access_token: "access", token_type: "Bearer" },
  raw: null,
};

const ADA = { id: "1001", email: "ada@example.com", isVerified: true, name: "Ada" };
const EVE = { id: "1002", email: "eve@elsewhere.example.org", isVerified: true, name: "Eve" };

describe("a sign-in that an app leaves to quickdraw", () => {
  beforeEach(() => {
    openProviders();
  });

  it("makes somebody new, with their account, their session and what they start with", async () => {
    vi.stubEnv("ENCRYPTION_KEY", randomBytes(32).toString("hex"));
    const { url } = await served({
      with: ["google", "discord", "github", "demo"],
      onNewUser: ({ id }, tx) =>
        tx.project.create({ data: { name: "My first list", ownerId: id } }),
    });
    // GitHub has no keys here, and the demo isn't on
    expect(await (await get(`${url}/auth/providers`)).json()).toMatchObject({
      providers: [{ id: "google" }, { id: "discord" }],
    });

    const { lands, session } = await signInAt(url, "google", ADA);
    expect(lands).toBe("/auth/callback");
    const { prisma } = at.h();
    const user = await prisma.user.findFirstOrThrow({
      include: { accounts: true, sessions: true, ownedProjects: true },
    });
    expect(user).toMatchObject({
      email: "ada@example.com",
      emailVerified: true,
      name: "Ada",
      image: "https://example.com/picture.png",
      accounts: [{ provider: "google", providerAccountId: "1001", tokenType: "Bearer" }],
      sessions: [{ provider: "google", ip: expect.any(String) }],
      ownedProjects: [{ name: "My first list" }],
    });
    const { accessToken, refreshToken } = user.accounts[0] ?? {};
    expect([accessToken, refreshToken].map((token) => isEncrypted(token ?? ""))).toEqual([
      true,
      true,
    ]);
    expect(await call(url, session, "me")).toEqual({
      userId: user.id,
      kind: "user",
      serviceAccess: { aboutService: "Read" },
    });

    // The next time they are who they were, and start with nothing more
    expect((await signInAt(url, "google", ADA)).lands).toBe("/auth/callback");
    expect(await at.counts()).toEqual({ users: 1, accounts: 1, sessions: 2 });
    expect(await prisma.project.count()).toBe(1);
  });

  it("signs somebody in whose provider has no name for them", async () => {
    const { url } = await served({ with: ["discord"] });
    const { name: _name, ...nameless } = ADA;
    const { lands, session } = await signInAt(url, "discord", nameless);
    expect(lands).toBe("/auth/callback");
    expect(await call(url, session, "me")).toMatchObject({ kind: "user" });
    const stored = await at.h().prisma.user.findMany({ select: { email: true, name: true } });
    expect(stored).toEqual([{ email: "ada@example.com", name: null }]);
  });

  it("signs nobody in whom it can't give what they start with", async () => {
    const { url } = await served({
      with: ["google"],
      onNewUser: () => Promise.reject(new Error("no such template")),
    });
    expect(await signInAt(url, "google", ADA)).toEqual({
      lands: "/auth/login?error=failed",
      session: "",
    });
    expect(await at.counts()).toEqual({ users: 0, accounts: 0, sessions: 0 });
  });

  it("makes the first administrator by an address that Google has verified, and nobody who typed it in", async () => {
    vi.stubEnv("ADMIN_EMAILS", "Boss@Example.com");
    const { url } = await served({ with: ["google", "discord"] });
    const boss = { id: "7", email: "boss@example.com" };
    const squatter = await signInAt(url, "discord", { ...boss, isVerified: false });
    expect(await call(url, squatter.session, "manage")).toBe("FORBIDDEN");
    const { session } = await signInAt(url, "google", { ...boss, isVerified: true });
    expect(await call(url, session, "manage")).toBe(true);
    expect(await call(url, session, "me")).toMatchObject({
      serviceAccess: { aboutService: "Admin", otherService: "Admin" },
    });
    expect(await call(url, squatter.session, "manage")).toBe("FORBIDDEN");
  });

  it("shows the demo the users there are, and signs one in", async () => {
    vi.stubEnv("ENABLE_MOCK_OAUTH", "true");
    await at.h().prisma.user.create({ data: { email: "ada@demo.test", name: "Ada" } });
    const { url } = await served({ with: ["demo"] });
    const page = await (await get((await start(url, WEB)).authorizeUrl.href)).text();
    expect(page).toContain("ada@demo.test");
    const { lands, session } = await signInAsDemo(url, "ada@demo.test");
    expect(lands).toBe("/auth/callback");
    expect(await call(url, session, "me")).toMatchObject({ kind: "user" });
    expect(await at.counts()).toEqual({ users: 1, accounts: 1, sessions: 1 });
    // A seed may have written an address with capitals
    await at.h().prisma.user.create({ data: { email: "Bo@Demo.test" } });
    expect((await signInAsDemo(url, "Bo@Demo.test")).lands).toBe("/auth/callback");
    expect(await at.counts()).toEqual({ users: 2, accounts: 2, sessions: 2 });
  });

  it("serves guests beside it, who share the names and have sessions like everybody's", async () => {
    const allow = vi.fn(() => true);
    const { url } = await served(({ prisma }) => ({
      with: [
        "google",
        guest({
          createUser: (input) =>
            withFreeName(prisma, z.object({ name: z.string() }).parse(input).name, async (name) => {
              const email = `${crypto.randomUUID()}@guest.local`;
              const { id } = await prisma.user.create({ data: { name, email } });
              return { userId: id, name };
            }),
        }),
      ],
      allow,
    }));
    const signUp = async (name: string) =>
      await post(`${url}/auth/guest`, { body: { name }, headers: { origin: WEB } });
    const first = await signUp("Ada");
    expect(await first.json()).toMatchObject({ name: "Ada" });
    expect(await (await signUp("Ada")).json()).toMatchObject({
      name: expect.stringMatching(/^Ada#\d{4}$/u),
    });
    expect(await call(url, cookieValue(first, "session"), "me")).toMatchObject({ kind: "user" });
    // A guest has no profile that anybody could judge
    expect(allow).not.toHaveBeenCalled();

    await signInAt(url, "google", ADA);
    expect(allow).toHaveBeenCalledOnce();
    const sessions = await at.h().prisma.session.findMany({ select: { provider: true } });
    expect(sessions.map(({ provider }) => provider).sort()).toEqual(["google", "guest", "guest"]);
    const { name } = await at.h().prisma.user.findUniqueOrThrow({ where: { email: ADA.email } });
    expect(name).toMatch(/^Ada#\d{4}$/u);
  });

  it("writes in a unit of work, so the pages that show somebody hear of them", async () => {
    const sink = createRecordingSink();
    const app = defineApp(qd, {
      name: "acme",
      database,
      services,
      signIn: { with: ["google"] },
      server: { flushSink: sink },
    });
    const { server, close } = await app.build({ database: ofTest(), logger: at.logger() });
    ends.push(close);
    const { port } = await new Promise<AddressInfo>((resolve) => {
      server.httpServer.listen(0, () => {
        resolve(server.httpServer.address() as AddressInfo);
      });
    });
    await signInAt(`http://localhost:${port}`, "google", ADA);
    expect(
      sink.flushes.map(({ writes }) => writes.map(({ model, op }) => `${op} ${model}`)),
    ).toEqual([["create user", "create account"]]);
    // Writes outside any unit flush too, and the log has a warning of each
    expect(at.logger().at("warn")).toEqual([]);
  });
});

describe("allow", () => {
  const atExample = vi.fn<NonNullable<SignIn["allow"]>>(
    ({ email }) => email?.endsWith("@example.com") ?? false,
  );

  beforeEach(() => {
    openProviders();
    atExample.mockClear();
  });

  it("lets nobody else in, and stores nothing of them", async () => {
    const onNewUser = vi.fn();
    const { url } = await served({ with: ["google"], allow: atExample, onNewUser });
    expect(await signInAt(url, "google", EVE)).toEqual({
      lands: "/auth/login?error=denied",
      session: "",
    });
    expect(await at.counts()).toEqual({ users: 0, accounts: 0, sessions: 0 });
    expect(onNewUser).not.toHaveBeenCalled();
    expect((await signInAt(url, "google", ADA)).lands).toBe("/auth/callback");
    expect(atExample.mock.calls.map(([{ email }, provider]) => [email, provider])).toEqual([
      ["eve@elsewhere.example.org", "google"],
      ["ada@example.com", "google"],
    ]);
  });

  it("gets no address that somebody only typed in", async () => {
    const { url } = await served({ with: ["discord"], allow: atExample });
    const typed = { ...ADA, isVerified: false };
    expect((await signInAt(url, "discord", typed)).lands).toBe("/auth/login?error=denied");
    // `raw` has what the provider said, for whoever wants to know it
    expect(atExample).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        email: null,
        emailVerified: false,
        raw: expect.objectContaining({ email: "ada@example.com" }) as unknown,
      }),
      "discord",
    );
  });

  it("gets the address in small letters, as it's stored: no capital goes around a list", async () => {
    const allow = vi.fn<NonNullable<SignIn["allow"]>>(
      ({ email }) => email !== null && !email.endsWith("@blocked.example.com"),
    );
    const { url } = await served({ with: ["google"], allow });
    const mallory = { ...EVE, email: "Mallory@Blocked.Example.com" };
    expect((await signInAt(url, "google", mallory)).lands).toBe("/auth/login?error=denied");
    const ada = { ...ADA, email: " Ada@Example.COM" };
    expect((await signInAt(url, "google", ada)).lands).toBe("/auth/callback");
    expect(allow.mock.calls.map(([{ email }]) => email)).toEqual([
      "mallory@blocked.example.com",
      "ada@example.com",
    ]);
    const stored = await at.h().prisma.user.findMany({ select: { email: true } });
    expect(stored).toEqual([{ email: "ada@example.com" }]);
  });

  /** What a provider may say of an address, and whether that is one. */
  const SAID: [email: unknown, emailVerified: unknown, address: string | null][] = [
    ["ada@example.com", true, "ada@example.com"],
    [" Ada@Example.com ", true, "ada@example.com"],
    ["ada@example.com", false, null],
    ["ada@example.com", "true", null],
    ["", true, null],
    ["   ", true, null],
    [null, true, null],
    [undefined, true, null],
    [{ not: "" }, true, null],
  ];

  it.each(SAID)(
    "is told of %j, verified: %j, what is stored of it",
    async (email, said, address) => {
      const allow = vi.fn<NonNullable<SignIn["allow"]>>(() => true);
      const { onLogin } = resolved({ ...MANAGED, allow });
      const raw = { email };
      const profile = { ...PROFILE, email, emailVerified: said, raw } as AuthProfile;
      const id = await qd.run(() => onLogin(profile, "custom"));
      expect(allow).toHaveBeenCalledExactlyOnceWith(
        { ...PROFILE, email: address, emailVerified: address !== null, raw },
        "custom",
      );
      expect(await at.person(id as string)).toMatchObject({
        email: address ?? "1001@custom.local",
        emailVerified: address !== null,
      });
    },
  );

  it("can't change who signs in", async () => {
    const allow = vi.fn((profile: AuthProfile) => {
      Object.assign(profile.tokens, { access_token: "other" });
      Object.assign(profile, { email: "boss@example.com", providerAccountId: "1", name: "Boss" });
      return true;
    });
    const profile = { ...PROFILE, email: "ada@example.com", emailVerified: true };
    const { onLogin } = resolved({ ...MANAGED, allow });
    const id = await qd.run(() => onLogin(profile, "custom"));
    expect(await at.person(id as string)).toMatchObject({ email: "ada@example.com", name: "Ada" });
    expect(await at.h().prisma.account.findMany()).toMatchObject([
      { providerAccountId: "1001", accessToken: "access" },
    ]);
    // An `onLogin` of the app's own gets what the provider said, letter by letter
    const own = vi.fn(() => "ada");
    const odd = { ...profile, email: "Ada@Example.com" };
    await resolved({ ...MANAGED, allow, onLogin: own }).onLogin(odd, "custom");
    expect(own).toHaveBeenCalledExactlyOnceWith(
      { ...PROFILE, email: "Ada@Example.com", emailVerified: true },
      "custom",
    );
  });

  it("is asked at each sign-in, so whoever may no longer doesn't get in again", async () => {
    let isOpen = true;
    const { url } = await served({ with: ["google"], allow: () => isOpen });
    expect((await signInAt(url, "google", ADA)).lands).toBe("/auth/callback");
    isOpen = false;
    expect((await signInAt(url, "google", ADA)).lands).toBe("/auth/login?error=denied");
    expect(await at.counts()).toEqual({ users: 1, accounts: 1, sessions: 1 });
  });

  it.each<[what: string, allow: () => unknown, error: string]>([
    ["a text", () => "no", "denied"],
    ["nothing", () => undefined, "denied"],
    ["one", () => 1, "denied"],
    ["an error", () => Promise.reject(new Error("the list is gone")), "failed"],
  ])("lets nobody in who gets %s", async (_, allow, error) => {
    const { url } = await served({ with: ["google"], allow: allow as () => boolean });
    expect((await signInAt(url, "google", ADA)).lands).toBe(`/auth/login?error=${error}`);
    expect(await at.counts()).toEqual({ users: 0, accounts: 0, sessions: 0 });
  });

  it("stands before an `onLogin` of the app's own, too", async () => {
    const onLogin = vi.fn((profile: AuthProfile) => profile.providerAccountId);
    const sessions = createMemorySessionStore();
    const { url } = await served({ with: ["google"], allow: atExample, onLogin, sessions });
    expect((await signInAt(url, "google", EVE)).lands).toBe("/auth/login?error=denied");
    expect(onLogin).not.toHaveBeenCalled();
    const { session } = await signInAt(url, "google", ADA);
    expect(await call(url, session, "me")).toMatchObject({ userId: "1001" });
  });
});

describe("onRevoke", () => {
  /** Two sessions of Ada's, the key of an agent of hers, and a session of Bo's. */
  async function seeded(signIn: Partial<Definition["signIn"]>) {
    const app = await served({ with: ["google"], ...signIn } as Definition["signIn"]);
    const { prisma } = at.h();
    const { id: ada } = await prisma.user.create({ data: { email: "ada@example.com" } });
    const { id: bo } = await prisma.user.create({ data: { email: "bo@example.com" } });
    const first = await issueSession(app.keys, ada, { provider: "google" });
    const second = await issueSession(app.keys, ada, { provider: "mock" });
    const key = await issueSession(app.keys, ada, { provider: "board-key" });
    const his = await issueSession(app.keys, bo, { provider: "google" });
    const left = async () =>
      (await prisma.session.findMany({ select: { id: true } })).map(({ id }) => id);
    return { ...app, ada, first, second, key, his, left };
  }

  const gone = (socket: ClientSocket) =>
    new Promise((resolve) => {
      socket.once("disconnect", resolve);
    });

  it("hears of the session that somebody signed out of, once its pages are closed", async () => {
    const heard: unknown[] = [];
    const { url, ada, first, second, key, his, left } = await seeded({
      onRevoke: (...said) => heard.push([...said, page.connected]),
    });
    const page = await connect(url, { token: first.token });
    const staying = await connect(url, { token: second.token });
    const closing = gone(page);
    expect((await signOut(url, "logout", first.token)).status).toBe(204);
    await closing;
    expect(staying.connected).toBe(true);
    expect(heard).toEqual([[ada, first.session.id, expect.any(Boolean)]]);
    expect(new Set(await left())).toEqual(
      new Set([second.session.id, key.session.id, his.session.id]),
    );
  });

  it("hears of all of them at once, the key of an agent too", async () => {
    const onRevoke = vi.fn();
    const { url, ada, first, second, his, left } = await seeded({ onRevoke });
    const pages = await Promise.all([first, second].map(({ token }) => connect(url, { token })));
    const closing = Promise.all(pages.map(gone));
    expect((await signOut(url, "logout-all", first.token)).status).toBe(204);
    await closing;
    expect(onRevoke).toHaveBeenCalledExactlyOnceWith(ada, null);
    expect(await left()).toEqual([his.session.id]);
  });

  it("may fail: whoever signs out is out, and so are their pages", async () => {
    const { url, first, left } = await seeded({
      onRevoke: () => Promise.reject(new Error("no such room")),
    });
    const page = await connect(url, { token: first.token });
    const closing = gone(page);
    expect((await signOut(url, "logout", first.token)).status).toBe(204);
    await closing;
    expect(await left()).not.toContain(first.session.id);
    expect(at.logger().at("error")).toMatchObject([
      { message: "onRevoke failed", meta: { error: "no such room" } },
    ]);
  });
});

describe("a socket that names its user by an id alone", () => {
  /** Who that socket is, or `"refused"`. */
  async function whoIs(userId: string, signIn: object = {}): Promise<unknown> {
    const { url } = await served({ with: ["google"], ...signIn } as Definition["signIn"]);
    const socket = await connect(url, { userId }).catch(() => undefined);
    const question = { id: 1, s: "aboutService", m: "me", i: {} };
    const reply = (await socket?.emitWithAck("qd:call", question)) as
      | { d?: Principal; e?: { code: string } }
      | undefined;
    return socket === undefined ? "refused" : (reply?.d?.userId ?? reply?.e?.code);
  }

  it("is anybody there is, once ENABLE_DEV_CREDENTIALS says so", async () => {
    const { id } = await at.h().prisma.user.create({ data: { email: "ada@example.com" } });
    expect(await whoIs(id)).toBe("UNAUTHENTICATED");
    vi.stubEnv("ENABLE_DEV_CREDENTIALS", "true");
    expect(await whoIs(id)).toBe(id);
    expect(await whoIs("nobody")).toBe("refused");
    // An app can say who that is, and that it's nobody
    expect(await whoIs(id, { loadPrincipal: () => null })).toBe("refused");
    expect(await whoIs(id, { devCredentials: false })).toBe("UNAUTHENTICATED");
  });

  it("is nobody in an app that knows its people itself, unless it says who", async () => {
    vi.stubEnv("ENABLE_DEV_CREDENTIALS", "true");
    const { id } = await at.h().prisma.user.create({ data: { email: "ada@example.com" } });
    const onLogin = () => null;
    expect(await whoIs(id, { onLogin })).toBe("UNAUTHENTICATED");
    const devCredentials = (userId: string) => ({ userId, kind: "user" as const });
    expect(await whoIs(id, { onLogin, devCredentials })).toBe(id);
  });
});

describe("testServer", () => {
  it("gives a call the grants that are stored in the test's own database", async () => {
    const app = appWith({ with: ["google"] });
    const server = await testServer(app, { database: ofTest() });
    ends.push(() => server.close());
    const { prisma } = at.h();
    const make = async (email: string, serviceAccess = {}) =>
      ({
        ...(await prisma.user.create({ data: { email, serviceAccess } })),
        kind: "user",
      }) as const;
    const ada = await make("ada@example.com", { aboutService: "Admin" });
    const bo = await make("bo@example.com");
    const as = ({ id }: { id: string }) => server.as({ userId: id, kind: "user" }).aboutService;
    expect(await as(ada).manage({})).toBe(true);
    await expect(as(bo).manage({})).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await as(bo).me({})).toMatchObject({ serviceAccess: { aboutService: "Read" } });
  });
});

/** What `resolveSignIn` makes of a sign-in, in an app whose schema's text `edit` has changed. */
function resolved(signIn: unknown, edit: (text: string) => string = (text) => text, own?: object) {
  const { db, prisma, close } = ofTest();
  const over = { db: withSchemaText(db, edit), prisma: withSchemaText(prisma, edit), close };
  const defined = { qd, definition: { name: "acme", database, services, signIn } };
  return resolveSignIn(defined as unknown as AnyDefined, (own ?? over) as AppDatabase, at.logger());
}

/** The reasons for which it refuses to. */
function refusals(...given: Parameters<typeof resolved>): readonly string[] {
  try {
    resolved(...given);
  } catch (error) {
    expect(error).toBeInstanceOf(Refusal);
    return (error as Refusal).reasons;
  }
  return [];
}

const MANAGED = { with: ["google"] };
const OWN = {
  sessions: createMemorySessionStore(),
  onLogin: () => "ada",
  grants: () => ({}),
};

describe("the tables of a sign-in", () => {
  it("are there in the schema of the tests", () => {
    expect(refusals({ with: ["google", "demo"] })).toEqual([]);
  });

  it.each<[what: string, edit: (text: string) => string, reasons: string[], own: object]>([
    [
      "no Session",
      (text) => withoutModel(text, "Session"),
      ["The Prisma schema has no model Session. Add it, or give signIn sessions of the app's own"],
      { sessions: OWN.sessions },
    ],
    [
      "no Account",
      (text) => withoutModel(text, "Account"),
      ["The Prisma schema has no model Account. Add it, or give signIn onLogin of the app's own"],
      { onLogin: OWN.onLogin },
    ],
    [
      "no User.emailVerified",
      (text) => text.replace(/^\s*emailVerified .*$/mu, ""),
      [
        "The Prisma schema has no User.emailVerified. Add it as Boolean, or give signIn onLogin and grants of the app's own",
      ],
      { onLogin: OWN.onLogin, grants: OWN.grants },
    ],
    [
      "an emailVerified that is a date",
      (text) => text.replace(/^(\s*emailVerified\s+)Boolean .*$/mu, "$1DateTime?"),
      [
        "User.emailVerified is DateTime? in the Prisma schema. Make it Boolean, or give signIn onLogin and grants of the app's own",
      ],
      { onLogin: OWN.onLogin, grants: OWN.grants },
    ],
    [
      "an address that two can have",
      (text) => text.replace(/^(\s*email\s+String)\s+@unique$/mu, "$1"),
      [
        "User.email isn't @unique in the Prisma schema. Make it so, or give signIn onLogin of the app's own",
      ],
      { onLogin: OWN.onLogin },
    ],
    [
      "an account that two can have",
      (text) => text.replace("@@unique([provider, providerAccountId])", "@@index([provider])"),
      [
        "Account has no @@unique([provider, providerAccountId]) in the Prisma schema. Add it, or give signIn onLogin of the app's own",
      ],
      { onLogin: OWN.onLogin },
    ],
    [
      "a column that can't be empty",
      (text) => text.replace(/^(\s*userAgent\s+)String\?$/mu, "$1String"),
      [
        "Session.userAgent is String in the Prisma schema. Make it String?, or give signIn sessions of the app's own",
      ],
      { sessions: OWN.sessions },
    ],
    [
      "a name that everybody has to have",
      (text) => text.replace(/^(\s*name\s+String)\?(\s+@unique)$/mu, "$1$2"),
      [
        "User.name is String in the Prisma schema. Make it String?, or give signIn onLogin of the app's own",
      ],
      { onLogin: OWN.onLogin },
    ],
    [
      "a list in the place of one value",
      (text) => text.replace(/^(\s*provider\s+)String$/mu, "$1String[]"),
      [
        "Account.provider is String[] in the Prisma schema. Make it String, or give signIn onLogin of the app's own",
      ],
      { onLogin: OWN.onLogin },
    ],
    [
      "a key that takes more to be the same",
      (text) =>
        text.replace("([provider, providerAccountId])", "([provider, providerAccountId, userId])"),
      [
        "Account has no @@unique([provider, providerAccountId]) in the Prisma schema. Add it, or give signIn onLogin of the app's own",
      ],
      { onLogin: OWN.onLogin },
    ],
  ])("are missed by name: %s", (_, edit, reasons, own) => {
    expect(refusals(MANAGED, edit)).toEqual(reasons);
    // Whoever does that part themselves is asked for nothing
    expect(refusals({ ...MANAGED, ...own }, edit)).toEqual([]);
  });

  it("need hold null only where a sign-in writes it: the demo reads names and pictures alone", () => {
    const edit = (text: string) =>
      text
        .replace(/^(\s*name\s+String)\?(\s+@unique)$/mu, "$1$2")
        .replace(/^(\s*image\s+String)\?$/mu, "$1");
    const demo = { with: ["google", "demo"] };
    expect(refusals({ ...demo, onLogin: OWN.onLogin }, edit)).toEqual([]);
    expect(refusals(demo, edit)).toEqual([
      "User.name is String in the Prisma schema. Make it String?, or give signIn onLogin of the app's own",
      "User.image is String in the Prisma schema. Make it String?, or give signIn onLogin of the app's own",
    ]);
    // A column that isn't there at all is missed by both, in one sentence
    const without = (text: string) => text.replace(/^\s*image\s+String\?$/mu, "");
    expect(refusals(demo, without)).toEqual([
      "The Prisma schema has no User.image. Add it as String?, or give signIn onLogin and demoUsers of the app's own",
    ]);
  });

  it("are missed all at once, each thing once", () => {
    const edit = (text: string) =>
      ["User", "Session"]
        .reduce(withoutModel, text)
        .replace("@@unique([provider, providerAccountId])", "");
    expect(refusals({ with: ["google", "demo"] }, edit)).toEqual([
      "The Prisma schema has no model Session. Add it, or give signIn sessions of the app's own",
      "The Prisma schema has no model User. Add it, or give signIn onLogin, grants and demoUsers of the app's own",
      "Account has no @@unique([provider, providerAccountId]) in the Prisma schema. Add it, or give signIn onLogin of the app's own",
    ]);
  });

  it("may have more, names of their own in the database, and their key the other way round", () => {
    const edit = (text: string) =>
      text
        .replace(/^(\s*email\s+String)\s+@unique$/mu, '$1 @map("mail") @unique(map: "one_mail")')
        .replace(/^(\s*serviceAccess\s+Json)\?$/mu, '$1 @default("{}")\n  phone String?')
        .replace(
          "@@unique([provider, providerAccountId])",
          '@@unique([providerAccountId, provider], name: "account")\n  @@map("accounts")',
        );
    expect(refusals({ with: ["google", "demo"] }, edit)).toEqual([]);
  });

  it("are missed in a database without Prisma, or without a schema to read", () => {
    const { db, prisma, close } = ofTest();
    const tables = { user: {}, account: {}, session: {} };
    expect(refusals(MANAGED, undefined, { db, close })).toEqual([
      "The database has no Prisma client, as `prisma`. Add it, or give signIn sessions and grants of the app's own",
    ]);
    expect(refusals(MANAGED, undefined, { db: { user: {} }, prisma: {}, close })).toEqual([
      "The database has no table Session. Add it, or give signIn sessions of the app's own",
      "The database has no table Account. Add it, or give signIn onLogin of the app's own",
      "The database has no table User. Add it, or give signIn grants of the app's own",
    ]);
    // Without its text, the tables are all that can be seen
    expect(refusals(MANAGED, undefined, { db: tables, prisma: tables, close })).toEqual([]);
    expect(refusals({ ...MANAGED, ...OWN }, undefined, { db: undefined, close })).toEqual([]);
    expect(refusals(MANAGED, undefined, { db, prisma, close })).toEqual([]);
  });

  it("keep `build` and `testServer` from starting", async () => {
    const { db, prisma, close } = ofTest();
    const edit = (text: string) => withoutModel(text, "Session");
    const lacking = { db, prisma: withSchemaText(prisma, edit), close };
    const app = appWith({ with: ["google"] });
    const reason = "The Prisma schema has no model Session";
    await expect(app.build({ database: lacking, logger: at.logger() })).rejects.toThrow(reason);
    await expect(testServer(app, { database: lacking })).rejects.toThrow(reason);
    // What is wrong with the settings comes first
    vi.stubEnv("GOOGLE_CLIENT_ID", undefined);
    await expect(app.build({ database: lacking, logger: at.logger() })).rejects.toThrow(
      /^GOOGLE_CLIENT_ID is missing: GOOGLE_CLIENT_SECRET is set$/u,
    );
  });
});

describe("a client that opens at its first use", () => {
  it("isn't looked at as the app is defined, nor for a sign-in that is all the app's own", () => {
    const signIn = vi.fn(() => ({ ...MANAGED, ...OWN }));
    appWith({ with: ["google", "demo"] });
    const made = resolved(signIn, undefined, database);
    expect(signIn).toHaveBeenCalledOnce();
    // To compare two clients is to look at them
    expect((signIn.mock.calls as unknown[][])[0]?.[0]).toBe(database);
    expect(made).toMatchObject(OWN);
    expect(made.devCredentials).toBeUndefined();
  });

  it("says once that DATABASE_URL is missing", () => {
    vi.stubEnv("DATABASE_URL", undefined);
    const make = vi.fn(
      (options: ConstructorParameters<typeof generated.PrismaClient>[0]) =>
        new generated.PrismaClient(options),
    );
    expect(refusals(MANAGED, undefined, openDatabase(make))).toEqual([
      "DATABASE_URL environment variable is not set",
    ]);
    expect(make).not.toHaveBeenCalled();
  });

  it("is asked for no row: nothing is sent before somebody signs in", () => {
    // Nobody listens there
    const url = "postgresql://nobody:nothing@127.0.0.1:1/none";
    const make = (options: ConstructorParameters<typeof generated.PrismaClient>[0]) =>
      new generated.PrismaClient(options);
    const own = openDatabase(make, { url });
    ends.push(() => own.close());
    expect(refusals({ with: ["google", "demo"] }, undefined, own)).toEqual([]);
  });
});

describe("what an app says of its sign-in, and can't mean", () => {
  it("is refused, as its types refuse it", () => {
    const grantsIn = { model: "member", column: "rights" };
    expect(refusals({ ...MANAGED, grantsIn, onNewUser: () => null, onLogin: () => "ada" })).toEqual(
      [
        "signIn.grantsIn says where the app's own grants are stored, and signIn has no grants",
        "signIn.onNewUser is asked by quickdraw's own onLogin, and signIn has another one",
      ],
    );
    expect(refusals({ ...MANAGED, grantsIn, grants: () => ({}) })).toEqual([]);
  });
});
