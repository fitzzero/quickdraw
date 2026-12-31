// The README's example of code that is no hook in a React page: the page gives its
// live data to `showRoom` (showRoom.ts).

import { showRoom } from "./showRoom";

// #region line
import { useQuickdraw } from "@fitzzero/quickdraw-core/client";
import { useEffect, useRef } from "react";

/** The line that showRoom draws, in a React page: no cursor renders a component. */
export function RoomLine({ projectId }: { readonly projectId: string }) {
  const { live } = useQuickdraw();
  const line = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (line.current === null) {
      return undefined;
    }
    return showRoom(live, projectId, line.current).close;
  }, [live, projectId]);
  return <p ref={line} />;
}
// #endregion
