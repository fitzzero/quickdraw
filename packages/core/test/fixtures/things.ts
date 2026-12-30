// The service of `thingContract` (`contracts.ts`): the fixture app's tasks once more, with a field of each kind that somebody
// changes in a form. Give it to the app of a test: `e2e.start({ services: [thingService] })`.

import { QuickdrawError } from "../../src/index";
import { qd } from "../../src/server/emit/__tests__/live";
import { inherit } from "../../src/server/index";
import { projectContract, thingContract } from "./contracts";

/** Refuses the title "taken" as an app does that has a sentence for one field. */
function checkTitle({ title }: { readonly title?: string | undefined }): void {
  if (title === "taken") {
    throw new QuickdrawError("VALIDATION", "Taken", {
      issues: [{ path: ["title"], message: "That title is taken" }],
    });
  }
}

export const thingService = qd.defineService(thingContract, {
  model: "task",
  access: inherit({ from: projectContract, via: "projectId" }),
  collections: { board: { anchor: projectContract } },
  methods: {
    update: {
      access: { entry: "Moderate" },
      handler: async ({ input: { id, ...data }, db }) => {
        checkTitle(data);
        return await db.task.update({ where: { id }, data });
      },
    },
    edit: {
      access: { entry: "Moderate" },
      handler: async ({ input: { id, data }, db }) => {
        checkTitle(data);
        return await db.task.update({ where: { id }, data });
      },
    },
    claim: {
      access: { entry: "Moderate" },
      handler: async ({ input: { id, title }, db }) =>
        title === "taken"
          ? { error: "taken" as const }
          : await db.task.update({ where: { id }, data: { title } }),
    },
    create: {
      access: { scope: "Moderate", of: projectContract, id: "projectId" },
      // id is one the client made, naming the task this creates: no row to check yet
      rowless: true,
      handler: async ({ input, db }) => {
        if ((await db.task.count({ where: { id: input.id } })) > 0) {
          throw new QuickdrawError("CONFLICT", "It's there already");
        }
        return await db.task.create({ data: input });
      },
    },
  },
});
