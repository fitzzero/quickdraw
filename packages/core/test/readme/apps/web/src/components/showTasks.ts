// The README's example of a create without React: `TaskList`'s board
// (AddTask.tsx) for a page that draws it itself.

// #region add
import {
  holdCollection,
  mutationOf,
  newId,
  type LiveStore,
} from "@fitzzero/quickdraw-core/client/core";
import { taskContract } from "@project/shared";

/** Shows a project's board in `list`. Returns what adds a task to it, and what lets go of it. */
export function showTasks(live: LiveStore, projectId: string, list: HTMLElement) {
  const board = holdCollection(
    live,
    { contract: taskContract, collection: "board", scope: projectId },
    // called with the whole board each time something on it changes
    ({ items, pending, refused }) => {
      list.replaceChildren(
        // pending: the create is on its way; the card is the server's once it answers
        ...items.map((task) => line(task.title, pending.has(task.id) ? "sending" : "sent")),
        // refused: the server said no; the card waits here until retry() or dismiss()
        ...refused.map(({ item, error, retry }) =>
          line(`${item.title} (not added: ${error.code})`, "refused", retry),
        ),
      );
    },
  );
  const create = mutationOf(live, {
    contract: taskContract,
    method: "create",
    // the new card shows at once, last on the board (its ordinal), until the server's arrives
    optimistic: (input, cache) => {
      const card = { ...input, status: "open", ordinal: Number.MAX_SAFE_INTEGER, assigneeId: null };
      cache.addItem("board", input.projectId, card, { onRefused: "keep" });
    },
  });
  return {
    // the id the client made: after a lost answer the board's next load finds the card
    add: (title: string) => create.mutate({ id: newId(), projectId, title }),
    close: board.release,
  };
}

function line(text: string, className: string, retry?: () => Promise<void>): HTMLElement {
  const item = document.createElement("li");
  item.className = className;
  item.textContent = text;
  if (retry !== undefined) {
    const button = document.createElement("button");
    button.textContent = "Retry";
    button.addEventListener("click", () => void retry());
    item.append(button);
  }
  return item;
}
// #endregion
