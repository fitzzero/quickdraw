// Methods that take a row's `id` and whose access form checks something else: another
// row, or no row. `defineService` refuses them, one at each start, so this finds all of
// them at once. It repeats the rule of quickdraw's `server/access/rowless.ts`, without
// the forms that were refused before too (`"public"`, `"authenticated"`, `{ service }`).
// Where the code doesn't show a method's access or its `rowless`, the finding says so.

import { type CallExpression, Node } from "ts-morph";
import type { UpgradeApp } from "../app";
import { kitMethodIn } from "../code/kits";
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
import { isFunction, optionOf, resultOf, setTo, textOf, textsOf, valueOf } from "../code/values";
import type { Finding, UpgradeNote } from "../notes";

/** The kits' methods whose input has `id` and that leave the check of that row to their form. */
const KITS: ReadonlyMap<string, readonly string[]> = new Map([
  ["crud", ["get"]],
  ["sharing", ["share", "shareByName", "unshare", "setLevel", "listShares"]],
  ["admin", ["adminGet", "adminUpdate", "adminDelete", "adminSubscribers", "adminReemit"]],
]);

const UNSEEN = "stands where the code doesn't show it: look which row it checks";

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
  const option = optionOf(app, form, "id");
  const key = setTo(option);
  // A function names the row in code, which quickdraw takes as it is.
  if (key === undefined || isFunction(valueOf(app, key))) {
    return option.state === "hidden" ? UNSEEN : undefined;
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
  const [scope, entry] = [optionOf(app, value, "scope"), optionOf(app, value, "entry")];
  if (scope.state === "there") {
    return scoped(app, value, service);
  }
  if (entry.state === "there") {
    return keyed(app, value);
  }
  return scope.state === "hidden" || entry.state === "hidden" ? UNSEEN : undefined;
}

/** A method, where its access form stands, and what that checks. */
interface Method {
  readonly name: string;
  readonly at: Node;
  readonly access: string;
}

/** What a form checks, with a word of doubt when a `rowless` that allows it may be out of sight. */
function unlessRowless(other: string, isHidden: boolean): string {
  return isHidden ? `${other}, unless a \`rowless\` that the code doesn't show allows it` : other;
}

/** Whether the contract can have the method `name` of `kit`, as far as it shows that. */
function isInContract(app: UpgradeApp, { contract }: Service, kit: string, name: string): boolean {
  const calls = contract === undefined ? [] : definedIn(app, contract, "methods").calls;
  const own = calls.filter(({ call }) => coreName(app, call.getExpression()) === `${kit}.contract`);
  const canHave = (options: Node | undefined): boolean => {
    if (kit === "crud") {
      return optionOf(app, options, name).state !== "missing";
    }
    const listed = textsOf(
      app,
      setTo(optionOf(app, options, kit === "admin" ? "expose" : "methods")),
    );
    const isMembers = textOf(app, setTo(optionOf(app, options, "mode"))) === "members";
    return !isMembers && listed?.includes(name) !== false;
  };
  return own.length === 0 || own.some(({ call }) => canHave(call.getArguments()[0]));
}

/**
 * A kit's methods, those of them that `isAsked` picks. Their forms are in the kit's
 * `access`, and their opt-out is in its `rowless`.
 */
function made(
  app: UpgradeApp,
  service: Service,
  call: CallExpression,
  isAsked: (name: string) => boolean,
): Method[] {
  const [kit = ""] = coreName(app, call.getExpression())?.split(".") ?? [];
  const [, options] = call.getArguments();
  const access = optionOf(app, options, "access");
  const optOut = optionOf(app, options, "rowless");
  // `undefined` when there may be a list that the code doesn't show
  const rowless = optOut.state === "missing" ? [] : textsOf(app, setTo(optOut));
  return (KITS.get(kit) ?? [])
    .filter((name) => isAsked(name) && rowless?.includes(name) !== true)
    .flatMap((name): Method[] => {
      const form = access.state === "there" ? optionOf(app, access.value, name) : access;
      if (form.state === "hidden") {
        const at = access.state === "there" ? access.node : call;
        return isInContract(app, service, kit, name) ? [{ name, at, access: UNSEEN }] : [];
      }
      const other = form.state === "there" ? checksOther(app, form.value, service) : undefined;
      return form.state === "there" && other !== undefined
        ? [{ name, at: form.node, access: unlessRowless(other, rowless === undefined) }]
        : [];
    });
}

/** A method that the service names itself: `{ access, handler }`, or one that it takes from a kit. */
function written(app: UpgradeApp, service: Service, { name, node, value }: Member): Method[] {
  // What isn't shown is asked for by its node, which `optionOf` calls hidden.
  const entry = resultOf(app, value) ?? value;
  const access = optionOf(app, entry, "access");
  const { state: rowless } = optionOf(app, entry, "rowless");
  if (rowless === "there" || access.state === "missing") {
    return [];
  }
  if (access.state === "there") {
    const other = checksOther(app, access.value, service);
    return other === undefined
      ? []
      : [{ name, at: access.node, access: unlessRowless(other, rowless === "hidden") }];
  }
  const taken = kitMethodIn(app, entry);
  return taken === undefined
    ? [{ name, at: node, access: UNSEEN }]
    : made(app, service, taken.call, (it) => it === taken.name);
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
    ...calls.flatMap(({ call, replaced }) => made(app, service, call, (it) => !replaced.has(it))),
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
