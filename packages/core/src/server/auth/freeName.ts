// A name for somebody new. In many apps `User.name` is unique, because people
// find each other by it. But whoever signs in brings the name they have
// elsewhere, and there may be an Alex here already. Without this, the second
// Alex could never sign in. The quickdraw template had it in
// `apps/api/src/auth/free-name.ts`.

import { prismaSchemaOf } from "../../prisma/schemaText";
import { QuickdrawError } from "../../protocol/errors";
import { isTaken } from "../pipeline/errors";
import type { MaybePromise } from "../types";
import type { UserTable } from "./tables";

/** How many names are tried: the one asked for, then four with a tag. */
const NAME_ATTEMPTS = 5;

/** The one call to `User`. `UserTable` is what an app's client is held against. */
export interface NamedRows {
  findFirst(args: {
    where: { name: string };
    select: { id: true };
  }): Promise<{ readonly id: string } | null>;
}

/** Whether only one user can have a name. A client that has no schema to read is taken to be so. */
function isNameUnique(client: unknown): boolean {
  const keys = prismaSchemaOf(client)?.keys("user");
  return (
    keys === undefined ||
    [...keys.values()].some((columns) => columns.length === 1 && columns[0] === "name")
  );
}

/**
 * Runs `create` with the name that somebody new asks for, and while another
 * user has that name, again with a tag behind it: `"Alex#4821"`. They can
 * change it later. In an app whose names aren't unique it runs once.
 *
 * Each try has to be a whole transaction of its own, since PostgreSQL goes on
 * with nothing in one where something was refused: `create` opens it, and
 * never runs inside one.
 *
 * Anything else that is taken (an address, a provider's account) is thrown as
 * it is. Throws `CONFLICT` when all five names were taken.
 *
 * @example
 * // A guest, who shares the names with everybody
 * const { id } = await withFreeName(prisma, "Alex", (name) =>
 *   prisma.user.create({ data: { name, email }, select: { id: true } }),
 * );
 */
export async function withFreeName<T>(
  client: { readonly user: UserTable<"id" | "name"> },
  requested: string,
  create: (name: string) => MaybePromise<T>,
): Promise<T> {
  if (!isNameUnique(client)) {
    return await create(requested);
  }
  for (let attempt = 0; attempt < NAME_ATTEMPTS; attempt += 1) {
    const tag = 1000 + Math.floor(Math.random() * 9000);
    const name = attempt === 0 ? requested : `${requested}#${tag}`;
    try {
      // oxlint-disable-next-line no-await-in-loop -- the next name only when this one is taken
      return await create(name);
    } catch (error) {
      if (!isTaken(error)) {
        throw error;
      }
      // What was taken? The error doesn't say it the same way with every database
      const user = client.user as unknown as NamedRows;
      // oxlint-disable-next-line no-await-in-loop -- as above
      const holder = await user.findFirst({ where: { name }, select: { id: true } });
      if (holder === null) {
        throw error;
      }
    }
  }
  throw new QuickdrawError("CONFLICT", "name_taken");
}
