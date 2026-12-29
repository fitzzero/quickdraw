/* eslint-disable */
// The reviewer's explorer for pull request #209 (entity rows). Untracked, never for the repository.
//
// Another model of the world than the planner's `explore.test.ts`:
//   - a chain of three (task -> list -> project), moves on both links, three tiers of fields;
//   - several rows in one check, two sockets of one user, one may connect (real handshake code) or go;
//   - the real grants code (`applySent`, `refreshGrants`, the passes, the order of reads);
//   - an access cache or none; a cluster's counter whose answers are stepped, or the process's clock;
//   - the re-send is stepped too: its claim, its read, its answer;
//   - content written by other nodes, whose frames reach whichever room the socket is in then;
//   - rows opened, left and opened again meanwhile;
//   - the page is the real client's: `applyEntityFrame`, `applyEntityResult`, `revokedEntity`.
//
// Checked at EVERY instant at which no access change is unanswered, not only at the end:
//   level held = level stored; fields on the page = fields of that level; nothing sent that was never allowed.
//
//   WORLD=one|cluster ONLYKINDS=role,grants,write BAN=<kinds> ONLY=<seed>
//   SEED=<n> RUNS=<n> EVENTS=<n> TROUBLE=none|fail|hang OUT=<file> SHOW=<n>
import { appendFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  applyEntityFrame,
  applyEntityResult,
  EMPTY_ENTITY,
  entityResultOf,
  heldRevision,
  isEntityFrame,
  revokedEntity,
  type EntityEntry,
} from "../../client/live/entities";
import { entityRoom, userRoom } from "../../contract/names";
import { defineContract } from "../../index";
import { createDispatcher, inherit, initQuickdraw, members, type Principal } from "../index";
import { createReplyMeter } from "../transports/ack";
import { followHandshakes, listenForGrants, refreshGrants } from "../transports/grants";
import { nodeGrants } from "../transports/grantState";
import { flushWrites } from "../uow/flush";
import { liveOf } from "./live";

const { env } = process;
const RUNS = Number(env.RUNS ?? "3000");
const SEED = Number(env.SEED ?? "1");
const EVENTS = Number(env.EVENTS ?? "4");
const TROUBLE = env.TROUBLE ?? "none";
const SHOW = Number(env.SHOW ?? "3");
const ONLY = env.ONLY; // one seed, with its trace
const BAN = new Set((env.BAN ?? "remove").split(",").filter(Boolean)); // kinds of events left out
const STRICT_LEAKS = env.LEAKS === "1";

const qd = initQuickdraw<{ db: object; principal: Principal }>();
const projectContract = defineContract("projectService", {
  entity: z.object({ id: z.string(), name: z.string() }),
});
const listContract = defineContract("listService", {
  entity: z.object({ id: z.string(), projectId: z.string() }),
});
const taskContract = defineContract("taskService", {
  entity: z.object({ id: z.string(), title: z.string(), budget: z.string(), notes: z.string() }),
  fields: { budget: "Moderate", notes: "Admin" },
});
const services = [
  qd.defineService(projectContract, {
    model: "project",
    access: members({ model: "projectMember", entry: "projectId", user: "userId", level: "role" }),
    methods: {},
  }),
  qd.defineService(listContract, {
    model: "list",
    access: inherit({ from: projectContract, via: "projectId" }),
    methods: {},
  }),
  qd.defineService(taskContract, {
    model: "task",
    access: inherit({ from: listContract, via: "listId" }),
    methods: {},
  }),
] as const;

type Level = "Read" | "Moderate" | "Admin";
const LEVELS: readonly Level[] = ["Read", "Moderate", "Admin"];
const FIELDS: Record<Level, readonly string[]> = {
  Read: ["id", "title"],
  Moderate: ["budget", "id", "title"],
  Admin: ["budget", "id", "notes", "title"],
};

interface Stored {
  /** `v` is the version of the title, `w` that of the tiered fields. */
  tasks: Record<string, { listId: string; v: number; w: number } | undefined>;
  lists: Record<string, string>;
  roles: Record<string, Level | undefined>;
  admin: boolean;
}
const levelIn = (s: Stored, t: string): Level | undefined => {
  if (s.tasks[t] === undefined) return undefined;
  if (s.admin) return "Admin";
  const list = s.tasks[t]?.listId ?? "";
  return s.roles[s.lists[list] ?? ""];
};

