// Sending: `push.send(ctx, { to, title, ... })` and `push.deliver`, which says
// how many browsers took it. Whoever has the app open gets none, unless it's
// asked for: they see it on their page.
//
// Both work in a unit of work of their own, so neither the reply nor the
// transaction they're called in waits for a push service. `send` gives nothing
// back, and its failures are in the log. They find their server by what they
// were given (`settingsOf`), and there the push service, which has to be one of
// its services. A server sends, and nobody else: in a process without one (an
// agent's tools over stdio, a script with a dispatcher) both do nothing.
//
// A browser that its push service doesn't know any more (404 or 410) is
// forgotten, and so is a stored address that is no push service's. What else
// goes wrong is one line in the log for each call, with how often and why: a
// push isn't sent a second time.

import { errorText, type Logger } from "../../../contract/logger";
import { isPushServiceUrl } from "../../../contract/kits/pushHosts";
import { settingsOf, type Presence } from "../../dispatcher";
import { describeError } from "../../pipeline/metrics";
import type { PipelineSettings } from "../../pipeline/settings";
import { startOf } from "../../starts";
import type { MaybePromise } from "../../types";
import { pushServiceIn } from "./served";
import type { PushTable, StoredRow } from "./tables";
import type { PushTransport } from "./transport";

/** The log's category for all that the push kit says. */
export const CATEGORY = "quickdraw.push";

/** The longest title and the longest text a notification has, unless a service says otherwise. A phone shows less. */
export const PUSH_BODY_MAX_CHARS = 140;

/** The most browsers one person gets notifications on. One more takes the place of the oldest. */
export const MAX_SUBSCRIPTIONS_PER_USER = 50;

/** How many people are looked up at once, in one query. */
const PEOPLE_AT_ONCE = 500;

/** How many browsers one call sends to at the same time. Each takes half a millisecond to encrypt for. */
const SENDS_AT_ONCE = 20;

/** The most different reasons for a failure that one line in the log tells. */
const REASONS = 10;

/** A notification, and who hears of it. */
export interface PushMessage {
  /** A user's id, or several. Who is in there twice gets one. */
  readonly to: string | readonly string[];
  readonly title: string;
  /** The text below the title. Like the title, it's cut after {@link PUSH_BODY_MAX_CHARS} characters. */
  readonly body?: string;
  /** The page that a click opens, from the root of the web app: `"/chats/abc"`. Default `"/"`. */
  readonly url?: string;
  /** A later notification takes the place of an earlier one with the same tag: one for each chat, say. */
  readonly tag?: string;
  /** The picture beside the text, or `null` for none. Default: the service's. */
  readonly icon?: string | null;
  /** The small sign of Android's status bar, or `null` for none. Default: the service's. */
  readonly badge?: string | null;
  /** Whether those who have the app open get it too. Default: the service's, which is `false`. */
  readonly evenWhenOpen?: boolean;
}

/** What a browser's service worker gets, as JSON. */
export type PushNotificationPayload = Omit<PushMessage, "to" | "evenWhenOpen"> & {
  readonly url: string;
};

/**
 * Where a push is sent from: a handler's `ctx`, what `qd.run` or an `onStart`
 * gives, `qd` itself (the server it made last), a server, or its dispatcher.
 */
export type PushSource = { readonly log: Logger } | { readonly presence: Presence };

/** What a service says about all its notifications. */
export interface SendOptions {
  readonly evenWhenOpen: boolean;
  readonly isUserOnline: ((userId: string) => MaybePromise<boolean>) | undefined;
  readonly icon: string | null | undefined;
  readonly badge: string | null | undefined;
  readonly maxBodyLength: number;
  /** Push services beside those the kit knows, as `isPushServiceUrl` takes them. */
  readonly hosts: readonly string[];
}

/** How the notifications of one server go out, once its push service has started. */
export interface PushRuntime {
  readonly options: SendOptions;
  readonly table: PushTable;
  /** `undefined` on a server without VAPID keys: nobody gets any. */
  readonly transport: PushTransport | undefined;
  readonly log: Logger;
}

/** The pushes of one server. */
interface Outbox {
  /** `undefined` until its push service has started. */
  runtime: PushRuntime | undefined;
  /** Those on their way, which the service's end waits for. */
  readonly underWay: Set<Promise<unknown>>;
  /** Whether the service has ended. The server itself waits for what is sent after that. */
  hasEnded: boolean;
}

const OUTBOXES = new WeakMap<PipelineSettings, Outbox>();

function outboxOf(settings: PipelineSettings): Outbox {
  const box = OUTBOXES.get(settings) ?? {
    runtime: undefined,
    underWay: new Set(),
    hasEnded: false,
  };
  OUTBOXES.set(settings, box);
  return box;
}

