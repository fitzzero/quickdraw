// For the tests of what a sharing form says when a name fits several people. It
// stands beside the fixture and not in it: quickdraw's lint takes the fixture
// for an app's service file, where no raw SQL may write.

import type { PrismaClient } from "../../../../../test/prisma/setup";

/** Lets several users of this database have one name, as in an app whose names aren't unique. */
export async function letNamesRepeat(prisma: PrismaClient): Promise<void> {
  await prisma.$executeRawUnsafe('DROP INDEX IF EXISTS "User_name_key"');
}
