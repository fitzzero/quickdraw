// A client whose Prisma schema is another one than its database has, for tests
// about what quickdraw reads in the schema's text. It imports no test runner:
// the apps that a test runs in a process of their own use it too.

import { schemaTextOf } from "../schemaText";

/**
 * `client`, whose schema's text is what `edit` makes of it. The client may be
 * one that opens at its first use: it's asked for its text only when somebody
 * wants to know it.
 */
export function withSchemaText<C extends object>(client: C, edit: (text: string) => string): C {
  return new Proxy(client, {
    get: (target, name) =>
      name === "_engineConfig"
        ? { inlineSchema: edit(schemaTextOf(target) ?? "") }
        : (Reflect.get(target, name) as unknown),
  });
}

/** The text without the model `name`. */
export function withoutModel(text: string, name: string): string {
  return text.replace(new RegExp(`^model ${name} \\{[^}]*\\}`, "mu"), "");
}