const rng = (seed: number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const ignore = (): void => undefined;
const logger = { debug: ignore, info: ignore, warn: ignore, error: ignore, child: () => logger } as never;
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
const strip = (t: string, { v, w }: { v: number; w: number }, level: Level): Record<string, string> => {
  const row: Record<string, string> = { id: t, title: `T${v}`, budget: `B${w}`, notes: `N${w}` };
  return Object.fromEntries(FIELDS[level].map((f) => [f, row[f] as string]));
};

interface Outcome {
  readonly bad: string | undefined;
  readonly soft: ReadonlySet<string>;
  readonly trace: readonly string[];
  readonly reads: number;
  readonly resent: number;
  readonly world: string;
}

async function play(seed: number): Promise<Outcome> {
  const random = rng(seed);
  const pick = <T,>(from: readonly T[]): T => from[Math.floor(random() * from.length)] as T;
  const chance = (p: number): boolean => random() < p;

  // Not MODE: vitest sets that one itself.
  const drawn = chance(0.5);
  const cluster = env.WORLD === undefined ? drawn : env.WORLD === "cluster";
  const cached = chance(0.4);
  const stored: Stored = {
    tasks: { t1: { listId: "l1", v: 1, w: 1 }, t2: { listId: "l1", v: 2, w: 2 }, t3: { listId: "l2", v: 3, w: 3 } },
    lists: { l1: "p1", l2: pick(["p1", "p2"]), l3: "p2" },
    roles: { p1: pick(LEVELS), p2: pick([...LEVELS, undefined]) },
    admin: chance(0.25),
  };
  let version = 3;
  let counter = 1_000_000_000_000_000 + 5_000_000_000_000_000; // above the clock
  let free = true;
  let steps: { name: string; run: () => void }[] = [];
  let reads = 0;
  let resent = 0;
  let trouble = TROUBLE === "none" ? 0 : 1;
  let troubled = false;
  let bad: string | undefined;
  const soft = new Set<string>();
  const trace: string[] = [];

  /** All states so far, and since which state each content version is stored. */
  const history: Stored[] = [structuredClone(stored)];
  const since = new Map<number, number>([[1, 0], [2, 0], [3, 0]]);
  const enter = (): number => history.push(structuredClone(stored)) - 1;

  const rowsOf = (model: string, args: any): object[] => {
    const ids: string[] = args.where?.id?.in ?? [];
    if (model === "task")
      return ids.filter((id) => stored.tasks[id] !== undefined).map((id) => {
        const { listId, v, w } = stored.tasks[id]!;
        return { id, listId, title: `T${v}`, budget: `B${w}`, notes: `N${w}` };
      });
    if (model === "list")
      return ids.filter((id) => stored.lists[id] !== undefined).map((id) => ({ id, projectId: stored.lists[id] }));
    if (model === "project") return ids.map((id) => ({ id, name: id }));
    if (model === "projectMember") {
      const projects: string[] = args.where?.projectId?.in ?? [];
      return projects.flatMap((projectId) =>
        stored.roles[projectId] === undefined ? [] : [{ projectId, userId: "bo", role: stored.roles[projectId] }],
      );
    }
    throw new Error(`no model ${model}`);
  };
  /** One round trip: it happens at one step, and its answer arrives at a later one. */
  const trip = <T,>(name: string, work: () => T): Promise<T> => {
    if (free) return Promise.resolve(work());
    return new Promise<T>((resolve, reject) => {
      steps.push({
        name,
        run() {
          if (trouble > 0 && !/^(grants|GET|NEXT|the other nodes)/.test(name) && chance(0.2)) {
            trouble -= 1;
            troubled = true;
            trace.push(`!! ${name} ${TROUBLE}s`);
            if (TROUBLE === "fail") steps.push({ name: `fail ${name}`, run: () => reject(new Error("down")) });
            return;
          }
          const value = work();
          steps.push({ name: `<- ${name}`, run: () => resolve(value) });
        },
      });
    });
  };
  /** The dispatcher's own sinks: a flush of the page's own node runs the real chain. */
  let chain: unknown;
  const storage = {
    findMany: (model: string, args: any = {}) => {
      reads += 1;
      const what = args.select !== undefined && "title" in args.select ? "ROW" : model;
      return trip(`${what}[${(args.where?.id?.in ?? args.where?.projectId?.in ?? []).join(",")}]`, () => rowsOf(model, args));
    },
    count: () => Promise.resolve(1),
    countStatements: async (fn: () => unknown) => ({ value: await fn(), statements: 0 }),
    onWrite: () => () => undefined,
    registerInterest: ignore,
    interestOf: () => [],
    inTransaction: () => false,
    unitOfWork: {
      attach: (sink: unknown) => { chain = sink; return ignore; },
      begin: () => { throw new Error("the explorer writes nothing itself"); },
    },
  } as never;

  const dispatcher = createDispatcher({
    services, db: {}, storage, logger, changeLog: false, ...(cached ? { access: { cacheMs: 3_600_000 } } : {}),
  } as never);
  const live = liveOf(dispatcher)!;

  /* ------------------------------------------------- a socket server's parts */
  const nodeEvents = new Map<string, (payload: unknown, answer: (v: unknown) => void) => void>();
  const connections: ((socket: unknown) => void)[] = [];
  const rooms = new Map<string, Set<string>>();
  const sockets = new Map<string, any>();
  const io = {
    on: (event: string, handler: any) => (event === "connection" ? connections.push(handler) : nodeEvents.set(event, handler)),
    sockets: { adapter: { rooms }, sockets },
    adapter: () => undefined,
    to: (names: string | string[]) => ({
      emit(event: string, frame: any) {
        if (event !== "qd:e") return;
        const sids = new Set([names].flat().flatMap((room) => [...(rooms.get(room) ?? [])]));
        for (const sid of sids) pages.find((page) => page.id === sid)?.arrive(frame, "a flush here");
      },
    }),
    local: { to: () => ({ emit: ignore }) },
  } as never;
  const client = {
    isReady: true,
    sendCommand: ([command]: string[]) =>
      trip<unknown>(command === "GET" ? "GET" : "NEXT", () => (command === "GET" ? String(counter) : [String((counter += 1)), 1])),
  };
  const broadcasts = {
    broadcast: () => trip<void>("the other nodes", ignore),
    degraded: () => false,
    close: ignore,
  };
  live.attach(io, { local: () => !cluster }, { client, timeoutMs: 60_000 } as never, broadcasts as never);
  const load = (): Promise<any> => trip("grants", () => (stored.admin ? { taskService: "Admin" } : {}));
  const node = nodeGrants({ io, load: load as never, logger, live: live as never });
  listenForGrants(node);
  const authenticate = followHandshakes(node, async () => ({ userId: "bo", serviceAccess: await load() }) as never);

  /* ---------------------------------------------------------------- a page */
  const pages: ReturnType<typeof makePage>[] = [];
  function makePage(id: string, principal: unknown, seen = true) {
    const listeners: [string, (...args: any[]) => void][] = [];
    const own = new Set<string>();
    const entries = new Map<string, EntityEntry>();
    const held = new Set<string>();
    /** Rows with a subscribe under way. */
    const asking = new Map<string, number>();
    /** Rows asked for again while a first ask was out: what their page shows is not looked at. */
    const muddled = new Set<string>();
    const holding = new Map<string, object>();
    const entry = (t: string): EntityEntry => entries.get(t) ?? EMPTY_ENTITY;
    const socket: any = {
      id, connected: true, conn: { readyState: "open", once: ignore, off: ignore },
      data: { principal, protocol: 5 },
      on: (event: string, fn: any) => listeners.push([event, fn]),
      join(room: string) { own.add(room); rooms.set(room, (rooms.get(room) ?? new Set()).add(id)); },
      leave(room: string) { own.delete(room); rooms.get(room)?.delete(id); },
      emit(event: string, frame: any) {
        if (!socket.connected) { bad ??= `a frame was sent to a socket that is gone`; return; }
        if (event === "qd:e" && isEntityFrame(frame)) arrive(frame, "re-send");
        if (event === "qd:revoked" && frame.kind === "entity") {
          trace.push(`   ${id} hears that ${frame.id} is over`);
          if (held.has(frame.id)) entries.set(frame.id, revokedEntity(entry(frame.id)));
        }
      },
    };
    const arrive = (frame: any, from: string): void => {
      if (from === "re-send") resent += 1;
      trace.push(`   ${id} gets ${frame.id} by ${from}: ${frame.t} ${Object.values(frame.d ?? {}).join(" ")} @${cluster ? frame.rev - 6e15 : "clock"}`);
      allowed(frame.id, frame.d, `${from}`);
      if (!held.has(frame.id)) return;
      const applied = applyEntityFrame(entry(frame.id), frame);
      entries.set(frame.id, applied.entry);
      if (applied.request) steps.push({ name: `${id} asks for ${frame.id} again`, run: () => { if (socket.connected && held.has(frame.id)) page.open([frame.id]); } });
    };
    /** Was every field of this content allowed at some moment since it is stored? */
    const allowed = (t: string, d: Record<string, string> | undefined, from: string): void => {
      if (d === undefined) return;
      const over = Object.keys(d).filter((f) => {
        if (f === "id") return false;
        const states = history.slice(since.get(Number(String(d[f]).slice(1))) ?? 0);
        return !LEVELS.some((level) => FIELDS[level].includes(f) && states.some((s) => levelIn(s, t) === level));
      });
      if (over.length > 0) {
        const quiet = inFlight.size === 0 && !grantsLate;
        const what = `${from}: ${quiet ? "nothing in flight, yet " : "while a change is in flight, "}the page got content it could never see`;
        if (quiet || STRICT_LEAKS) bad ??= what;
        soft.add(what);
        trace.push(`   ~~ ${what}: ${t} ${over.join(",")}`);
      }
    };
    const call = (event: string, ...args: unknown[]): void => {
      for (const [name, fn] of [...listeners]) if (name === event) fn(...args);
    };
    const page = {
      id, socket, entries, held, asking, muddled, own, call, entry, arrive,
      level: (t: string): Level | undefined => LEVELS.find((level) => own.has(entityRoom("taskService", t, level))),
      open(ts: readonly string[]) {
        for (const t of ts) {
          if (!held.has(t)) { holding.set(t, {}); asking.set(t, 0); }
          held.add(t);
          asking.set(t, (asking.get(t) ?? 0) + 1);
        }
        const revs = ts.map((t) => heldRevision(entry(t)));
        const from = history.length - 1;
        const tokens = ts.map((t) => holding.get(t));
        call("qd:sub", { s: "taskService", ids: ts, revs }, (reply: any) => {
          ts.forEach((t, n) => {
            if (!held.has(t) || holding.get(t) !== tokens[n]) return;
            asking.set(t, (asking.get(t) ?? 1) - 1);
            const result = reply.ok ? entityResultOf(reply.r[n]) : { ok: false as const, e: reply.e };
            trace.push(`   ${id} is answered ${t}: ${(result as any).ok ? Object.values((result as any).d ?? { nm: "nm" }).join(" ") : (result as any).e.code}`);
            if ((result as any).ok) allowed(t, (result as any).d, "an answer to a subscribe");
            const applied = applyEntityResult(entry(t), result as never, 0);
            entries.set(t, applied.entry);
            if (applied.request) steps.push({ name: `${id} asks for ${t} again`, run: () => { if (socket.connected && held.has(t)) page.open([t]); } });
            if (!(result as any).ok && (result as any).e.code === "FORBIDDEN" && !troubled) {
              // Refused: it must have been refusable at some moment since it asked, or access kept moving.
              if (!history.slice(Math.max(0, from)).some((s) => levelIn(s, t) === undefined)) soft.add("a subscribe refused though access was there all along");
            }
          });
        });
      },
      leave(t: string, keep = false) { held.delete(t); if (!keep) entries.delete(t); call("qd:unsub", { s: "taskService", ids: [t] }); },
      go() {
        socket.connected = false;
        for (const room of [...own]) socket.leave(room);
        sockets.delete(id);
        call("disconnect");
      },
    };
    if (seen) enterServer(page);
    return page;
  }
  function enterServer(page: any): void {
    sockets.set(page.id, page.socket);
    page.socket.join(userRoom("bo"));
    live.extension(page.socket as never, { dispatcher, logger, meter: createReplyMeter(true) } as never);
    pages.push(page);
  }

  /* --------------------------------------------- what is true at any instant */
  /** The access changes that are stored, and that this server has not answered yet. */
  const inFlight = new Set<string>();
  /** Rows deleted once: only what is held is looked at once all is through. */
  const gone = new Set<string>();
  const instant = (when: string): void => {
    if (inFlight.size > 0 || (grantsLate && steps.length > 0)) return;
    for (const page of pages) {
      if (!page.socket.connected) continue;
      // A socket that connected during a reload of grants reads them once more, which no change waits for.
      if (page.id === "s3" && steps.length > 0) continue;
      for (const t of ["t1", "t2", "t3"]) {
        if ((page.asking.get(t) ?? 0) > 0 || page.muddled.has(t)) continue;
        // A deleted row's subscribers stay in its room.
        if (stored.tasks[t] === undefined || gone.has(t)) continue;
        const has = page.level(t);
        const wants = levelIn(stored, t);
        const recorded = page.socket.data.entities?.taskService?.[t]?.level;
        if (recorded !== has) bad ??= `${when}: ${page.id} is recorded at ${recorded} and in the room of ${has} for ${t}`;
        if (has !== undefined && has !== wants) bad ??= `${when}: ${page.id} holds ${t} at ${has}, ${wants ?? "nothing"} is stored`;
        if (!page.held.has(t)) { if (has !== undefined) bad ??= `${when}: ${page.id} left ${t} and still holds it`; continue; }
        const data = page.entry(t).data as Record<string, string> | undefined;
        if (has === undefined) {
          if (data !== undefined) bad ??= `${when}: ${page.id} still shows ${t}, which is over`;
          continue;
        }
        if (data === undefined && page.entry(t).error?.code === "FORBIDDEN") { soft.add("holds, and was told no (finding 4)"); continue; }
        if (data === undefined) { if (!troubled) bad ??= `${when}: ${page.id} holds ${t} at ${has} and shows nothing`; continue; }
        const fields = Object.keys(data).sort().join();
        if (fields !== FIELDS[has].join() && !troubled) bad ??= `${when}: ${page.id} shows ${fields} of ${t} at ${has}`;
      }
    }
  };

  /* ----------------------------------------------------------- what happens */
  let n = 0;
  /** Set once another node's message about grants was heard: it is answered before the grants are read here. */
  let grantsLate = false;
  interface What {
    readonly store: () => void;
    /** What the tracked client records of it, for a flush of the page's own node. */
    readonly write: () => object;
    /** What another node broadcasts; none for content. */
    readonly said?: { readonly service: string; readonly id?: string; readonly userId?: string; readonly removed?: boolean };
    /** The row whose frames go out once every node answered. */
    readonly row?: string;
  }
  /** Each other node's flushes run one after another, as this one's do. */
  const queues: Record<string, Promise<void>> = { B: Promise.resolve(), C: Promise.resolve() };
  const flushElsewhere = (node: string, key: string, { said, row }: What): void => {
    const rev = (counter += 1);
    queues[node] = queues[node]!.then(async () => {
      if (said !== undefined) {
        const sent = { ...said, rev, removed: said.removed === true, deployment: "quickdraw" };
        await new Promise<void>((resolve) => {
          steps.push({ name: `hear ${key}`, run: () => nodeEvents.get("quickdraw:access-changed")!(sent, () => resolve()) });
        });
      }
      inFlight.delete(key);
      trace.push(`   ${key} is answered`);
      if (row === undefined) return;
      const read = await new Promise<{ v: number; w: number } | undefined>((resolve) => {
        steps.push({ name: `flush of ${key} reads`, run: () => resolve(stored.tasks[row] && { ...stored.tasks[row]! }) });
      });
      if (read === undefined && said?.removed !== true) return;
      await new Promise<void>((resolve) => {
        steps.push({
          name: `flush of ${key} sends ${read === undefined ? "its removal" : `T${read.v} N${read.w}`} @${rev - 6e15}`,
          run() {
            for (const level of LEVELS)
              for (const sid of [...(rooms.get(entityRoom("taskService", row, level)) ?? [])])
                pages.find((page) => page.id === sid)?.arrive(read === undefined ? { t: "r", s: "taskService", id: row, rev } : { t: "u", s: "taskService", id: row, rev, d: strip(row, read, level) }, "a flush");
            resolve();
          },
        });
      });
    });
  };
  const flushHere = async (key: string, { write }: What): Promise<void> => {
    await flushWrites([write()] as never, { sink: chain, requestId: key, transport: "internal" } as never, logger);
    inFlight.delete(key);
    trace.push(`   ${key} is through`);
  };
  /** Changes that wait for the next one this node flushes, whose listener makes them. */
  const inner: { key: string; what: What }[] = [];
  dispatcher.access.onAccessChanged(async () => {
    const next = inner.shift();
    if (next === undefined) return;
    trace.push(`   a listener makes ${next.key}`);
    next.what.store();
    enter();
    inFlight.add(next.key);
    await flushHere(next.key, next.what);
  });
  const happen = (name: string, what: What): string => {
    const key = `${name}#${(n += 1)}`;
    const node = cluster ? pick(["here", "B", "C"]) : "here";
    if (what.said !== undefined && !BAN.has("inner") && chance(0.12)) {
      inner.push({ key, what });
      return `${key} by a listener`;
    }
    steps.push({
      name: `store ${key} (${node})`,
      run() {
        what.store();
        enter();
        if (what.said !== undefined) inFlight.add(key);
        steps.push({
          name: `flush ${key}`,
          run: () => (node === "here" ? void flushHere(key, what) : flushElsewhere(node, key, what)),
        });
      },
    });
    return key;
  };

  const KINDS: Record<string, () => string> = {
    role: () => {
      const project = pick(["p1", "p2"]);
      const to = pick([undefined, ...LEVELS]);
      let before: Level | undefined;
      const row = (role: Level | undefined) => ({ projectId: project, userId: "bo", role });
      return happen(`role ${project}=${to ?? "none"}`, {
        store() { before = stored.roles[project]; stored.roles[project] = to; },
        write: () =>
          before === undefined
            ? { model: "projectMember", id: `m-${project}`, op: to === undefined ? "delete" : "create", fields: ["projectId", "userId", "role"], ...(to === undefined ? { before: row("Read") } : { after: row(to) }) }
            : to === undefined
              ? { model: "projectMember", id: `m-${project}`, op: "delete", fields: [], before: row(before) }
              : { model: "projectMember", id: `m-${project}`, op: "update", fields: ["role"], before: { role: before }, after: row(to) },
        said: { service: "projectService", id: project, userId: "bo" },
      });
    },
    // Somebody else's role: this server hears of it, and nothing of bo's changes.
    other: () => {
      const project = pick(["p1", "p2"]);
      const row = { projectId: project, userId: "cy", role: "Read" };
      return happen("other", {
        store: ignore,
        write: () => ({ model: "projectMember", id: "m-cy", op: "update", fields: ["role"], before: { role: "Admin" }, after: row }),
        said: { service: "projectService", id: project, userId: "cy" },
      });
    },
    // A membership written without its values: any row of the service, for everyone.
    any: () => {
      const project = pick(["p1", "p2"]);
      const to = pick([undefined, ...LEVELS]);
      return happen(`any ${project}=${to ?? "none"}`, {
        store() { stored.roles[project] = to; },
        write: () => ({ model: "projectMember", id: `m-${project}`, op: "update", fields: ["*"] }),
        said: { service: "projectService" },
      });
    },
    moveTask: () => {
      const t = pick(["t1", "t2", "t3"]);
      const to = pick(["l1", "l2", "l3"]);
      let from = "";
      return happen(`move ${t}>${to}`, {
        store() {
          const task = stored.tasks[t];
          from = task?.listId ?? "l1";
          if (task !== undefined) task.listId = to;
        },
        write: () => ({ model: "task", id: t, op: "update", fields: ["listId"], before: { listId: from }, after: { listId: to } }),
        said: { service: "taskService", id: t },
        row: t,
      });
    },
    moveList: () => {
      const l = pick(["l1", "l2", "l3"]);
      const to = pick(["p1", "p2"]);
      let from = "";
      return happen(`move ${l}>${to}`, {
        store() { from = stored.lists[l]!; stored.lists[l] = to; },
        write: () => ({ model: "list", id: l, op: "update", fields: ["projectId"], before: { projectId: from }, after: { projectId: to } }),
        said: { service: "listService", id: l },
      });
    },
    grants: () => {
      const to = !stored.admin && chance(0.5) ? true : chance(0.5);
      const here = chance(0.4);
      const key = `grants ${to}${here ? " here" : ""}#${(n += 1)}`;
      steps.push({
        name: `store ${key}`,
        run() {
          stored.admin = to;
          enter();
          inFlight.add(key);
          const done = (): void => { inFlight.delete(key); trace.push(`   ${key} is answered`); };
          if (here) {
            steps.push({
              name: `reload ${key}`,
              run: () => void refreshGrants({ ...node, probe: { local: () => !cluster }, broadcasts } as never, "bo").then(done, done),
            });
          } else {
            // The other node read them at some moment since; the message carries that.
            steps.push({
              name: `the other node reads ${key}`,
              run() {
                const sent = { userId: "bo", serviceAccess: stored.admin ? { taskService: "Admin" } : {}, deployment: "quickdraw" };
                steps.push({ name: `hear ${key}`, run: () => { grantsLate = true; nodeEvents.get("quickdraw:grants")!(sent, done); } });
              },
            });
          }
        },
      });
      return key;
    },
    write: () => {
      const t = pick(["t1", "t2", "t3"]);
      const wide = chance(0.5);
      return happen(`write ${wide ? "all" : "the title"} of ${t}`, {
        store() {
          const task = stored.tasks[t];
          if (task === undefined) return;
          version += 1;
          task.v = version;
          if (wide) task.w = version;
          since.set(version, history.length);
        },
        write: () => ({ model: "task", id: t, op: "update", fields: wide ? ["title", "budget", "notes"] : ["title"], before: {}, after: {} }),
        row: t,
      });
    },
    // Deleted, and perhaps created again with the same id, in another list.
    remove: () => {
      const t = pick(["t1", "t2", "t3"]);
      const to = pick(["l1", "l2", "l3"]);
      gone.add(t);
      let listId = "l1";
      const key = happen(`delete ${t}`, {
        store() { listId = stored.tasks[t]?.listId ?? "l1"; stored.tasks[t] = undefined; },
        write: () => ({ model: "task", id: t, op: "delete", fields: [], before: { listId } }),
        said: { service: "taskService", id: t, removed: true },
        row: t,
      });
      if (chance(0.7)) {
        happen(`create ${t} in ${to}`, {
          store() {
            if (stored.tasks[t] !== undefined) return;
            version += 1;
            since.set(version, history.length);
            stored.tasks[t] = { listId: to, v: version, w: version };
          },
          write: () => ({ model: "task", id: t, op: "create", fields: ["id", "listId", "title", "budget", "notes"], after: { listId: to } }),
          said: { service: "taskService", id: t },
          row: t,
        });
      }
      return key;
    },
    open: () => {
      const t = pick(["t1", "t2", "t3"]);
      steps.push({ name: `s1 opens ${t}, unless it has it`, run: () => { if (pages[0]!.socket.connected && !pages[0]!.held.has(t)) pages[0]!.open([t]); } });
      return `open ${t}`;
    },
    again: () => {
      const t = pick(["t1", "t2", "t3"]);
      steps.push({ name: `s1 leaves ${t} and opens it again`, run: () => { if (pages[0]!.socket.connected) { pages[0]!.leave(t); pages[0]!.open([t]); } } });
      return `again ${t}`;
    },
    leave: () => {
      const t = pick(["t1", "t2", "t3"]);
      steps.push({ name: `s1 leaves ${t}`, run: () => { if (pages[0]!.socket.connected) pages[0]!.leave(t); } });
      return `leave ${t}`;
    },
    refresh: () => {
      const t = pick(["t1", "t2", "t3"]);
      steps.push({ name: `s1 asks for ${t} again`, run: () => { if (pages[0]!.socket.connected && pages[0]!.held.has(t)) pages[0]!.open([t]); } });
      return `refresh ${t}`;
    },
    away: () => {
      const t = pick(["t1", "t2", "t3"]);
      steps.push({ name: `s1 leaves ${t} and keeps what it had`, run: () => { if (pages[0]!.socket.connected && pages[0]!.held.has(t)) pages[0]!.leave(t, true); steps.push({ name: `s1 is back at ${t}`, run: () => { if (pages[0]!.socket.connected && !pages[0]!.held.has(t)) pages[0]!.open([t]); } }); } });
      return `away ${t}`;
    },
    go: () => {
      steps.push({ name: "s2 goes", run: () => { if (pages[1]!.socket.connected) pages[1]!.go(); } });
      return "s2 goes";
    },
    connect: () => {
      steps.push({
        name: "s3 connects",
        run() {
          const page = makePage("s3", null, false);
          void authenticate({ transport: "socket", socket: page.socket } as never).then((principal) => {
            page.socket.data.principal = principal;
            enterServer(page);
            for (const handler of connections) handler(page.socket);
            page.open(["t1", "t2", "t3"]);
          }, ignore);
        },
      });
      return "s3 connects";
    },
  };

  /* ------------------------------------------------------------- one order */
  const grantsNow = stored.admin ? { taskService: "Admin" } : {};
  makePage("s1", { userId: "bo", serviceAccess: grantsNow }).open(["t1", "t2", "t3"]);
  makePage("s2", { userId: "bo", serviceAccess: grantsNow }).open(["t2", "t3"]);
  await settle();
  instant("at the start");
  free = false;
  trace.length = 0;
  const kinds = Object.keys(KINDS).filter((kind) => !BAN.has(kind));
  const start = JSON.stringify(stored);
  const events: string[] = [];
  let singles = new Set<string>();
  for (let left = EVENTS; left > 0; left -= 1) {
    // Access changes twice as often as the rest.
    let kind = env.ONLYKINDS !== undefined ? pick(env.ONLYKINDS.split(",")) : chance(0.6) ? pick(["role", "moveTask", "moveList", "grants"].filter((k) => !BAN.has(k))) : pick(kinds);
    if ((kind === "go" || kind === "connect") && singles.has(kind)) kind = "role";
    singles.add(kind);
    events.push(KINDS[kind]!());
  }
  // A listener's change needs one it hears of.
  if (inner.length > 0) events.push(KINDS.other!());
  let guard = 0;
  while (steps.length > 0) {
    if ((guard += 1) > 3000) { bad ??= "it never ends"; break; }
    const [step] = steps.splice(Math.floor(random() * steps.length), 1);
    trace.push(step!.name);
    step!.run();
    await settle();
    instant(`after "${step!.name}"`);
    if (bad !== undefined) break;
  }
  if (bad === undefined && TROUBLE !== "hang") {
    if (inFlight.size > 0) bad = `never answered: ${[...inFlight].join()}`;
    for (const page of pages) {
      if (!page.socket.connected) continue;
      for (const t of page.held) {
        if (page.muddled.has(t) || stored.tasks[t] === undefined) continue;
        const wants = levelIn(stored, t);
        if (page.level(t) !== undefined && page.level(t) !== wants) bad ??= `at the end ${page.id} holds ${t} at ${page.level(t)}, ${wants ?? "nothing"} is stored`;
        if (page.level(t) === undefined) {
          if (!troubled && !history.some((s) => levelIn(s, t) === undefined)) {
            // A torn check may join parts of different moments: say so, apart.
            soft.add("ended though every state gave access");
          }
          continue;
        }
        const data = page.entry(t).data as Record<string, string> | undefined;
        if (data === undefined && page.entry(t).error?.code === "FORBIDDEN") { soft.add("holds, and was told no (finding 4)"); continue; }
        const want = JSON.stringify(strip(t, stored.tasks[t]!, page.level(t)!));
        const shown = data && JSON.stringify(Object.fromEntries(FIELDS[page.level(t)!].map((f) => [f, data[f]])));
        if (!troubled && shown !== want) bad ??= `at the end ${page.id} shows ${JSON.stringify(data)}, stored is ${want}`;
      }
    }
  }
  // Every socket goes: nothing of them may be left to look up.
  if (bad === undefined) {
    for (const page of pages) if (page.socket.connected) page.go();
    await settle();
    const before = reads;
    free = true;
    nodeEvents.get("quickdraw:access-changed")!({ service: "projectService", deployment: "quickdraw" }, ignore);
    nodeEvents.get("quickdraw:access-changed")!({ service: "taskService", deployment: "quickdraw" }, ignore);
    await settle();
    if (reads !== before) bad = "a socket that went is still looked up";
  }
  return {
    bad, soft, trace, reads, resent,
    world: `seed ${seed} ${cluster ? "cluster" : "one"}${cached ? " cache" : ""} ${start} ${events.join(" + ")}`,
  };
}

describe("the reviewer's world", () => {
  it(`ends right (${RUNS} orders of ${EVENTS} events, trouble: ${TROUBLE})`, { timeout: 3_600_000 }, async () => {
    if (ONLY !== undefined) {
      const { bad, world, trace, soft } = await play(Number(ONLY));
      const text = `${world}\n${trace.join("\n")}\n=> ${bad ?? "fine"} ${[...soft].join("; ")}\n`;
      if (env.OUT !== undefined) appendFileSync(env.OUT, text);
      else console.log(text);
      return;
    }
    const found = new Map<string, number>();
    const softly = new Map<string, number>();
    const examples: string[] = [];
    const softExamples = new Map<string, string>();
    let reads = 0;
    let resent = 0;
    for (let at = 0; at < RUNS; at += 1) {
      const outcome = await play(SEED + at);
      reads += outcome.reads;
      resent += outcome.resent;
      for (const what of outcome.soft) {
        softly.set(what, (softly.get(what) ?? 0) + 1);
        if (!softExamples.has(what)) softExamples.set(what, `${what}: ${outcome.world.split(" ").slice(0, 2).join(" ")}`);
      }
      if (outcome.bad !== undefined) {
        const what = outcome.bad.replace(/after ".*"/, "at an instant").replace(/\bs\d\b/g, "s").replace(/\bt\d\b/g, "t").replace(/#\d+/g, "").replace(/\{.*\}/g, "{}").replace(/never answered: .*/, "never answered");
        found.set(what, (found.get(what) ?? 0) + 1);
        if (env.SEEDS !== undefined) appendFileSync(env.SEEDS, `${SEED + at}\t${what}\n`);
        if (examples.length < SHOW) examples.push(`${outcome.bad}\n  ${outcome.world}\n    ${outcome.trace.join("\n    ")}`);
      }
    }
    const total = [...found.values()].reduce((a, b) => a + b, 0);
    const summary = [
      `RUNS=${RUNS} SEED=${SEED} EVENTS=${EVENTS} TROUBLE=${TROUBLE} BAN=${[...BAN]}: ${total} wrong; ${reads} reads, ${resent} re-sent`,
      ...[...found].sort((a, b) => b[1] - a[1]).map(([what, count]) => `  ${count} x ${what}`),
      ...[...softly].map(([what, count]) => `  (${count} x ${what}; e.g. ${softExamples.get(what)})`),
    ].join("\n");
    console.log(summary);
    if (env.OUT !== undefined) appendFileSync(env.OUT, `${summary}\n`);
    expect(total, `${summary}\n\n${examples.join("\n\n")}`).toBe(0);
  });
});
