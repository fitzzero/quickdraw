// The run-time half of `defineService`'s channels and streams (RFC 0003
// section 12.5): one handler per channel of the contract, no more and no
// fewer, with its access; each stream's access form as the access engine
// decides it; the service's own stream options (a seed computed when a
// socket subscribes); and the kinds of principal each is for, within the
// service's. The types make the same checks; these catch
// JavaScript callers and casts when the service is defined.

import { isAccessLevel } from "../../contract/access";
import type { AnyContract } from "../../contract/defineContract";
import { reservedRoomPrefix, socketIdShaped } from "../../contract/names";
import {
  CHANNEL_DEFAULT_RATE,
  isHostServed,
  isScopedStream,
  type ChannelDef,
  type PayloadSelector,
  type RoomPrefix,
  type RoomSelector,
  type StreamAccess,
  type StreamDef,
} from "../../contract/realtime";
import { narrowKinds, type KindsAbove } from "../access/kinds";
import type { AccessForm } from "../access/types";
import type {
  AnyChannelHandler,
  AnyStreamSeed,
  ChannelAccess,
  CompiledSelector,
  ServiceChannel,
  ServiceStream,
  StreamRoomAccess,
} from "./types";

type Fail = (message: string) => never;

type UnknownRecord = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A payload key, or a function of the payload, as a function that returns a non-empty string or nothing. */
function compileSelector(selector: PayloadSelector): CompiledSelector {
  const read =
    typeof selector === "function"
      ? (selector as (payload: unknown) => unknown)
      : (payload: unknown) => (isRecord(payload) ? payload[selector] : undefined);
  return (payload) => {
    try {
      const value = read(payload);
      return typeof value === "string" && value.length > 0 ? value : undefined;
    } catch {
      // A selector that throws names nothing: the message is dropped.
      return undefined;
    }
  };
}

/**
 * The app room a message must come from: a fixed name (checked when the
 * contract was defined), or a function of the payload whose answer names no
 * room when it is not a string, is empty, is reserved (`qd:`, `user:`) or
 * has the shape of a socket id, since `ctx.rooms.join` never puts a socket
 * in such a room.
 */
function compileRoom(room: Exclude<RoomSelector, RoomPrefix>): CompiledSelector {
  if (typeof room === "string") {
    return () => room;
  }
  const computed = compileSelector(room);
  return (payload) => {
    const name = computed(payload);
    return name === undefined || reservedRoomPrefix(name) !== undefined || socketIdShaped(name)
      ? undefined
      : name;
  };
}

function compileRequires(def: ChannelDef): ServiceChannel["requires"] {
  const { requires } = def;
  if (requires === undefined) {
    return undefined;
  }
  const { room } = requires;
  if (typeof room === "object") {
    return { kind: "roomPrefix", prefix: room.prefix };
  }
  if (room !== undefined) {
    return { kind: "room", select: compileRoom(room) };
  }
  if (requires.collection === undefined) {
    return { kind: "entity", select: compileSelector(requires.entity) };
  }
  return {
    kind: "collection",
    collection: requires.collection,
    select: compileSelector(requires.scope),
  };
}

const CHANNEL_KEYS = ["access", "kinds", "handler"];

function checkChannelAccess(owner: string, access: unknown, fail: Fail): ChannelAccess {
  if (access === undefined || access === "authenticated") {
    return "authenticated";
  }
  const keys = isRecord(access) ? Object.keys(access) : [];
  if (!isRecord(access) || keys.length !== 1 || !isAccessLevel(access.service)) {
    fail(`${owner}: access must be "authenticated" or { service: level }`);
  }
  return Object.freeze({ service: access.service });
}

/** A channel's or stream's own `kinds`, within its service's; the service's list itself when it declares none. */
function kindsWithin(
  owner: string,
  value: unknown,
  service: KindsAbove["kinds"],
  fail: Fail,
): readonly string[] | undefined {
  return narrowKinds(value, { kinds: service, by: "its service" }, (message) =>
    fail(`${owner}: ${message}`),
  );
}

