// The browser tests' app. Its settings are read as this module loads, which
// has to be after `browserTests` has set them.

import { defineApp } from "../../src/server/app/index";
import { initQuickdraw, inherit, members, owner, anyOf } from "../../src/server/index";
import { database } from "./testing";
import { projectContract, taskContract } from "./contracts";

/** What was set when this module loaded. */
export const loadedWith = {
  port: process.env.BACKEND_PORT,
  nodeEnv: process.env.NODE_ENV,
  own: process.env.QD_TEST_SETTING,
  realDatabase: process.env.TEST_DATABASE_URL,
};

const qd = initQuickdraw<{
  db: typeof database.db;
  principal: { userId: string; kind: "user" };
}>();

const projectService = qd.defineService(projectContract, {
  model: "project",
  access: anyOf(
    owner("ownerId"),
    members({ model: "projectMember", entry: "projectId", user: "userId", level: "role" }),
  ),
  methods: {},
});

const taskService = qd.defineService(taskContract, {
  model: "task",
  access: inherit({ from: projectContract, via: "projectId" }),
  collections: { board: { anchor: projectContract } },
  methods: {
    add: {
      access: { scope: "Moderate", of: projectContract, id: "projectId" },
      handler: ({ input, db }) => db.task.create({ data: input }),
    },
  },
});

export const app = defineApp(qd, {
  name: "browser",
  database,
  services: [projectService, taskService],
  signIn: { with: ["demo"] },
  routes: (express) => {
    express.get("/own", (_request, response) => {
      response.json("the app's");
    });
  },
});
