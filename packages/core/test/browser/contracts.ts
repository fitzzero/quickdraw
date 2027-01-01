// What the browser tests' app is about: a project's tasks, live.

import { z } from "zod";
import { defineContract, mutation } from "../../src/index";

const task = z.object({ id: z.string(), projectId: z.string(), title: z.string() });

export const projectContract = defineContract("projectService", {
  entity: z.object({ id: z.string(), name: z.string(), ownerId: z.string() }),
  methods: {},
});

export const taskContract = defineContract("taskService", {
  entity: task,
  projections: { card: task },
  methods: {
    add: mutation({
      input: z.object({ projectId: z.string(), title: z.string() }),
      output: "entity",
    }),
  },
  collections: {
    board: { scope: "projectId", item: "card", order: [["id", "asc"]], index: ["title"] },
  },
});