function checkChannel(
  service: string,
  name: string,
  def: ChannelDef,
  entry: unknown,
  serviceKinds: readonly string[] | undefined,
  fail: Fail,
): ServiceChannel {
  const owner = `channel "${name}"`;
  const implementation = typeof entry === "function" ? { handler: entry } : entry;
  if (!isRecord(implementation) || typeof implementation.handler !== "function") {
    fail(`${owner} must be a handler function or { access, handler }`);
  }
  const unknownKey = Object.keys(implementation).find((key) => !CHANNEL_KEYS.includes(key));
  if (unknownKey !== undefined) {
    fail(
      `${owner} has an unknown option "${unknownKey}"; the options are ${CHANNEL_KEYS.join(", ")}`,
    );
  }
  const kinds = kindsWithin(owner, implementation.kinds, serviceKinds, fail);
  const ratePerSecond = def.ratePerSecond ?? CHANNEL_DEFAULT_RATE;
  return Object.freeze({
    service,
    name,
    payload: def.payload,
    ratePerSecond,
    // At least one token, so a slow channel (0.2 a second) still lets a message through.
    burst: def.burst ?? Math.max(1, ratePerSecond * 2),
    requires: compileRequires(def),
    access: checkChannelAccess(owner, implementation.access, fail),
    accessDeclared: implementation.access !== undefined,
    kinds: kinds === undefined ? undefined : new Set(kinds),
    handler: implementation.handler as AnyChannelHandler,
  });
}

/**
 * The channels of a service: `defineService`'s `channels` option checked
 * against the contract's channels, one implementation each, whose own
 * `kinds` narrow those the service admits (`undefined`: every kind).
 */
export function compileChannels(
  contract: AnyContract,
  value: unknown,
  kinds: readonly string[] | undefined,
  fail: Fail,
): ReadonlyMap<string, ServiceChannel> {
  // The room's host handles a host-served channel: the server takes no handler for it.
  const declared = Object.entries(contract.channels).filter(([, def]) => !isHostServed(def));
  if (value === undefined && declared.length === 0) {
    return new Map();
  }
  if (!isRecord(value)) {
    fail("channels must be an object with one implementation per contract channel");
  }
  const missing = declared.filter(([name]) => !Object.hasOwn(value, name)).map(([name]) => name);
  if (missing.length > 0) {
    fail(`channels has no implementation for ${missing.map((name) => `"${name}"`).join(", ")}`);
  }
  const channels = new Map<string, ServiceChannel>();
  for (const [name, entry] of Object.entries(value)) {
    const def = Object.hasOwn(contract.channels, name) ? contract.channels[name] : undefined;
    if (def === undefined) {
      fail(`"${name}" is not a channel of the contract`);
    }
    if (isHostServed(def)) {
      fail(
        `channel "${name}" is served by the room's host (serve: "host"): its messages never reach the server, so it takes no handler`,
      );
    }
    channels.set(name, checkChannel(contract.name, name, def, entry, kinds, fail));
  }
  return channels;
}

/** A stream's access as the engine decides it: the scope is the row id an entry or scope form checks. */
function engineForm(access: StreamAccess | undefined): AccessForm | undefined {
  if (access === undefined || typeof access === "string") {
    return access;
  }
  if (access.room !== undefined) {
    // The app room the subscriber's socket is in decides, not the engine.
    return undefined;
  }
  if (access.scope !== undefined) {
    return Object.freeze({ scope: access.scope, of: access.of, id: "scope" });
  }
  if (access.entry !== undefined) {
    const service = access.service === undefined ? {} : { service: access.service };
    return Object.freeze({ entry: access.entry, ...service, id: "scope" });
  }
  return Object.freeze({ service: access.service });
}

/** A stream's `access: { room }`, compiled; `undefined` for any other form. */
function roomAccess(access: StreamAccess | undefined): StreamRoomAccess | undefined {
  if (typeof access !== "object" || access.room === undefined) {
    return undefined;
  }
  const { room } = access;
  if (typeof room === "string") {
    return Object.freeze({ kind: "name", room });
  }
  if (typeof room === "object") {
    return Object.freeze({ kind: "prefix", prefix: room.prefix });
  }
  const computed = compileRoom(room as (payload: never) => string | null | undefined);
  return Object.freeze({
    kind: "computed",
    select: (scope: string | undefined) => computed(scope),
  });
}

/** What a service declares that its streams are checked against: what row-level access forms need, and its kinds. */
export interface StreamNeeds {
  readonly model: string | undefined;
  readonly hasPolicy: boolean;
  /** The kinds of principal the service admits, which a stream's own `kinds` narrow. */
  readonly kinds: readonly string[] | undefined;
}

