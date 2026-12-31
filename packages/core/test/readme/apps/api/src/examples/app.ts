// The README's example of what else an app may say of its server.

import * as database from "@project/db";
import { z } from "zod";
import { guests } from "../auth/guests";
import { qd } from "../quickdraw";
import { projectService } from "../services/project";
import { taskService } from "../services/task";

/** The app's own: whether the payments' provider signed this body, and what follows. */
declare function isSigned(body: Buffer | undefined, signature: string | undefined): boolean;
declare function bookPayment(payment: { readonly id: string }): Promise<void>;

const services = [projectService, taskService] as const;

// #region app
import { defineApp, rawBodyOf, validateRequest } from "@fitzzero/quickdraw-core/server/app";
import { requireSession, sessionOf } from "@fitzzero/quickdraw-core/server/auth";

const payment = z.object({ id: z.string() });

export const app = defineApp(qd, {
  name: "acme-tasks",
  database,
  services,
  // a function of the database, so that a test signs people in with its own
  signIn: ({ prisma }) => ({
    with: ["google", "demo", guests(prisma)],
    // who may: `email` is one that Google has verified, or null
    allow: ({ email }) => email?.endsWith("@example.com") ?? false,
    // what somebody new starts with, stored together with them or not at all
    onNewUser: ({ id }, tx) =>
      tx.project.create({ data: { name: "My first project", ownerId: id } }),
  }),
  // its own addresses, behind the sign-in's
  routes: (express, { keys }) => {
    express.post("/webhooks/payments", (req, res, next) => {
      // the very bytes that were signed: req.body written out again has others
      if (!isSigned(rawBodyOf(req), req.get("signature"))) {
        res.sendStatus(401);
        return;
      }
      // answers 400 by itself, with what is wrong with each field
      const body = validateRequest(payment, req.body, res);
      if (body !== undefined) {
        // `next` has the answer for errors: one line in the log, and never a word of it outside
        bookPayment(body).then(() => res.sendStatus(204), next);
      }
    });
    express.get("/me/name", requireSession(keys), (req, res) => {
      res.json(sessionOf(req).userId);
    });
  },
  // its own settings: a sentence for one that is wrong, and the server doesn't start
  problems: [(env) => (env.PAYMENTS_SECRET === undefined ? "PAYMENTS_SECRET is missing" : null)],
  // more pages that may ask, beside CLIENT_URL's and EXTRA_ALLOWED_ORIGINS': a host's previews
  allowedOrigins: () => [/^https:\/\/pr-\d+\.preview\.example\.com$/],
  // whatever else createServer takes
  server: { peers: true },
  // what an agent doesn't get
  mcp: { without: ["projectService"], exclude: ["taskService.create"] },
});
// #endregion
