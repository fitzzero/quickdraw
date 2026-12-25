import { crud } from "@fitzzero/quickdraw-core/server";
import { taskContract } from "@project/shared";
import { defineService } from "../quickdraw.js";

const options = { share: "all" };

export const taskService = defineService(taskContract, {
  model: "task",
  methods: { ...crud.handlers(taskContract, options) },
});
