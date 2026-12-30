// The README's example of a service that opens and closes what it holds in memory.

import { defineContract, mutation } from "@fitzzero/quickdraw-core";
import { taskSchema } from "@project/shared";
import { z } from "zod";
import type { db as client } from "@project/db";
import { qd } from "../../quickdraw";

const draft = defineContract("draftService", {
  describe: "Titles that people are typing.",
  entity: taskSchema,
  methods: {
    type: mutation({
      input: z.object({ id: z.string(), title: z.string() }),
      output: z.boolean(),
      describe: "Keeps a title that somebody is typing.",
    }),
  },
});

interface Draft {
  readonly by: string;
  readonly title: string;
}

/** What people type, in memory until it is stored. */
function createDrafts(db: typeof client) {
  const typed = new Map<string, Draft>();
  return {
    set: (id: string, entry: Draft) => {
      typed.set(id, entry);
    },
    forget: (userId: string) => {
      for (const [id, { by }] of typed) {
        if (by === userId) {
          typed.delete(id);
        }
      }
    },
    store: async () => {
      const entries = [...typed];
      typed.clear();
      await db.$transaction(async (tx) => {
        for (const [id, { title }] of entries) {
          await tx.task.updateMany({ where: { id }, data: { title } });
        }
      });
    },
  };
}

// #region start
let drafts: ReturnType<typeof createDrafts> | undefined;

export const draftService = qd.defineService(draft, {
  model: "task",
  // once in each server, before anybody can reach it
  onStart: ({ db, ctx }) => {
    const opened = createDrafts(db);
    drafts = opened;
    // a timer runs outside the start's unit of work, so what it writes needs a qd.run of its own
    const timer = setInterval(() => {
      qd.run(() => opened.store()).catch((error: unknown) => {
        ctx.log.error("storing the drafts failed", { error: String(error) });
      });
    }, 60_000);
    // when the server stops, while its pages are still connected
    return async () => {
      clearInterval(timer);
      await opened.store();
    };
  },
  // somebody has signed out everywhere, or their account is gone
  onDisconnectUser: ({ userId, sessionId }) => {
    if (sessionId === undefined) {
      drafts?.forget(userId);
    }
  },
  methods: {
    type: {
      access: { service: "Moderate" },
      handler: ({ input, ctx }) => {
        drafts?.set(input.id, { by: ctx.principal.userId, title: input.title });
        return drafts !== undefined;
      },
    },
  },
});
// #endregion
