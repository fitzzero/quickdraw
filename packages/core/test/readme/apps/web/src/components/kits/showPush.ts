// The README's example of the switch for notifications without React: `PushSwitch` (PushSwitch.tsx), for a page that draws
// it itself.

import { pushContract } from "../../../../../packages/shared/src/kits/push";

const PUSH_KEY = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;

// #region switch
import { pushOf, type QuickdrawConnection } from "@fitzzero/quickdraw-core/client/core";

/** Ties a page's switch, its sentence and its button to the notifications. Returns what lets go of them. */
export function showPush(
  connection: QuickdrawConnection,
  box: HTMLInputElement,
  text: HTMLElement,
  test: HTMLButtonElement,
) {
  const bell = pushOf(connection, { contract: pushContract, key: PUSH_KEY });
  const draw = (): void => {
    const { toggle, sendTest, wrong } = bell.current();
    box.checked = toggle.on;
    box.disabled = toggle.onToggle === null;
    box.onchange = () => toggle.onToggle?.(box.checked);
    text.textContent = wrong ?? "When somebody gives you a task.";
    test.disabled = sendTest === null;
    test.onclick = sendTest;
  };
  draw();
  return bell.subscribe(draw);
}
// #endregion
