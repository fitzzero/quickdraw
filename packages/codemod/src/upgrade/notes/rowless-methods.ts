// Methods that take a row's `id` and whose access form checks something else: another
// row, or no row. `defineService` refuses them, one at each start, so this finds all of
// them at once. It repeats the rule of quickdraw's `server/access/rowless.ts`, without
// the forms that were refused before too (`"public"`, `"authenticated"`, `{ service }`).

import { type CallExpression, Node } from "ts-morph";
import type { UpgradeApp } from "../app";
import { coreName } from "../code/quickdraw";
import { type Answer, hasKey } from "../code/schemas";
import {
  contractName,
  contractOf,
  definedIn,
  definitionOf,
  type Member,
  type Service,
  servicesOf,
} from "../code/services";
import { isFunction, optionOf, setTo, textOf, textsOf, valueOf } from "../code/values";
import type { Finding, UpgradeNote } from "../notes";

/** The kits' methods whose input has `id` and that leave the check of that row to their form. */
const KITS: ReadonlyMap<string, readonly string[]> = new Map([
  ["crud.handlers", ["get"]],
  ["sharing.handlers", ["share", "shareByName", "unshare", "setLevel", "listShares"]],
  ["admin.handlers", ["adminGet", "adminUpdate", "adminDelete", "adminSubscribers", "adminReemit"]],
]);

/** What `{ scope, of, id }` checks, `undefined` for the row that `id` names. */
function scoped(app: UpgradeApp, form: Node, { contract }: Service): string | undefined {
  const of = setTo(optionOf(app, form, "of"));
  const isOwn = contract !== undefined && contractOf(app, of) === contract;
  return isOwn && textOf(app, setTo(optionOf(app, form, "id"))) === "id"
    ? undefined
    : `checks a row of \`${of?.getText() ?? "another contract"}\``;
}

/** What `{ entry, id }` checks, `undefined` for the row that `id` names. */
function keyed(app: UpgradeApp, form: Node): string | undefined {
  const key = setTo(optionOf(app, form, "id"));
  // A function names the row in code, which quickdraw takes as it is.
  if (key === undefined || isFunction(valueOf(app, key))) {
    return undefined;
  }
  const name = textOf(app, key);
  return name === "id" ? undefined : `checks the row that \`${name ?? key.getText()}\` names`;
}

/** What an access form checks when it isn't the row that `id` names. */
function checksOther(
  app: UpgradeApp,
  form: Node | undefined,
  service: Service,
): string | undefined {
  const value = valueOf(app, form);
  if (Node.isStringLiteral(value)) {
    return undefined;
  }
  if (Node.isCallExpression(value) && coreName(app, value.getExpression()) === "custom") {
    return "is `custom(...)`, which checks no row";
  }
  if (!Node.isObjectLiteralExpression(value)) {
    return `is \`${form?.getText().split("\n")[0] ?? ""}\`, which the code doesn't show here`;
  }
  if (optionOf(app, value, "scope").state === "there") {
    return scoped(app, value, service);
  }
  return optionOf(app, value, "entry").state === "there" ? keyed(app, value) : undefined;
}

/** A method, where its access form stands, and what that checks. */
interface Method {
  readonly name: string;
  readonly at: Node;
  readonly access: string;
}

/** The methods that are written by hand: `{ access, handler }`, in the service or in a module. */
function written(app: UpgradeApp, service: Service, { name, value }: Member): Method[] {
  const entry = valueOf(app, value);
  const access = optionOf(app, entry, "access");
  if (access.state !== "there" || optionOf(app, entry, "rowless").state === "there") {
    return [];
  }
  const other = checksOther(app, access.value, service);
  return other === undefined ? [] : [{ name, at: access.node, access: other }];
}

/** A kit's methods, whose forms are in its `access` and whose opt-out is in its `rowless`. */
function made(app: UpgradeApp, service: Service, call: CallExpression): Method[] {
  const names = KITS.get(coreName(app, call.getExpression()) ?? "") ?? [];
  const [, options] = call.getArguments();
  const forms = setTo(optionOf(app, options, "access"));
  const rowless = textsOf(app, setTo(optionOf(app, options, "rowless"))) ?? [];
  return names
    .filter((name) => !rowless.includes(name))
    .flatMap((name): Method[] => {
      const form = optionOf(app, forms, name);
      const other = form.state === "there" ? checksOther(app, form.value, service) : undefined;
      return form.state === "there" && other !== undefined
        ? [{ name, at: form.node, access: other }]
        : [];
    });
}

/** Whether the input of the contract's method `name` has `id`. */
function takesId(app: UpgradeApp, { contract }: Service, name: string): Answer {
  if (contract === undefined) {
    return "hidden";
  }
  const { members, hidden } = definedIn(app, contract, "methods");
  const method = members.find((it) => it.name === name);
  const value = valueOf(app, method?.value);
  if (!Node.isCallExpression(value)) {
    // Of the kits' methods only those in KITS are asked about, and they all have it.
    return method === undefined && hidden.length === 0 ? "yes" : "hidden";
  }
  const input = optionOf(app, value.getArguments()[0], "input");
  return input.state === "there"
    ? hasKey(app, input.value, "id")
    : input.state === "hidden"
      ? "hidden"
      : "no";
}

function findingsOf(app: UpgradeApp, service: Service): Finding[] {
  // Without a policy there are no rows to check, and nothing was ever refused.
  if (definitionOf(app, service.call, "access").state === "missing") {
    return [];
  }
  const owner = service.contract === undefined ? service.named?.getText() : undefined;
  const of = `of \`${owner ?? (service.contract && contractName(app, service.contract)) ?? ""}\``;
  const { members, calls, hidden } = definedIn(app, service.call, "methods");
  const found = [
    ...members.flatMap((member) => written(app, service, member)),
    ...calls.flatMap((call) => made(app, service, call)),
  ].flatMap(({ name, at, access }) => {
    const id = takesId(app, service, name);
    const input = id === "yes" ? "takes an `id`" : "may take an `id`: its input can't be read here";
    return id === "no" ? [] : [app.at(at, `\`${name}\` ${of} ${input}, and its access ${access}`)];
  });
  const unseen = `the code doesn't show which methods ${of} are here: look for one that takes an \`id\``;
  return [...found, ...hidden.map((node) => app.at(node, unseen))];
}

export const rowlessMethods: UpgradeNote = {
  id: "rowless-methods",
  title: "A method that takes an `id` checks that row, or says that it doesn't",
  todo: "Decide for each one who may reach which row. `access: { entry: L }` lets the service's policy decide about the row that `id` names. `rowless: true` says that everybody whom the form admits may reach any row, or that `id` is the new row's own, made by the client (a kit takes `rowless: [\"get\"]`). Until then the server doesn't start, and `docs:generate` fails.",
  detect: (app) => servicesOf(app).flatMap((service) => findingsOf(app, service)),
};
