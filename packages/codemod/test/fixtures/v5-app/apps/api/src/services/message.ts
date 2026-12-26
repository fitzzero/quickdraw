import { crud, resolver } from "@fitzzero/quickdraw-core/server";
import type { Prisma } from "@prisma/client";
import { messageContract, taskContract } from "@project/shared";
import { levelsOfTeam } from "../levels.js";
import { defineService } from "../quickdraw.js";

const kit = crud.handlers(messageContract, {
  access: { get: { entry: "Read" }, list: "authenticated" },
});

/** Counts a message on its task, in the transaction that writes it. */
async function count(tx: Prisma.TransactionClient, taskId: string): Promise<void> {
  await tx.task.update({ where: { id: taskId }, data: { messages: { increment: 1 } } });
}

export const messageService = defineService(messageContract, {
  model: "message",
  access: resolver({ levelsFor: levelsOfTeam }),
  methods: {
    ...kit,
    list: { ...kit.list, share: "all" },
    post: {
      access: { scope: "Read", of: taskContract, id: "taskId" },
      handler: async ({ input, ctx, db }) =>
        await db.$transaction(async (tx) => {
          await count(tx, input.taskId);
          return await tx.message.create({ data: { ...input, authorId: ctx.principal.userId } });
        }),
    },
  },
  collections: { mine: { scopeAccess: "self" } },
  channels: { typing: () => undefined },
});