const STREAM_OPTION_KEYS = ["seed", "kinds", "validate"];

/** One stream's entry in `defineService`'s `streams`, checked: its seed function, its kinds and when it validates. */
function checkStreamOptions(
  name: string,
  def: StreamDef,
  entry: unknown,
  serviceKinds: readonly string[] | undefined,
  fail: Fail,
): Pick<ServiceStream, "computeSeed" | "kinds" | "validate"> {
  const owner = `streams.${name}`;
  if (entry === undefined) {
    return { computeSeed: undefined, kinds: serviceKinds, validate: "always" };
  }
  if (!isRecord(entry)) {
    fail(`${owner} must be an object: { seed?, kinds?, validate? }`);
  }
  const unknownKey = Object.keys(entry).find((key) => !STREAM_OPTION_KEYS.includes(key));
  if (unknownKey !== undefined) {
    fail(
      `${owner} has an unknown option "${unknownKey}"; the options are ${STREAM_OPTION_KEYS.join(", ")}`,
    );
  }
  const { seed } = entry;
  if (seed !== undefined && typeof seed !== "function") {
    fail(`${owner}.seed must be a function of (scope, ctx) returning the seed's items`);
  }
  if (seed !== undefined && (def.seed ?? 0) > 0) {
    fail(
      `${owner}.seed computes the seed, but the contract's stream keeps the latest ${String(def.seed)} items as its seed; declare one of the two`,
    );
  }
  const { validate = "always" } = entry;
  if (validate !== "always" && validate !== "development") {
    fail(`${owner}.validate must be "always" or "development"`);
  }
  if (entry.kinds !== undefined && def.access === "public") {
    fail(
      `${owner}: the stream is "public", so kinds cannot narrow who may subscribe: a principal of a kind it left out would subscribe signed out. Leave kinds out, or give the stream an access form that needs a principal`,
    );
  }
  const kinds = kindsWithin(owner, entry.kinds, serviceKinds, fail);
  return { computeSeed: seed as AnyStreamSeed | undefined, kinds, validate };
}

function checkStream(
  name: string,
  def: StreamDef,
  needs: StreamNeeds,
  options: unknown,
  fail: Fail,
): ServiceStream {
  if (isHostServed(def) && options !== undefined) {
    fail(
      `streams.${name}: the stream is served by the room's host (serve: "host"), whose client pushes its items and keeps its seed: the server takes no options for it`,
    );
  }
  const access = engineForm(def.access);
  if (typeof access === "object" && "entry" in access && !needs.hasPolicy) {
    fail(
      `stream "${name}" uses entry access, which needs the service's access policy: declare model and access`,
    );
  }
  if (typeof access === "object" && "scope" in access && needs.model === undefined) {
    fail(
      `stream "${name}" uses scope access, but the service declares no model; a service without a model may only use "public", "authenticated" or { service } access`,
    );
  }
  return Object.freeze({
    name,
    item: def.item,
    scoped: isScopedStream(def),
    seed: def.seed ?? 0,
    ...checkStreamOptions(name, def, options, needs.kinds, fail),
    volatile: def.volatile === true,
    access,
    room: roomAccess(def.access),
    host: isHostServed(def),
  });
}

/**
 * The streams of a service, from its contract, with the access forms checked
 * against what it declares, and `defineService`'s `streams` option (a seed
 * function and kinds per stream) checked against the contract's streams.
 */
export function compileStreams(
  contract: AnyContract,
  needs: StreamNeeds,
  value: unknown,
  fail: Fail,
): ReadonlyMap<string, ServiceStream> {
  if (value !== undefined && !isRecord(value)) {
    fail(
      "streams must be an object of options per contract stream: { <stream>: { seed?, kinds?, validate? } }",
    );
  }
  const options = value ?? {};
  const unknownStream = Object.keys(options).find((name) => !Object.hasOwn(contract.streams, name));
  if (unknownStream !== undefined) {
    fail(`streams: "${unknownStream}" is not a stream of the contract`);
  }
  const streams = new Map<string, ServiceStream>();
  for (const [name, def] of Object.entries(contract.streams)) {
    const entry = Object.hasOwn(options, name) ? options[name] : undefined;
    streams.set(name, checkStream(name, def, needs, entry, fail));
  }
  return streams;
}
