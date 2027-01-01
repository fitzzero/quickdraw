// The service worker of an app with notifications, as text. A browser takes a
// worker only from the app's own address, so an app has a file of its own there
// (`public/sw.js`) with two lines, which load this text from the server:
//
//   const api = new URL(location.href).searchParams.get("apiUrl") || location.origin;
//   importScripts(new URL("/api/push/sw.js", api).href);
//
// An app whose pages may load no script from another address writes the text
// into that file when it's built (`pushWorkerScript` on `./bundler`).
//
// It runs in the browser, beside whatever else the app's file has, so it
// declares no name there. It imports nothing: `./bundler` loads this module, and
// nothing of a server with it.

import { QUICKDRAW_VERSION } from "../../../version";

/** The picture beside a notification's text, unless somebody gives another: where the quickdraw template has one. */
export const PUSH_ICON = "/web-app-manifest-192x192.png";

/** The small sign that Android shows in its status bar, unless somebody gives another. */
export const PUSH_BADGE = "/favicon-96x96.png";

/** Options of {@link pushWorkerScript}. */
export interface PushWorkerOptions {
  /**
   * The picture beside the text, for a notification that brings none. `null`
   * for none. Default `"/web-app-manifest-192x192.png"`.
   */
  readonly icon?: string | null;
  /** The small sign of Android's status bar, in the same way. Default `"/favicon-96x96.png"`. */
  readonly badge?: string | null;
  /** Where the server takes a renewed subscription. Default `"/api/push/resubscribe"`. */
  readonly resubscribePath?: string;
}

/* What the worker does, as a function of its settings. Its text is what a browser runs: it uses nothing from outside. */
const WORKER = `(settings) => {
  // Where the server is: the page says it as it registers this worker
  const api = new URL(self.location.href).searchParams.get("apiUrl") || self.location.origin;

  // A new version takes over at once
  self.addEventListener("install", () => {
    self.skipWaiting();
  });
  self.addEventListener("activate", (event) => {
    event.waitUntil(self.clients.claim());
  });
  // Some browsers only put an app on a home screen when its worker listens to this. It keeps nothing
  self.addEventListener("fetch", () => {});

  self.addEventListener("push", (event) => {
    if (!event.data) return;
    const { title, body, url, tag, icon = settings.icon, badge = settings.badge } = event.data.json();
    const shown = { body, tag, data: { url } };
    if (icon) shown.icon = icon;
    if (badge) shown.badge = badge;
    event.waitUntil(self.registration.showNotification(title, shown));
  });

  // Goes to the page where it is open already, or opens it. Never one of another address
  const open = async (url) => {
    const home = new URL("/", self.location.origin);
    let page = home;
    try {
      page = new URL(url || "/", home);
    } catch {}
    if (page.origin !== home.origin) page = home;
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const isThere = (one) => one.url === page.href || one.url.split("#")[0] === page.href;
    const found = windows.find(isThere) || (page.href === home.href ? windows[0] : undefined);
    return found ? found.focus() : self.clients.openWindow(page.href);
  };
  self.addEventListener("notificationclick", (event) => {
    event.notification.close();
    event.waitUntil(open((event.notification.data || {}).url));
  });

  // The browser's push service gave it another address: the server has to hear of it. No page may be
  // open, so this goes over HTTP, with the cookie of whoever is signed in
  const renew = async ({ oldSubscription, newSubscription }) => {
    const renewed =
      newSubscription ||
      (oldSubscription && (await self.registration.pushManager.subscribe(oldSubscription.options)));
    if (!renewed) return;
    const { endpoint, keys } = renewed.toJSON();
    await fetch(new URL(settings.resubscribePath, api).href, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ endpoint, keys }),
    });
  };
  self.addEventListener("pushsubscriptionchange", (event) => {
    event.waitUntil(renew(event));
  });
}`;

/**
 * The service worker that shows an app's notifications, as JavaScript. The
 * server gives it at `GET /api/push/sw.js`, which the app's own `public/sw.js`
 * loads. With a `Content-Security-Policy` that lets a page load no script from
 * the server's address, write it into that file when the app is built.
 *
 * @example
 * // a build script of the web app
 * import { pushWorkerScript } from "@fitzzero/quickdraw-core/bundler";
 * writeFileSync("public/sw.js", pushWorkerScript());
 */
export function pushWorkerScript({
  icon = PUSH_ICON,
  badge = PUSH_BADGE,
  resubscribePath = "/api/push/resubscribe",
}: PushWorkerOptions = {}): string {
  const settings = JSON.stringify({ icon, badge, resubscribePath });
  return `// The service worker of quickdraw's push kit, ${QUICKDRAW_VERSION}\n(${WORKER})(${settings});\n`;
}
