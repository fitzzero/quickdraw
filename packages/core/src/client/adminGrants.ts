// Whom a service's `adminMeta` refused, and under which grant (RFC 0003
// section 12.4), for `useAdminServices` (`adminMeta.ts`) and
// `holdAdminServices` (`live/holdAdminServices.ts`) alike: a refusal stands
// until the user's service-wide grant on that service, which the server's
// hello and `qd:access` give, is another one (finding F3.6), or another user
// acts on the connection. The error is kept with it: the refused query may be
// gone from the cache by the time somebody asks again, and without either the
// service would count as one that has not answered yet.
//
// React-free, and TanStack-free.

import { QuickdrawError } from "../protocol/errors";
import { userOf } from "./cacheSession";
import type { QuickdrawConnection } from "./connection";

/** A refused `adminMeta`. */
export interface AdminRefusal {
  /** The grant it was asked under (`grantOn`). */
  readonly grant: string;
  readonly error: unknown;
}

/** The refusals by service, per cache: a `QueryClient`, or a live store. */
const refusals = new WeakMap<object, Map<string, AdminRefusal>>();

export function refusalsOf(owner: object): Map<string, AdminRefusal> {
  const held = refusals.get(owner) ?? new Map<string, AdminRefusal>();
  refusals.set(owner, held);
  return held;
}

/** The user's grant on `service` now, as the connection's state holds it, and whose it is. */
export function grantOn(connection: QuickdrawConnection, service: string): string {
  const { serviceAccess, hello } = connection.getState();
  const level =
    serviceAccess !== null && Object.hasOwn(serviceAccess, service) && serviceAccess[service];
  return `${String(level)} ${String(userOf(hello))}`;
}

/** The refusal of `service` that still stands: the user holds the grant it was refused under. */
export function standingRefusal(
  owner: object,
  connection: QuickdrawConnection,
  service: string,
): AdminRefusal | undefined {
  const refusal = refusalsOf(owner).get(service);
  return refusal?.grant === grantOn(connection, service) ? refusal : undefined;
}

/** True for a refusal: the user may not see the service. Any other error is a failure, which may pass. */
export function isAdminRefusal(error: unknown): error is QuickdrawError {
  return (
    error instanceof QuickdrawError &&
    (error.code === "FORBIDDEN" || error.code === "UNAUTHENTICATED")
  );
}

/** `service` answered a question asked under `grant`: with its fields (`null`), or with `error`. */
export function rememberAnswer(
  owner: object,
  service: string,
  grant: string,
  error: unknown,
): void {
  if (error === null) {
    refusalsOf(owner).delete(service);
  } else if (isAdminRefusal(error)) {
    refusalsOf(owner).set(service, { grant, error });
  }
}
