// The README's example of a query without React: the count above `TaskBoard`
// (TaskBoard.tsx), for a page that draws it itself.

// #region count
import { holdQuery, type LiveStore } from "@fitzzero/quickdraw-core/client/core";
import { taskContract } from "@project/shared";

/** Shows how many tasks a project has in `line`. Returns what lets go of it. */
export function showCount(live: LiveStore, projectId: string, line: HTMLElement) {
  const count = holdQuery(
    live,
    { contract: taskContract, method: "countOnBoard", input: { projectId } },
    // called again when the count is another: the contract says which changes to watch
    ({ data, error, isLoading }) => {
      line.textContent = isLoading ? "counting" : `${String(data ?? "?")} tasks`;
      line.classList.toggle("failed", error !== null);
    },
  );
  // asks once more, after an error; its promise says when that is answered
  line.addEventListener("click", () => void count.refresh());
  return count.release;
}
// #endregion
