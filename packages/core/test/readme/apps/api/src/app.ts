import { defineApp } from "@fitzzero/quickdraw-core/server/app";
import * as database from "@project/db";
import { qd } from "./quickdraw";
import { labelService } from "./services/label";
import { projectService } from "./services/project";
import { taskService } from "./services/task";

export const app = defineApp(qd, {
  // in its traces, and for agents
  name: "acme-tasks",
  // a test hands in another one
  database,
  services: [labelService, projectService, taskService],
  // each is offered once its two keys are set, and the demo to developers alone
  signIn: { with: ["google", "discord", "github", "demo"] },
  // a developer's own settings: whatever is set already stays
  envFiles: [new URL("../../../.env.local", import.meta.url)],
});
