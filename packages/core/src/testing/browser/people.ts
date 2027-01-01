// Whom a browser test means by a name. `seed` may have made them; else they
// are somebody new in the table `User`, who is there from the first time that
// the test names them.

interface UserTable {
  findUnique(args: {
    readonly where: { readonly id: string };
    readonly select: { readonly id: true };
  }): PromiseLike<{ readonly id: string } | null>;
  create(args: {
    readonly data: {
      readonly name: string;
      readonly email: string;
      readonly emailVerified: boolean;
      readonly image: null;
    };
    readonly select: { readonly id: true };
  }): PromiseLike<{ readonly id: string }>;
}

/** The people of one test. */
export interface People {
  /** The id of whoever goes by `who`. */
  idOf(who: string | { readonly id: string }): Promise<string>;
}

/** `value`'s own member `name`: a person may be called `constructor`. */
function memberOf(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null && Object.hasOwn(value, name)
    ? (value as Readonly<Record<string, unknown>>)[name]
    : undefined;
}

function idIn(value: unknown): string | undefined {
  const id = typeof value === "string" ? value : memberOf(value, "id");
  return typeof id === "string" && id !== "" ? id : undefined;
}

/** Whom `seed` has made by that name: `{ ada }`, `{ people: { ada } }` or `{ adaId }`. */
function seededId(seeded: unknown, name: string): string | undefined {
  return (
    idIn(memberOf(seeded, name)) ??
    idIn(memberOf(memberOf(seeded, "people"), name)) ??
    idIn(memberOf(seeded, `${name}Id`))
  );
}

function usersOf(prisma: unknown): UserTable | undefined {
  const users = (prisma as { readonly user?: Partial<UserTable> } | null | undefined)?.user;
  return typeof users?.create === "function" && typeof users.findUnique === "function"
    ? (users as UserTable)
    : undefined;
}

/** `"ada lovelace"` as `"Ada Lovelace"`. */
function displayName(name: string): string {
  return name.replaceAll(/(?<=^|\s)\p{Ll}/gu, (letter) => letter.toUpperCase());
}

/** The people of a test that starts with what `seed` gave, `seeded`. */
export function peopleOf(prisma: unknown, seeded: unknown): People {
  const known = new Map<string, Promise<string>>();
  const addresses = new Set<string>();

  const newAddress = (name: string): string => {
    const plain = name.toLowerCase().replaceAll(/[^a-z0-9]+/g, ".");
    const slug = plain.replaceAll(/^\.|\.$/g, "") || "somebody";
    let address = `${slug}@test.local`;
    for (let count = 2; addresses.has(address); count += 1) {
      address = `${slug}.${String(count)}@test.local`;
    }
    addresses.add(address);
    return address;
  };

  const find = async (name: string): Promise<string> => {
    const made = seededId(seeded, name);
    const users = usersOf(prisma);
    if (made !== undefined || users === undefined) {
      return made ?? name;
    }
    const select = { id: true } as const;
    try {
      const row =
        (await users.findUnique({ where: { id: name }, select })) ??
        (await users.create({
          data: {
            name: displayName(name),
            email: newAddress(name),
            emailVerified: true,
            image: null,
          },
          select,
        }));
      return row.id;
    } catch (error) {
      throw new Error(
        `The table User takes no row for "${name}" alone: make them in \`seed\`, and name them there`,
        { cause: error },
      );
    }
  };

  return {
    async idOf(who) {
      const name = typeof who === "string" ? who : who.id;
      if (typeof name !== "string" || name === "") {
        throw new TypeError(
          "Somebody in a browser test has a name or an id, and this one is empty",
        );
      }
      if (typeof who !== "string") {
        return name;
      }
      const finding = known.get(name) ?? find(name);
      known.set(name, finding);
      return await finding;
    },
  };
}