/** Lets a server send. Gives back the end: it waits for what is on its way, and for nothing that comes later. */
export function openOutbox(settings: PipelineSettings, runtime: PushRuntime): () => Promise<void> {
  const box = outboxOf(settings);
  if (box.runtime !== undefined) {
    throw new Error(
      "The server has another push service already, and push.send can't tell them apart",
    );
  }
  box.runtime = runtime;
  return async () => {
    box.hasEnded = true;
    await Promise.allSettled([...box.underWay]);
  };
}

/** Makes the server's `close()` wait for `work`. */
function keep(settings: PipelineSettings, work: Promise<unknown>): void {
  const { underWay, hasEnded } = outboxOf(settings);
  if (hasEnded) {
    settings.live.track(work);
    return;
  }
  underWay.add(work);
  const done = (): void => {
    underWay.delete(work);
  };
  work.then(done, done);
}

/** The host of an address, for the log: the rest is a secret of its browser. */
export function hostOf(endpoint: string): string {
  return URL.canParse(endpoint) ? new URL(endpoint).host : "(no address)";
}

/** `text`, cut to `max` characters with a "…" for the last one. It counts code points: half of one is no character. */
function shortened(text: string, max: number): string {
  // No more than two units each, so a long text isn't taken apart as a whole
  const start = [...text.slice(0, 2 * max + 2)];
  return start.length > max ? `${start.slice(0, max - 1).join("")}…` : text;
}

function payloadOf(message: PushMessage, options: SendOptions): PushNotificationPayload {
  const { title, body, url = "/", tag, icon = options.icon, badge = options.badge } = message;
  const max = options.maxBodyLength;
  return {
    title: shortened(title, max),
    ...(body === undefined ? {} : { body: shortened(body, max) }),
    url,
    ...(tag === undefined ? {} : { tag }),
    ...(icon === undefined ? {} : { icon }),
    ...(badge === undefined ? {} : { badge }),
  };
}

/** Those of `people` who don't have the app open. Whoever can't be asked about counts as away. */
async function awayOf(people: readonly string[], runtime: PushRuntime): Promise<string[]> {
  const { isUserOnline = () => false } = runtime.options;
  const open = await Promise.allSettled(people.map(async (id) => await isUserOnline(id)));
  const failed = open.find((answer) => answer.status === "rejected");
  if (failed !== undefined) {
    runtime.log.warn("Nobody knows who has the app open, so they get a notification too", {
      category: CATEGORY,
      error: errorText(failed.reason),
    });
  }
  return people.filter((_id, at) => {
    const answer = open[at];
    return answer?.status !== "fulfilled" || !answer.value;
  });
}

/** Runs `one` for each of `items`, `SENDS_AT_ONCE` at a time. */
async function eachOf<Item>(
  items: readonly Item[],
  one: (item: Item) => Promise<void>,
): Promise<void> {
  const left = items.values();
  const take = async (): Promise<void> => {
    for (const item of left) {
      await one(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(SENDS_AT_ONCE, items.length) }, take));
}

/** Why something failed, in a few words that say no more of a browser than its host. */
function reasonOf(error: unknown): string {
  const { statusCode, cause } = (error ?? {}) as {
    readonly statusCode?: unknown;
    readonly cause?: { readonly code?: unknown } | null;
  };
  return String(statusCode ?? cause?.code ?? errorText(error));
}

const isGone = (error: unknown): boolean => {
  const { statusCode } = (error ?? {}) as { readonly statusCode?: unknown };
  return statusCode === 404 || statusCode === 410;
};

/** What became of one call's pushes. */
class Tally {
  sent = 0;
  failed = 0;
  forgotten = 0;
  private readonly reasons = new Map<string, number>();

  note(reason: string): void {
    if (this.reasons.has(reason) || this.reasons.size < REASONS) {
      this.reasons.set(reason, (this.reasons.get(reason) ?? 0) + 1);
    }
  }

  /** One line for all of them, when there is something to say. */
  tell(log: Logger): void {
    const { sent, failed, forgotten } = this;
    const facts = {
      category: CATEGORY,
      sent,
      failed,
      forgotten,
      reasons: Object.fromEntries(this.reasons),
    };
    if (failed > 0) {
      log.warn("Some notifications didn't arrive", facts);
    } else if (forgotten > 0) {
      log.info("Browsers that take no notifications any more are forgotten", facts);
    }
  }
}

/** Sends to one browser. Resolves with whether to forget it. */
async function sendTo(
  { endpoint, p256dh, auth }: StoredRow,
  payload: string,
  transport: PushTransport,
  { hosts }: SendOptions,
  tally: Tally,
): Promise<boolean> {
  let isOver = false;
  if (isPushServiceUrl(endpoint, hosts)) {
    try {
      await transport({ endpoint, keys: { p256dh, auth } }, payload);
      tally.sent += 1;
      return false;
    } catch (error) {
      tally.note(reasonOf(error));
      isOver = isGone(error);
    }
  } else {
    // Stored before its host was asked about, or the host isn't in the list any more
    tally.note(`no push service: ${hostOf(endpoint)}`);
    isOver = true;
  }
  tally[isOver ? "forgotten" : "failed"] += 1;
  return isOver;
}

