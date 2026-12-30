import { defineContract, mutation } from "@fitzzero/quickdraw-core";
import { z } from "zod";

// #region move
// what players send each other over their links: the server never sees it
export interface Move {
  readonly x: number;
  readonly y: number;
}

// a page checks it, and has no schemas of the contracts: so this is a plain function
export function isMove(value: unknown): value is Move {
  const { x, y } = (value ?? {}) as Partial<Record<keyof Move, unknown>>;
  // not only typeof: JSON's 1e999 arrives as Infinity
  return Number.isFinite(x) && Number.isFinite(y);
}
// #endregion

export const match = defineContract("matchService", {
  describe: "Small matches whose players link to each other.",
  methods: {
    enterMatch: mutation({
      input: z.object({ matchId: z.string() }),
      output: z.boolean(),
      describe: "Joins the caller's socket to a match's room, and tells the players there.",
    }),
  },
  events: {
    // a socket id lives as long as its connection: a client joins again, and is announced
    // again, on every connection
    playerJoined: {
      payload: z.object({ matchId: z.string(), userId: z.string(), socketId: z.string() }),
      describe: "A player's socket joined the match: the players there link to it.",
    },
  },
});
