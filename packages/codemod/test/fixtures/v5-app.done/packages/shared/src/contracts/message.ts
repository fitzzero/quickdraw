import { crud, defineContract, mutation } from "@fitzzero/quickdraw-core";
import { z } from "zod";

const message = z.object({
  id: z.string(),
  taskId: z.string(),
  authorId: z.string(),
  text: z.string(),
});

export const messageContract = defineContract("messageService", {
  describe: "What people say about a task.",
  entity: message,
  methods: {
    ...crud.contract({ entity: message, get: true, list: { filter: ["taskId"] } }),
    post: mutation({
      describe: "Writes a message. Its sender makes the id, so sending it again writes nothing twice.",
      input: message.partial({ id: true }).omit({ authorId: true }),
      output: "entity",
    }),
  },
  collections: {
    mine: {
      describe: "What a user wrote.",
      scope: "authorId",
      item: "entity",
      order: [["id", "asc"]],
    },
  },
  channels: {
    typing: {
      describe: "Somebody is writing.",
      payload: z.object({ taskId: z.string() }),
      requires: { room: ({ taskId }) => `task:${taskId}` },
    },
  },
});
