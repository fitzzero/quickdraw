import { createDispatcher } from "@fitzzero/quickdraw-core/server";
import { db } from "./db.js";
import { messageService } from "./services/message.js";

/** Runs the jobs, without a socket. */
export const jobs = createDispatcher({
  services: [messageService],
  db,
  onCall: async ({ method }) => {
    await db.jobRun.create({ data: { method } });
  },
});
