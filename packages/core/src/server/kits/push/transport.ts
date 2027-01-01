// How a push leaves the server. `web-push` signs the request with the server's
// own keys and encrypts the payload for one browser, and `fetch` sends it: its
// signal ends the whole request in time, where `web-push`'s own time limit
// counts only silence, which a server that sends a byte now and then never
// breaks.
//
// The keys are three settings. Without any of them nobody gets a push, and all
// else works: an app that doesn't want notifications does nothing. With some of
// them a server doesn't start, and says which one is missing. They're given
// with every request, and never to `web-push` as a whole, so two servers in one
// process keep their own.

import { createECDH } from "node:crypto";
import { errorText } from "../../../contract/logger";
import type { PushSubscriptionInput } from "../../../contract/kits/pushSchemas";
import { areBrowserKeys, BrowserKeysError } from "./browserKeys";
import { loadWebPush } from "./webPushPeer";

/** How long a push service keeps a push for a browser that isn't there, in seconds: a day. */
export const PUSH_TTL_SECONDS = 86_400;

/** How long one send may take in all, from the connection to the answer, in milliseconds. */
export const PUSH_TIMEOUT_MS = 10_000;

/**
 * Sends one payload to one browser. An error whose `statusCode` is 404 or 410
 * says that the push service doesn't know this browser any more: the kit then
 * forgets it. Any other error is a push that didn't arrive, but for one of the
 * kit's own transport: it says that the browser's keys are none
 * (`browserKeys.ts`), and the kit forgets that browser too.
 */
export type PushTransport = (
  subscription: PushSubscriptionInput,
  payload: string,
) => Promise<unknown>;

/** A push service's refusal, with the status it answered. */
export class PushRefusedError extends Error {
  readonly statusCode: number;

  constructor(statusCode: number) {
    super(`The push service answered ${statusCode}`);
    this.name = "PushRefusedError";
    this.statusCode = statusCode;
  }
}

/** Whether `error`, from whatever transport, says that the push service doesn't know the browser. */
export const isGone = (error: unknown): boolean => {
  const { statusCode } = (error ?? {}) as { readonly statusCode?: unknown };
  return statusCode === 404 || statusCode === 410;
};

/** Whether `error` says that no push will ever reach the browser, so the kit forgets it: it's gone, or its keys are none. */
export const isHopeless = (error: unknown): boolean =>
  isGone(error) || error instanceof BrowserKeysError;

/** The settings with the server's keys. The browser gets the public one, in the web app's build. */
const VAPID_SETTINGS = ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"] as const;

type Env = Readonly<Record<string, string | undefined>>;

const isSet = (env: Env, name: string): boolean => (env[name] ?? "") !== "";

/** `["a", "b", "c"]` as `"a, b and c"`, with the verb that fits. */
function listed(names: readonly string[]): string {
  const [last = "", ...others] = [...names].reverse();
  return others.length === 0 ? `${last} is` : `${others.reverse().join(", ")} and ${last} are`;
}

/**
 * What is wrong with the settings that a server sends notifications with: one
 * sentence when only some of them are set. With none of them nobody gets a
 * notification, and that is no mistake.
 *
 * @example
 * vapidProblems({ VAPID_PUBLIC_KEY: "B…", VAPID_PRIVATE_KEY: "k…" });
 * // ["VAPID_SUBJECT is missing: VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are set"]
 */
export function vapidProblems(env: Env = process.env): string[] {
  const missing = VAPID_SETTINGS.filter((name) => !isSet(env, name));
  const set = VAPID_SETTINGS.filter((name) => isSet(env, name));
  return missing.length === 0 || set.length === 0
    ? []
    : [`${listed(missing)} missing: ${listed(set)} set`];
}

/** Options of {@link createWebPushTransport}. */
export interface WebPushTransportOptions {
  /** The settings to read the keys from. Default: `process.env`. */
  readonly env?: Env;
  /** How long a push service keeps a push for a browser that isn't there. Default {@link PUSH_TTL_SECONDS}. */
  readonly ttlSeconds?: number;
  /** How long one send may take in all. Default {@link PUSH_TIMEOUT_MS}. */
  readonly timeoutMs?: number;
}

/** Whether both keys are of one pair. Another private key signs well, and every push service refuses it. */
function isPair(publicKey: string, privateKey: string): boolean {
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(Buffer.from(privateKey, "base64url"));
  return ecdh.getPublicKey().equals(Buffer.from(publicKey, "base64url"));
}

/**
 * The transport that sends with `web-push` and the server's VAPID keys
 * (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT`), or `undefined`
 * when none of them is set. Rejects when one is missing or isn't what it has to
 * be, and when the app hasn't installed `web-push`, an optional peer
 * dependency. `push.service` makes it itself when it gets no `transport`.
 */
export async function createWebPushTransport({
  env = process.env,
  ttlSeconds = PUSH_TTL_SECONDS,
  timeoutMs = PUSH_TIMEOUT_MS,
}: WebPushTransportOptions = {}): Promise<PushTransport | undefined> {
  const [problem] = vapidProblems(env);
  if (problem !== undefined) {
    throw new Error(problem);
  }
  const [publicKey = "", privateKey = "", subject = ""] = VAPID_SETTINGS.map((name) => env[name]);
  if (publicKey === "") {
    return undefined;
  }
  const { generateRequestDetails, getVapidHeaders } = await loadWebPush();
  let isOnePair: boolean;
  try {
    // Signs for nobody, only to hear now what's wrong with the keys, and not at the first push
    getVapidHeaders("https://example.com", subject, publicKey, privateKey, "aes128gcm");
    isOnePair = isPair(publicKey, privateKey);
  } catch (error) {
    throw new Error(`The VAPID keys can't be used: ${errorText(error)}`, { cause: error });
  }
  if (!isOnePair) {
    throw new Error("VAPID_PUBLIC_KEY isn't the public key of VAPID_PRIVATE_KEY");
  }
  const options = { TTL: ttlSeconds, vapidDetails: { subject, publicKey, privateKey } };
  const requestFor = (subscription: PushSubscriptionInput, payload: string) => {
    try {
      return generateRequestDetails(subscription, payload, options);
    } catch (error) {
      // It also throws for what is no browser's fault, and nobody is forgotten for that
      throw areBrowserKeys(subscription.keys) ? error : new BrowserKeysError(error);
    }
  };
  return async (subscription, payload) => {
    const request = requestFor(subscription, payload);
    const response = await fetch(request.endpoint, {
      method: request.method,
      headers: Object.entries(request.headers).map(([name, value]): [string, string] => [
        name,
        String(value),
      ]),
      body: new Uint8Array(request.body),
      // Only the hosts that were checked get it
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    // The status is the whole answer: let go of the connection
    await response.body?.cancel();
    if (!response.ok) {
      throw new PushRefusedError(response.status);
    }
  };
}
