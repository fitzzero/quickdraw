// The README's example of inputs that save without React: a task's title and
// its status, for a page that draws them itself.

import { task } from "../../../../../packages/shared/src/kits/crud";

// #region inputs
import { editsOf, holdEntity, type LiveStore } from "@fitzzero/quickdraw-core/client/core";

/** Lets somebody change the title and the status of a task in `form`. Returns what lets go of it. */
export function showTask(live: LiveStore, id: string, form: HTMLElement) {
  const title = document.createElement("input");
  const status = document.createElement("select");
  status.append(...["open", "doing", "done"].map((each) => new Option(each)));
  const line = document.createElement("p");
  form.append(title, status, line);

  const edits = editsOf(live, { contract: task, method: "update" });
  const row = holdEntity(live, { contract: task, id }, () => draw());
  // the row's inputs as they are now: what to show, and what somebody can do
  const its = () => edits.current().of(row.current().data);

  function draw() {
    const [typed, chosen] = [its().text("title"), its().choice("status")];
    // setting a value moves the caret, so only another one is set
    if (title.value !== typed.value) title.value = typed.value;
    // nobody can use them while the row isn't there yet
    title.disabled = typed.onType === null;
    status.value = chosen.value ?? "";
    status.disabled = chosen.onChoose === null;
    // the server's sentence, or "saving", "saved" or "waiting"
    line.textContent = typed.wrong ?? chosen.wrong ?? edits.current().is;
  }

  title.addEventListener("input", () => its().text("title").onType?.(title.value));
  title.addEventListener("blur", () => its().text("title").onLeave?.());
  title.addEventListener("keydown", ({ key }) => {
    if (key === "Enter") its().text("title").onEnter?.();
    if (key === "Escape") its().text("title").onEscape?.();
  });
  status.addEventListener("change", () => its().choice("status").onChoose?.(status.value));

  // called at once with each letter, so the title never goes back to an older one
  const stop = edits.subscribe(draw);
  return () => {
    // sends what is typed and not saved yet
    stop();
    row.release();
  };
}
// #endregion
