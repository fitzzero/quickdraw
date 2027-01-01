"use client";

import { createQuickdrawClient } from "@fitzzero/quickdraw-core/client";
import { pushContract } from "../../../../../packages/shared/src/kits/push";

const qd = createQuickdrawClient({ push: pushContract });

// #region component
import { usePush } from "@fitzzero/quickdraw-core/client";

export function PushSwitch() {
  const { toggle, sendTest, wrong } = usePush(qd.push, {
    // the server's VAPID_PUBLIC_KEY, as the web app's build gets it
    key: process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY,
  });
  return (
    <fieldset>
      <label>
        <input
          type="checkbox"
          checked={toggle.on}
          // while it's under way, and where there can be none
          disabled={toggle.onToggle === null}
          onChange={(event) => toggle.onToggle?.(event.target.checked)}
        />
        Notifications
      </label>
      <p>{wrong ?? "When somebody gives you a task."}</p>
      <button type="button" disabled={sendTest === null} onClick={() => sendTest?.()}>
        Send a test
      </button>
    </fieldset>
  );
}
// #endregion
