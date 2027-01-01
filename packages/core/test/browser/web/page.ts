// The one page of the browser tests' app: a project's board, `/tasks/<id>`.
// `?does=` has it do what a page shouldn't.

import {
  createQuickdrawConnection,
  holdCollection,
  liveStoreOf,
  mutationOf,
} from "../../../src/client/core";
import { taskContract } from "../contracts";

const projectId = location.pathname.split("/").at(-1) ?? "";
const does = new URLSearchParams(location.search).get("does");

const connection = createQuickdrawConnection({ url: "http://localhost:4000" });
const live = liveStoreOf(connection);
const line = document.createElement("p");
const list = document.createElement("ul");
const add = document.createElement("button");
add.textContent = "Add";
document.body.append(line, add, list);

connection.subscribe(() => {
  const { status, hello } = connection.getState();
  line.textContent = `${status} ${hello?.userId ?? "nobody"}`;
});
holdCollection(live, { contract: taskContract, collection: "board", scope: projectId }, (board) => {
  list.replaceChildren(
    ...board.items.map(({ title }) => {
      const item = document.createElement("li");
      item.textContent = title;
      return item;
    }),
  );
});
const create = mutationOf(live, { contract: taskContract, method: "add" });
add.addEventListener("click", () => {
  create.mutateAsync({ projectId, title: "From the page" }).catch((error: unknown) => {
    add.textContent = `Not added: ${String(error)}`;
  });
});
connection.open();

if (does === "throw") {
  setTimeout(() => {
    throw new Error("The page broke");
  });
}
if (does === "log") {
  // oxlint-disable-next-line no-console -- what the test is about
  console.error("The page complained");
}
if (does === "refused") {
  // Its policy takes no script that is written into the page
  const script = document.createElement("script");
  script.textContent = "1";
  document.body.append(script);
}
