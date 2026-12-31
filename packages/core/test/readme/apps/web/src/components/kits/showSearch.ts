// The README's example of a search without React: `TaskSearch`
// (TaskSearch.tsx), for a page that draws it itself.

import { task } from "../../../../../packages/shared/src/kits/search";

// #region search
import { holdSearch, type LiveStore } from "@fitzzero/quickdraw-core/client/core";

/** Shows in `list` the tasks of a project that match `field`. Returns what lets go of them. */
export function showSearch(
  live: LiveStore,
  projectId: string,
  field: HTMLInputElement,
  list: HTMLElement,
) {
  const found = holdSearch(
    live,
    { contract: task, method: "search", scope: projectId },
    ({ items, isLoading, error }) => {
      list.replaceChildren(
        ...items.map((card) => {
          const row = document.createElement("li");
          row.textContent = card.title;
          return row;
        }),
      );
      list.ariaBusy = String(isLoading);
      list.title = error?.message ?? "";
    },
  );
  // sent once typing pauses; a search that is still on its way then is cancelled
  field.addEventListener("input", () => found.type(field.value));
  return found.release;
}
// #endregion
