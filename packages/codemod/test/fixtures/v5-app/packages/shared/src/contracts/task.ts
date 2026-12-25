import { admin, crud, defineContract } from "@fitzzero/quickdraw-core";
import { z } from "zod";

const task = z.object({ id: z.string(), title: z.string(), done: z.boolean() });

export const taskContract = defineContract("taskService", {
  describe: "Tasks on a board.",
  entity: task,
  methods: {
    ...crud.contract({ entity: task, share: "all" }),
    ...admin.contract({ entity: task }),
  },
});
