import { pushContract } from "../../../../../packages/shared/src/kits/push";
import { qd } from "../../quickdraw";

// #region service
import { push, type PushSource } from "@fitzzero/quickdraw-core/server";

// one of the app's services, like any other
export const pushService = qd.defineService(pushContract, push.service(pushContract));

/** Tells somebody that they have a task: a handler calls it with its own `ctx`, once the task is stored. */
export function tellAssignee(
  ctx: PushSource,
  task: { readonly id: string; readonly projectId: string; readonly title: string },
  assigneeId: string,
): void {
  // returns at once; whoever has the app open gets none, they see it there
  push.send(ctx, {
    to: assigneeId,
    title: "You have a new task",
    body: task.title,
    // where a click goes
    url: `/projects/${task.projectId}`,
    // the next one about this task takes its place
    tag: `task-${task.id}`,
  });
}
// #endregion
