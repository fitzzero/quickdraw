// How a push leaves the server: with the real `web-push`, in both of the
// versions that an app may have, to a push service of the test's own on this
// machine. And what a server says whose keys are no keys.

import { createECDH, createDecipheriv, createHmac } from "node:crypto";
import { once } from "node:events";
import {
  createServer,
  type IncomingHttpHeaders,
  type RequestListener,
  type Server,
} from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as webPush4 from "web-push";
import {
  createWebPushTransport,
  isHopeless,
  PushRefusedError,
  vapidProblems,
  type PushTransport,
} from "./transport";
import { loadWebPush, type WebPush } from "./webPushPeer";

vi.mock("./webPushPeer", async (original) => {
  const real = await original<typeof import("./webPushPeer")>();
  return { ...real, loadWebPush: vi.fn(real.loadWebPush) };
});

const webPush3 = createRequire(import.meta.url)("web-push3") as WebPush;

const VERSIONS: readonly (readonly [string, WebPush])[] = [
  ["4", webPush4],
  ["3", webPush3],
];

const { publicKey, privateKey } = webPush4.generateVAPIDKeys();
const KEYS = {
  VAPID_PUBLIC_KEY: publicKey,
  VAPID_PRIVATE_KEY: privateKey,
  VAPID_SUBJECT: "mailto:push@example.com",
};

/** A browser: its keys, and what it reads out of a push. */
const browser = createECDH("prime256v1");
browser.generateKeys();
const auth = Buffer.alloc(16, 7);
const keys = { p256dh: browser.getPublicKey("base64url"), auth: auth.toString("base64url") };

const hmac = (key: Buffer, ...data: readonly Buffer[]): Buffer =>
  createHmac("sha256", key).update(Buffer.concat(data)).digest();
const text = (value: string): Buffer => Buffer.from(value, "utf8");

/** What a browser does with a push (RFC 8291 over RFC 8188): the payload, or an error. */
function read(body: Buffer): string {
  const salt = body.subarray(0, 16);
  const keyEnd = 21 + body.readUInt8(20);
  const sender = body.subarray(21, keyEnd);
  const secret = hmac(
    hmac(auth, browser.computeSecret(sender)),
    text("WebPush: info\0"),
    browser.getPublicKey(),
    sender,
    Buffer.from([1]),
  );
  const random = hmac(salt, secret);
  const key = hmac(random, text("Content-Encoding: aes128gcm\0"), Buffer.from([1])).subarray(0, 16);
  const nonce = hmac(random, text("Content-Encoding: nonce\0"), Buffer.from([1])).subarray(0, 12);
  const decipher = createDecipheriv("aes-128-gcm", key, nonce);
  decipher.setAuthTag(body.subarray(-16));
  const plain = Buffer.concat([decipher.update(body.subarray(keyEnd, -16)), decipher.final()]);
  // It ends in a 2, and nothing behind it
  return plain.subarray(0, plain.lastIndexOf(2)).toString("utf8");
}

const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
    await once(server, "close");
  }
});

