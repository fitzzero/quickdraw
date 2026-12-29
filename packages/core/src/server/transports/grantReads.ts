// The order of the reads of one user's grants on one node. A node reads a
// user's grants when `server.access.refresh` is called on it, when another
// node says it reloaded them, and when a socket of theirs connects while they
// change (`grants.ts`). Reads overlap, and may finish in another order than
// they began in. A read holds what was stored when it began or later, and each
// change this node hears of begins one while a socket of the user is here or a
// read of theirs is out, so the last of those is new enough:
//
// - it sets the grants, and so does a read that began after it;
// - one that began before it and finishes while it is still out, or after it
//   failed, may be out of date: it takes grants away at once, and gives none;
// - one that finishes after a later one did changes nothing.
//
// A connecting socket's second read is no change. It holds back the read of
// the change it follows neither while it is out nor when it failed. That change
// has none when another node's message found nobody here: the second read is
// the only one then, and sets the grants.
//
// A user with no read out takes no memory.

import { ACCESS_LEVELS, isAccessLevel } from "../../contract/access";
import type { ServiceGrants } from "../types";

/** Grants a socket holds: none when it was never given any. */
export type HeldGrants = ServiceGrants | null | undefined;

/** What a finished read may do: set the grants, only take some away, or nothing. */
export interface FinishedRead {
  readonly may: "set" | "lower" | "nothing";
  /** The grants to believe: what this read found, or what a later one did that finished before it. */
  readonly grants: ServiceGrants;
}

/** One read of a user's grants, from the moment it begins. */
export interface GrantRead {
  /** The read found `grants`. */
  done(grants: ServiceGrants): FinishedRead;
  /** The read failed. */
  failed(): void;
}

/** The reads of users' grants on one node. */
export interface GrantReads {
  /** Begins the read of a change: a reload on this node, or another node's message about one. */
  begin(userId: string): GrantRead;
  /** Begins a connecting socket's second read, which follows no change of its own. */
  beginAgain(userId: string): GrantRead;
  /** True while a read of the user's grants is out. */
  reading(userId: string): boolean;
}

interface UserReads {
  /** How many reads began, which of them is the latest of a change, and which the latest that finished. */
  begun: number;
  change: number;
  finished: number;
  out: number;
  found: ServiceGrants;
}

/** Creates the order of one node's reads. */
export function createGrantReads(): GrantReads {
  const users = new Map<string, UserReads>();
  const start = (userId: string, isChange: boolean): GrantRead => {
    const reads = users.get(userId) ?? { begun: 0, change: 0, finished: 0, out: 0, found: {} };
    users.set(userId, reads);
    reads.begun += 1;
    reads.out += 1;
    const turn = reads.begun;
    if (isChange) {
      reads.change = turn;
    }
    const end = (): void => {
      reads.out -= 1;
      if (reads.out === 0) {
        users.delete(userId);
      }
    };
    return {
      done(grants) {
        end();
        if (turn < reads.finished) {
          return { may: "nothing", grants: reads.found };
        }
        reads.finished = turn;
        reads.found = grants;
        return { may: turn >= reads.change ? "set" : "lower", grants };
      },
      failed: end,
    };
  };
  return Object.freeze({
    begin: (userId: string) => start(userId, true),
    beginAgain: (userId: string) => start(userId, false),
    reading: (userId: string) => users.has(userId),
  });
}

/** The lower of two levels; `undefined` when either is not one, which grants nothing. */
function lowerLevel(a: unknown, b: unknown): ServiceGrants[string] | undefined {
  if (!isAccessLevel(a) || !isAccessLevel(b)) {
    return undefined;
  }
  return ACCESS_LEVELS.indexOf(a) <= ACCESS_LEVELS.indexOf(b) ? a : b;
}

/** What `held` and `most` both grant: `held`, with every grant `most` lacks or has lower taken down to it. */
export function lowerGrants(held: HeldGrants, most: ServiceGrants): ServiceGrants {
  const kept: [string, ServiceGrants[string]][] = [];
  for (const [service, level] of Object.entries(held ?? {})) {
    const lower = Object.hasOwn(most, service) ? lowerLevel(level, most[service]) : undefined;
    if (lower !== undefined) {
      kept.push([service, lower]);
    }
  }
  return Object.fromEntries(kept);
}

/** True when `a` and `b` grant the same. */
export function sameGrants(a: HeldGrants, b: HeldGrants): boolean {
  const one = Object.entries(a ?? {});
  const other = b ?? {};
  return (
    one.length === Object.keys(other).length &&
    one.every(([service, level]) => Object.hasOwn(other, service) && other[service] === level)
  );
}
