// The README's example of an admin's pages without React: `AdminTasks`
// (AdminTasks.tsx) for every service, in a page that draws it itself.

import { task } from "../../../../../packages/shared/src/kits/admin";

// #region admin
import {
  adminScreenOf,
  holdAdminServices,
  type LiveStore,
} from "@fitzzero/quickdraw-core/client/core";

const contracts = { task };

/** Shows the names of the services this admin may see in `menu`, and `open`s one's page. */
export function showMenu(
  live: LiveStore,
  menu: HTMLElement,
  open: (key: keyof typeof contracts) => void,
) {
  return holdAdminServices(live, contracts, ({ services }) => {
    menu.replaceChildren(
      ...services.map(({ key, displayName }) => {
        const button = document.createElement("button");
        button.textContent = displayName;
        button.addEventListener("click", () => open(key));
        return button;
      }),
    );
  }).release;
}

/** Shows how many rows a service has in `line`, and changes one. */
export function showRows(live: LiveStore, key: keyof typeof contracts, line: HTMLElement) {
  const admin = adminScreenOf(live, { contract: contracts[key] });
  const page = admin.adminList.hold({ page: 1 }, ({ data, error }) => {
    line.textContent = error?.message ?? `${String(data?.total ?? "…")} rows`;
  });
  return {
    async change(id: string, data: Readonly<Record<string, unknown>>) {
      const written = await admin.adminUpdate?.call({ id, data });
      // the kit's reads are not live: the page shows the row the write returned
      page.setData(
        (last) =>
          last &&
          written && { ...last, items: last.items.map((row) => (row.id === id ? written : row)) },
      );
    },
    close: page.release,
  };
}
// #endregion