/** A push service that answers as `answer` does; resolves with a browser's address there. */
async function pushService(answer: RequestListener): Promise<string> {
  const server = createServer(answer);
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/send/abc`;
}

const made = async (options: { readonly timeoutMs?: number; readonly ttlSeconds?: number } = {}) =>
  (await createWebPushTransport({ env: KEYS, ...options })) as PushTransport;

describe("a push", () => {
  it.each(VERSIONS)(
    "is signed by the server and read by the browser, with web-push %s",
    async (_version, webPush) => {
      vi.mocked(loadWebPush).mockResolvedValueOnce(webPush);
      let asked: { method?: string; headers: IncomingHttpHeaders; body: Buffer } | undefined;
      const endpoint = await pushService((req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => {
          asked = { method: req.method ?? "", headers: req.headers, body: Buffer.concat(chunks) };
          res.writeHead(201).end();
        });
      });
      const send = await made({ ttlSeconds: 60 });
      const payload = JSON.stringify({ title: "Grüße 🎉", url: "/" });
      await send({ endpoint, keys }, payload);
      expect(asked?.method).toBe("POST");
      expect(asked?.headers).toMatchObject({
        ttl: "60",
        "content-encoding": "aes128gcm",
        "content-type": "application/octet-stream",
      });
      expect(read(asked?.body ?? Buffer.alloc(0))).toBe(payload);
      const signed = /^vapid t=([^,]+), ?k=(.+)$/.exec(asked?.headers.authorization ?? "");
      expect(signed?.[2]).toBe(publicKey);
      const claims = JSON.parse(
        Buffer.from(signed?.[1]?.split(".")[1] ?? "", "base64url").toString("utf8"),
      ) as unknown;
      expect(claims).toMatchObject({
        aud: new URL(endpoint).origin,
        sub: "mailto:push@example.com",
      });
    },
  );

  it.each([400, 404, 410, 413, 503])("that is refused says so: %d", async (status) => {
    const endpoint = await pushService((_req, res) => {
      res.writeHead(status).end("no");
    });
    const send = await made();
    const refused = send({ endpoint, keys }, "{}");
    await expect(refused).rejects.toBeInstanceOf(PushRefusedError);
    await expect(refused).rejects.toMatchObject({
      statusCode: status,
      message: `The push service answered ${status}`,
    });
  });

  it("goes to nobody that its push service sends it on to", async () => {
    let isAsked = false;
    const other = await pushService((_req, res) => {
      isAsked = true;
      res.end();
    });
    const endpoint = await pushService((_req, res) => {
      res.writeHead(307, { Location: other }).end();
    });
    const send = await made();
    await expect(send({ endpoint, keys }, "{}")).rejects.toThrow("fetch failed");
    expect(isAsked).toBe(false);
  });

  it.each<[string, RequestListener]>([
    ["says nothing", () => undefined],
    [
      "says a little now and then",
      (req) => {
        req.socket.write("HTTP/1.1 201 Created\r\nX-Slow: ");
        const timer = setInterval(() => req.socket.write("x"), 20);
        req.socket.on("close", () => {
          clearInterval(timer);
        });
      },
    ],
  ])("is over in time when its push service %s", async (_what, answer) => {
    const endpoint = await pushService(answer);
    const send = await made({ timeoutMs: 150 });
    const began = performance.now();
    await expect(send({ endpoint, keys }, "{}")).rejects.toMatchObject({ name: "TimeoutError" });
    expect(performance.now() - began).toBeLessThan(2_000);
  });

  it("is over with the status: nobody reads an answer without an end", async () => {
    let isLeft = false;
    const endpoint = await pushService((_req, res) => {
      res.writeHead(201);
      const timer = setInterval(() => {
        res.write("x".repeat(1_000));
      }, 5);
      res.on("close", () => {
        isLeft = true;
        clearInterval(timer);
      });
    });
    const send = await made({ timeoutMs: 5_000 });
    await send({ endpoint, keys }, "{}");
    await vi.waitFor(() => {
      expect(isLeft).toBe(true);
    });
  });

  describe.each(VERSIONS)("with web-push %s", (_version, webPush) => {
    const failureOf = async (endpoint: string, its: typeof keys): Promise<unknown> => {
      vi.mocked(loadWebPush).mockResolvedValueOnce(webPush);
      const send = await made();
      return await send({ endpoint, keys: its }, "{}").then(
        () => undefined,
        (error: unknown) => error,
      );
    };
    const offCurve = browser.getPublicKey();
    offCurve.writeUInt8(offCurve.readUInt8(64) ^ 1, 64);

    it.each([
      ["are too short", { p256dh: "AAAA", auth: "AAAA" }],
      ["are no point of the curve", { ...keys, p256dh: offCurve.toString("base64url") }],
      ["have a secret of 15 bytes", { ...keys, auth: auth.subarray(0, 15).toString("base64url") }],
    ])("isn't made for a browser whose keys %s, and never will be", async (_what, its) => {
      const error = await failureOf("http://127.0.0.1:9/", its);
      expect(error).toMatchObject({ name: "BrowserKeysError" });
      expect(isHopeless(error)).toBe(true);
    });

    it("that fails for another reason is no fault of the browser's keys", async () => {
      const error = await failureOf("nowhere", keys);
      expect(error).toBeInstanceOf(Error);
      expect(isHopeless(error)).toBe(false);
    });
  });
});

describe("the server's keys", () => {
  it("may be missing, all of them: then there is no transport, and nobody asks for web-push", async () => {
    vi.mocked(loadWebPush).mockClear();
    await expect(createWebPushTransport({ env: {} })).resolves.toBeUndefined();
    const empty = { VAPID_PUBLIC_KEY: "", VAPID_PRIVATE_KEY: "", VAPID_SUBJECT: "" };
    await expect(createWebPushTransport({ env: empty })).resolves.toBeUndefined();
    expect(loadWebPush).not.toHaveBeenCalled();
  });

  it.each<[Partial<typeof KEYS>, string]>([
    [
      { VAPID_PUBLIC_KEY: "p", VAPID_PRIVATE_KEY: "k" },
      "VAPID_SUBJECT is missing: VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are set",
    ],
    [
      { VAPID_PUBLIC_KEY: "p", VAPID_PRIVATE_KEY: "", VAPID_SUBJECT: "s" },
      "VAPID_PRIVATE_KEY is missing: VAPID_PUBLIC_KEY and VAPID_SUBJECT are set",
    ],
    [
      { VAPID_PRIVATE_KEY: "k" },
      "VAPID_PUBLIC_KEY and VAPID_SUBJECT are missing: VAPID_PRIVATE_KEY is set",
    ],
  ])("are all there, or none of them: %j", async (env, said) => {
    expect(vapidProblems(env)).toEqual([said]);
    await expect(createWebPushTransport({ env })).rejects.toThrow(said);
  });

  it("have no problem when they're whole, or not there", () => {
    expect(vapidProblems(KEYS)).toEqual([]);
    expect(vapidProblems({})).toEqual([]);
  });

  it.each(
    VERSIONS.flatMap(([version, webPush]) =>
      (
        [
          ["a short public key", { VAPID_PUBLIC_KEY: "AAAA" }, "should be 65 bytes long"],
          ["a short private key", { VAPID_PRIVATE_KEY: "AAAA" }, "should be 32 bytes long"],
          ["a subject that is no address", { VAPID_SUBJECT: "me" }, "subject"],
          [
            "a private key that is none",
            { VAPID_PRIVATE_KEY: Buffer.alloc(32).toString("base64url") },
            "The VAPID keys can't be used",
          ],
          [
            "the public key of another pair",
            { VAPID_PUBLIC_KEY: webPush4.generateVAPIDKeys().publicKey },
            "VAPID_PUBLIC_KEY isn't the public key of VAPID_PRIVATE_KEY",
          ],
        ] as const
      ).map(([what, env, said]) => [version, what, env, said, webPush] as const),
    ),
  )(
    "with web-push %s, are refused as the server starts: %s",
    async (_v, _what, env, said, webPush) => {
      vi.mocked(loadWebPush).mockResolvedValueOnce(webPush);
      await expect(createWebPushTransport({ env: { ...KEYS, ...env } })).rejects.toThrow(said);
    },
  );

  it("stay this server's: two in one process don't share theirs", async () => {
    const other = webPush4.generateVAPIDKeys();
    const signedWith: string[] = [];
    const endpoint = await pushService((req, res) => {
      signedWith.push(req.headers.authorization?.split("k=")[1] ?? "");
      res.writeHead(201).end();
    });
    const first = await made();
    const second = (await createWebPushTransport({
      env: { ...KEYS, VAPID_PUBLIC_KEY: other.publicKey, VAPID_PRIVATE_KEY: other.privateKey },
    })) as PushTransport;
    await first({ endpoint, keys }, "{}");
    await second({ endpoint, keys }, "{}");
    await first({ endpoint, keys }, "{}");
    expect(signedWith).toEqual([publicKey, other.publicKey, publicKey]);
  });
});

describe("web-push", () => {
  it("is there in either version, with its functions one by one or as one default", async () => {
    const { loadWebPush: real } =
      await vi.importActual<typeof import("./webPushPeer")>("./webPushPeer");
    await expect(real()).resolves.toMatchObject({
      getVapidHeaders: webPush4.getVapidHeaders,
      generateRequestDetails: webPush4.generateRequestDetails,
    });
    await expect(real(async () => await Promise.resolve({ default: webPush3 }))).resolves.toBe(
      webPush3,
    );
  });

  it("is an app's own to install, and a server with keys says so", async () => {
    const { loadWebPush: real } =
      await vi.importActual<typeof import("./webPushPeer")>("./webPushPeer");
    const missing = Object.assign(new Error("Cannot find package 'web-push'"), {
      code: "ERR_MODULE_NOT_FOUND",
    });
    await expect(real(() => Promise.reject(missing))).rejects.toMatchObject({
      message:
        "The VAPID keys are set, and web-push, which sends with them, isn't installed: bun add web-push",
      cause: missing,
    });
    const broken = new Error("it doesn't load");
    await expect(real(() => Promise.reject(broken))).rejects.toBe(broken);
  });
});
