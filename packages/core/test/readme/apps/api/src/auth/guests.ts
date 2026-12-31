import { QuickdrawError } from "@fitzzero/quickdraw-core";
import { guest, withFreeName, type GuestProvider } from "@fitzzero/quickdraw-core/server/auth";
import type { prisma as untracked } from "@project/db";
import { z } from "zod";

const asked = z.object({ name: z.string().trim().min(1).max(40) });

/** A way in without an account: `POST /auth/guest` with a name. */
export const guests = (prisma: typeof untracked): GuestProvider =>
  guest({
    createUser: async (input) => {
      const { success, data } = asked.safeParse(input);
      if (!success) {
        throw new QuickdrawError("VALIDATION", "A guest needs a name");
      }
      // Alex#4821 when somebody else is Alex
      return await withFreeName(prisma, data.name, async (name) => {
        // never one that the guest typed in: whoever owns it would sign in to this very row
        const email = `${crypto.randomUUID()}@guest.invalid`;
        const { id } = await prisma.user.create({ data: { name, email }, select: { id: true } });
        return { userId: id, name };
      });
    },
  });