/** Sends `message` to every browser of `people` who are away. Resolves with how many took it. */
async function deliverTo(
  people: readonly string[],
  message: PushMessage,
  runtime: PushRuntime,
): Promise<number> {
  const { transport, options, table, log } = runtime;
  if (transport === undefined) {
    return 0;
  }
  const payload = JSON.stringify(payloadOf(message, options));
  const isForAll = message.evenWhenOpen ?? options.evenWhenOpen;
  const tally = new Tally();
  for (let at = 0; at < people.length; at += PEOPLE_AT_ONCE) {
    const some = people.slice(at, at + PEOPLE_AT_ONCE);
    const away = isForAll ? some : await awayOf(some, runtime);
    if (away.length > 0) {
      const rows = await table.findMany({
        where: { userId: { in: away } },
        select: { id: true, endpoint: true, p256dh: true, auth: true },
        take: MAX_SUBSCRIPTIONS_PER_USER * away.length,
      });
      const gone: string[] = [];
      await eachOf(rows, async (row) => {
        if (await sendTo(row, payload, transport, options, tally)) {
          gone.push(row.id);
        }
      });
      if (gone.length > 0) {
        await table.deleteMany({ where: { id: { in: gone } } });
      }
    }
  }
  tally.tell(log);
  return tally.sent;
}

type Member = "push.send" | "push.deliver";

/** The people a message is for, once each. Throws for a message that is none. */
function peopleOf(message: PushMessage, member: Member): readonly string[] {
  const { to, title } = (message ?? {}) as Partial<Record<keyof PushMessage, unknown>>;
  const people: readonly unknown[] = Array.isArray(to) ? to : [to];
  if (!people.every((id) => typeof id === "string")) {
    throw new TypeError(`${member}: to must be a user's id, or a list of them`);
  }
  if (typeof title !== "string") {
    throw new TypeError(`${member}: title must be a text`);
  }
  return [...new Set(people)];
}

/** Sends, and gives back what comes of it. What throws here is a mistake in the app. */
function begin(
  from: PushSource,
  message: PushMessage,
  member: Member,
): { readonly work: Promise<number>; readonly settings: PipelineSettings } {
  const settings = settingsOf(from);
  if (settings === undefined) {
    throw new TypeError(
      `${member}: the first argument must be a handler's ctx, what qd.run gives, qd, or a server`,
    );
  }
  const { services } = settings.registry;
  const service = pushServiceIn(services.values());
  if (service === undefined) {
    throw new TypeError(
      `${member}: no service here is a push service. Add yours to the server's services: qd.defineService(contract, push.service(contract))`,
    );
  }
  const people = peopleOf(message, member);
  const work = settings.runDetached(async () => {
    const box = outboxOf(settings);
    if (box.runtime === undefined) {
      // All services start at once, and another one may send before this one is done
      await startOf(services, service.name);
    }
    if (box.runtime === undefined) {
      settings.logger.debug("Only a server sends notifications, and this process has none", {
        category: CATEGORY,
      });
      return 0;
    }
    return await deliverTo(people, message, box.runtime);
  }) as Promise<number>;
  keep(settings, work);
  return { work, settings };
}

/**
 * Sends a notification to everybody it's for who doesn't have the app open, on
 * each of their browsers. It gives nothing back and nobody waits for it: what
 * fails is in the log. Call it once what it tells of is stored, and behind a
 * transaction, not in one: nothing calls a notification back.
 *
 * `from` is a handler's `ctx`, what `qd.run` or an `onStart` gives, `qd`, or a
 * server. The server has a push service (`push.service`) among its services.
 * Without VAPID keys nobody gets anything, and that is no error. In a process
 * without a server (`startMcp`, a script with a dispatcher) it does nothing.
 *
 * @example
 * push.send(ctx, {
 *   to: memberIds,
 *   title: chat.title,
 *   body: `${author.name}: ${message.text}`,
 *   url: `/chats/${chat.id}`,
 *   tag: `chat-${chat.id}`,
 * });
 */
export function send(from: PushSource, message: PushMessage): void {
  const { work, settings } = begin(from, message, "push.send");
  work.catch((error: unknown) => {
    settings.logger.error("Sending notifications failed", {
      category: CATEGORY,
      error: describeError(error),
    });
  });
}

/**
 * Sends as {@link send} does, and resolves with how many browsers took the
 * notification, once the last one has answered. Rejects when the table can't be
 * read. Never wait for it in a transaction.
 *
 * @example
 * const sent = await push.deliver(qd, { to: userId, title: "Your export is ready", url: "/exports" });
 */
export async function deliver(from: PushSource, message: PushMessage): Promise<number> {
  return await begin(from, message, "push.deliver").work;
}
