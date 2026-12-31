// The README's example of a room without React: `TaskRoom` (TaskRoom.tsx),
// for a page that draws it itself, with a live store or a React page's live data
// (RoomLine.tsx).

import { task } from "../../../../../packages/shared/src/kits/realtime";

// #region room
import {
  channelOf,
  holdJoin,
  holdPresence,
  onEvent,
  type LiveData,
} from "@fitzzero/quickdraw-core/client/core";

/** Shows in `line` who is on a project's board, and where a cursor is. */
export function showRoom(live: LiveData, projectId: string, line: HTMLElement) {
  const seen = { here: 0, lastX: 0 };
  const draw = (): void => {
    line.textContent = `${String(seen.here)} here; a cursor at ${String(seen.lastX)}`;
  };
  const held = [
    // joins the board's room on every connection: a reconnect is a new socket in no room
    holdJoin(
      live,
      { contract: task, method: "enterBoard", input: { projectId } },
      ({ status, error }) => {
        line.className = status;
        line.title = error?.message ?? "";
      },
    ),
    // user ids, once enterBoard joined the room
    holdPresence(live, { room: `board:${projectId}` }, (userIds) => {
      seen.here = userIds.length;
      draw();
    }),
    onEvent(live, { contract: task, event: "cursorMoved" }, ({ x }) => {
      seen.lastX = x;
      draw();
    }),
  ];
  const cursor = channelOf(live, { contract: task, channel: "cursor" });
  return {
    // dropped, never kept for later, while there is no connection
    move: (taskId: string, x: number) => cursor.send({ projectId, taskId, x }),
    close: () => {
      for (const each of held) {
        each.release();
      }
    },
  };
}
// #endregion
