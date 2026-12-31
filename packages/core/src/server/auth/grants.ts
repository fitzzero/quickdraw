// What somebody may do in each service: the grants stored on their row
// (`User.serviceAccess`) over what everybody has (`SERVICE_DEFAULT_ACCESS`).
// And who is an administrator on the first day, when nobody is there yet who
// could make them one (`ADMIN_EMAILS`). The quickdraw template had it in
// `apps/api/src/auth/grants.ts`.
//
// Each function reads its settings when it's called: an app reads its files
// with settings only after its modules were loaded.

import { isAccessLevel, type AccessLevel } from "../../contract/access";
import { guardLogger, type Logger } from "../observability/guardLogger";
import type { ServiceGrants } from "../types";
import { plainAddress } from "./addresses";
import type { USER_COLUMNS, UserTable } from "./tables";

/**
 * What everybody who signs in may do, from `SERVICE_DEFAULT_ACCESS`
 * (`"userService:Read,chatService:Read"`): an app's `grants` put somebody's
 * own over it. An entry without a level there is passes for none.
 */
export function defaultServiceAccess(
  env: NodeJS.ProcessEnv = process.env,
): Record<string, AccessLevel> {
  const defaults: Record<string, AccessLevel> = {};
  for (const entry of (env.SERVICE_DEFAULT_ACCESS ?? "").split(",")) {
    const [service, level] = entry.trim().split(":");
    if (service !== undefined && service !== "" && isAccessLevel(level)) {
      defaults[service] = level;
    }
  }
  return defaults;
}

/** The addresses of the first administrators: `ADMIN_EMAILS`, with commas between them. */
function adminEmails(): Set<string> {
  return new Set(
    (process.env.ADMIN_EMAILS ?? "")
      .split(",")
      .map(plainAddress)
      .filter((email) => email !== ""),
  );
}

/** The grants on somebody's row, those with a level there is. */
function storedGrants(stored: unknown): Record<string, AccessLevel> {
  if (typeof stored !== "object" || stored === null || Array.isArray(stored)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(stored).filter((entry): entry is [string, AccessLevel] =>
      isAccessLevel(entry[1]),
    ),
  );
}

/** The calls to `User`. `UserTable` is what an app's client is held against. */
export interface GrantRows {
  findUnique(args: {
    where: { id: string };
    select: { email: true; emailVerified: true; serviceAccess: true };
  }): Promise<{
    readonly email: string | null;
    readonly emailVerified: boolean | null;
    readonly serviceAccess: unknown;
  } | null>;
  update(args: {
    where: { id: string };
    data: { serviceAccess: Record<string, AccessLevel> };
    select: { id: true };
  }): Promise<unknown>;
}

/** Options of {@link createGrantsLoader}. */
export interface GrantsLoaderOptions {
  /** The untracked client: what it writes is what it answers, so no page has to hear of it. */
  readonly prisma: { readonly user: UserTable<(typeof USER_COLUMNS)["grants"][number]> };
  /** The name of every service, in which an administrator gets Admin. */
  readonly serviceNames: () => readonly string[];
  /** Default: the console. */
  readonly logger?: Logger;
}

/**
 * Makes `createServer`'s `auth.loadServiceAccess`: what a user may do in each
 * service. It's what `defineApp` does without `grants` of the app's own.
 *
 * - The grants on their row (`User.serviceAccess`) go over
 *   `SERVICE_DEFAULT_ACCESS`. Whoever has no row has the defaults.
 * - A user whose address is in `ADMIN_EMAILS` gets Admin in every service,
 *   once a sign-in provider has verified it. The grants are stored on their
 *   row, beside those for other services, so taking the address out takes
 *   nothing back.
 * - When nobody has verified that address, they get the defaults and none of
 *   the grants on their row: they may only have typed it in.
 *
 * @example
 * auth: { loadServiceAccess: createGrantsLoader({ prisma, serviceNames: () => services.map(({ name }) => name) }) },
 */
export function createGrantsLoader(
  options: GrantsLoaderOptions,
): (userId: string) => Promise<ServiceGrants> {
  const { prisma, serviceNames } = options;
  const logger = guardLogger(options.logger);
  return async (userId) => {
    const rows = prisma.user as unknown as GrantRows;
    const user = await rows.findUnique({
      where: { id: userId },
      select: { email: true, emailVerified: true, serviceAccess: true },
    });
    const defaults = defaultServiceAccess();
    const stored = storedGrants(user?.serviceAccess);
    if (!adminEmails().has(plainAddress(user?.email ?? ""))) {
      return { ...defaults, ...stored };
    }
    if (user?.emailVerified !== true) {
      logger.warn("Nobody has verified this address of ADMIN_EMAILS: default grants only", {
        category: "quickdraw.auth",
        userId,
      });
      return defaults;
    }
    const services = serviceNames();
    if (services.every((name) => stored[name] === "Admin")) {
      return stored;
    }
    // A right for a service that this server doesn't have stays on the row
    const all: Record<string, AccessLevel> = {
      ...stored,
      ...Object.fromEntries(services.map((name) => [name, "Admin" as const])),
    };
    logger.info("ADMIN_EMAILS: Admin in every service", {
      category: "quickdraw.auth",
      userId,
      services,
    });
    await rows.update({
      where: { id: userId },
      data: { serviceAccess: all },
      select: { id: true },
    });
    return all;
  };
}
