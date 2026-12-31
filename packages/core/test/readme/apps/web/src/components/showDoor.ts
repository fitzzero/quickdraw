// The README's example of a page's door without React: what `AuthGate` and
// `SignIn` (AuthGate.tsx, SignIn.tsx) do, for a page that draws it itself.

// #region door
import {
  type QuickdrawConnection,
  signInUrl,
  waysToSignIn,
  type WhoIsHere,
  whoIsHere,
} from "@fitzzero/quickdraw-core/client/core";

const API_URL = "http://localhost:4000";

/** Shows a link for each way to sign in, which comes back to this very page. */
async function showSignIn(door: HTMLElement, here: WhoIsHere): Promise<void> {
  // asks once more when that fails, and never rejects
  const ways = await waysToSignIn({ apiUrl: API_URL });
  // somebody may have signed in meanwhile, in another tab
  if (here.current().is !== "signed out") {
    return;
  }
  if (ways === undefined) {
    door.textContent = "The server doesn't answer. Load the page again in a moment.";
    return;
  }
  door.replaceChildren(
    ...ways.oauth.map(({ id, name }) => {
      const link = document.createElement("a");
      link.textContent = `Sign in with ${name}`;
      link.href = signInUrl(id, { apiUrl: API_URL, returnTo: location.href });
      return link;
    }),
  );
}

/** Opens the page for whoever is here, and shows the door to everybody else. */
export function showDoor(
  connection: QuickdrawConnection,
  door: HTMLElement,
  open: (userId: string) => void,
) {
  const here = whoIsHere(connection);
  let last: string | undefined;
  const draw = (): void => {
    const { is, userId, isSlow, isLost } = here.current();
    document.body.classList.toggle("is-lost", isLost);
    door.hidden = is === "signed in";
    if (is === "connecting") {
      door.textContent = isSlow ? "Still connecting…" : "";
    } else if (is === "somebody else") {
      // the page is about to load again, for them
      door.textContent = "";
    }
    if (is === last) {
      return;
    }
    last = is;
    if (userId !== undefined) {
      open(userId);
    } else if (is === "signed out") {
      void showSignIn(door, here);
    }
  };
  const stop = here.subscribe(draw);
  draw();
  return stop;
}
// #endregion
