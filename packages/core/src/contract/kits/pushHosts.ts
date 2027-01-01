// Where a push may go. The server posts to an address that a browser gave it, so without a list whoever is signed in could
// make it post anywhere, into its own network too. The browsers' push services are few, and each of them has a name.

/* oxlint-disable no-inline-comments -- `@__PURE__` stands beside what it is about */

/**
 * The hosts of the browsers' push services: the only ones a push goes to. A name that starts with `*.` stands for every
 * host below it. A browser whose host is missing here gets no notifications, and the server logs the host it refused:
 * `push.service(contract, { hosts })` adds it.
 */
export const PUSH_SERVICE_HOSTS: readonly string[] = /* @__PURE__ */ Object.freeze([
  // Chrome, and the other browsers that use Google's push service
  "fcm.googleapis.com",
  // Chrome's Beta, Dev and Canary channels, and Chromium
  "jmt17.google.com",
  // Firefox
  "updates.push.services.mozilla.com",
  // Safari, and web apps on an iPhone's or iPad's home screen
  "*.push.apple.com",
  // Edge on Windows
  "*.notify.windows.com",
]);

/**
 * Whether `endpoint` is an https address, on the usual port, of one of {@link PUSH_SERVICE_HOSTS} or of `more`, which is
 * written in the same way. An address with a name or a password in it isn't: no browser gives one.
 *
 * @example
 * isPushServiceUrl("https://fcm.googleapis.com/fcm/send/abc"); // true
 * isPushServiceUrl("https://push.example.com/abc", ["*.example.com"]); // true
 */
export function isPushServiceUrl(endpoint: string, more: readonly string[] = []): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  const { protocol, port, username, password, hostname } = url;
  return (
    protocol === "https:" &&
    port === "" &&
    username === "" &&
    password === "" &&
    [...PUSH_SERVICE_HOSTS, ...more].some((host) =>
      host.startsWith("*.") ? hostname.endsWith(host.slice(1)) : hostname === host,
    )
  );
}
