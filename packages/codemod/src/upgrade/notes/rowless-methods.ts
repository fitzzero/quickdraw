// Methods that take a row's `id` and whose access form checks something else: another
// row, or no row. `defineService` refuses them, one at each start, so this finds all of
// them at once. Where the code doesn't show a method, its form or its `rowless`, the
// finding says so.

import { Node } from "ts-morph";
import type { UpgradeApp } from "../app";
import { checksOther } from "../code/accessForms";
import { type Kit, type KitMethod, kitMethodIn, kitMethodOf, kitOf } from "../code/kits";
import { coreName } from "../code/quickdraw";
import { type Answer, hasKey } from "../code/schemas";
import {
  aboutPolicy,
  definedIn,
  type Member,
  type Members,
  membersOf,
  type Service,
  serviceName,
  servicesOf,
} from "../code/services";
import {
  onEveryPath,
  type Option,
  optionIn,
  optionOf,
  placeOf,
  setTo,
  shownAs,
  textsOf,
  valueOf,
  within,
  withOneValue,
} from "../code/values";
import type { Finding, UpgradeNote } from "../notes";

/** Methods that need a look, most often one: where their access form stands, and what it does. */
interface Look {
  readonly names: readonly string[];
  readonly at: Node;
  readonly access: string;
}

const UNSEEN = "stands where the code doesn't show it: look which row it checks";

/** Whether a method has `rowless: true`. With `false` it's as good as left out. */
function isRowless(app: UpgradeApp, optOut: Option): Answer {
  if (optOut.state !== "there") {
    return optOut.state === "missing" ? "no" : "hidden";
  }
  const value = valueOf(app, setTo(optOut));
  return Node.isTrueLiteral(value) ? "yes" : Node.isFalseLiteral(value) ? "no" : "hidden";
}

/** What a form is found by, with a word of doubt when a `rowless` may be out of sight. */
function unlessRowless(other: string, isHidden: boolean): string {
  return isHidden ? `${other}, unless a \`rowless\` that the code doesn't show allows it` : other;
}

/** A kit's `crud.handlers(contract, { ... })`. */
type Handlers = Pick<KitMethod, "call" | "kit">;

/** The methods whose check a kit leaves to their form, also those that the contract calls something else. */
function asksOf(app: UpgradeApp, { kit, call }: Handlers): string[] {
  const forms = setTo(optionOf(app, call.getArguments()[1], "access"));
  // The search kit has one form, and no method with an `id`.
  const names =
    forms === undefined || kit.asks.length === 0
      ? []
      : membersOf(app, forms).members.map(({ name }) => name);
  return [...kit.asks, ...names.filter((name) => ![...kit.asks, ...kit.rest].includes(name))];
}

/** Whether the contract can have the method `name` of `kit`, as far as it shows that. */
function isInContract(app: UpgradeApp, { contract }: Service, kit: Kit, name: string): boolean {
  const calls = contract === undefined ? [] : definedIn(app, contract, "methods").calls;
  const own = calls.filter(({ call }) => kitOf(app, call, "contract") === kit);
  return own.length === 0 || own.some(({ call }) => kit.has(app, call.getArguments()[0], name));
}

/**
 * Those of a kit's methods `names` whose form doesn't check the row, or can't be seen. The
 * forms are in the kit's `access`, and its `rowless` lists the methods that are meant so.
 */
function made(
  app: UpgradeApp,
  service: Service,
  { kit, call }: Handlers,
  names: readonly string[],
): Look[] {
  const [, options] = call.getArguments();
  const access = withOneValue(optionOf(app, options, "access"));
  const optOut = onEveryPath(optionOf(app, options, "rowless"));
  // `undefined` when there may be a list that the code doesn't show
  const rowless = optOut.state === "missing" ? [] : textsOf(app, setTo(optOut));
  const forms = names
    .filter((name) => rowless?.includes(name) !== true)
    .map((name) => ({ name, form: withOneValue(within(app, access, name)) }));
  const looks = forms.flatMap(({ name, form }): Look[] => {
    const other = form.state === "there" ? checksOther(app, form, service) : undefined;
    return form.state === "there" && other !== undefined
      ? [{ names: [name], at: placeOf(form), access: unlessRowless(other, rowless === undefined) }]
      : [];
  });
  const unseen = forms
    .filter(({ name, form }) => form.state === "hidden" && isInContract(app, service, kit, name))
    .map(({ name }) => name);
  const at = access.state === "there" ? access.node : call;
  return [...looks, ...(unseen.length > 0 ? [{ names: unseen, at, access: UNSEEN }] : [])];
}

/** A method that the service names itself: written out, made by a function, or taken from a kit. */
function named(app: UpgradeApp, service: Service, method: Member): Look[] {
  const { name, node } = method;
  const rowless = isRowless(app, onEveryPath(optionIn(app, method, "rowless")));
  if (rowless === "yes") {
    return [];
  }
  const access = withOneValue(optionIn(app, method, "access"));
  if (access.state === "there") {
    const other = checksOther(app, access, service);
    return other === undefined
      ? []
      : [
          {
            names: [name],
            at: placeOf(access),
            access: unlessRowless(other, rowless === "hidden"),
          },
        ];
  }
  const taken = kitMethodIn(app, method);
  if (taken !== undefined) {
    const names = [taken.name].filter((it) => !taken.kit.rest.includes(it));
    return made(app, service, taken, names).map((look) => ({ ...look, names: [name] }));
  }
  return access.state === "hidden" ? [{ names: [name], at: node, access: UNSEEN }] : [];
}

/** The kits' methods whose input has no `id`. What `create` takes is up to the app. */
const WITHOUT_ID = new Set([
  ...["list", "getMany", "bulkUpdate", "bulkDelete", "search"],
  ...["invite", "inviteByName", "remove", "leave", "setRole", "listMembers"],
  ...["adminList", "adminCreate", "adminMeta"],
]);

/** Whether the input of the contract's method `name` has `id`. */
function takesId(app: UpgradeApp, { contract }: Service, name: string): Answer {
  if (contract === undefined) {
    return "hidden";
  }
  const { members, calls, hidden } = definedIn(app, contract, "methods");
  const method = members.find((it) => it.name === name);
  if (method === undefined && name === "create") {
    const inputs = calls.map(({ call }) =>
      within(app, optionOf(app, call.getArguments()[0], name), "input"),
    );
    const input = inputs.find(({ state }) => state === "there");
    return input === undefined ? "hidden" : hasKey(app, setTo(input), "id");
  }
  if (method === undefined) {
    return hidden.length > 0 ? "hidden" : WITHOUT_ID.has(name) ? "no" : "yes";
  }
  // fetch: crud.contract({ get: true }).get
  const kits = kitMethodOf(app, method.value, "contract");
  if (kits !== undefined) {
    return kits.kit.asks.includes(kits.name) ? "yes" : "no";
  }
  const { value, from } = shownAs(app, method);
  if (!Node.isCallExpression(value)) {
    return "hidden";
  }
  const input = withOneValue(optionOf(app, value.getArguments()[0], "input", from));
  if (input.state === "there") {
    return hasKey(app, input.value, "id");
  }
  // Another package's function can bring an input of its own.
  const isWhole = input.state === "missing" && coreName(app, value.getExpression()) !== undefined;
  return isWhole ? "no" : "hidden";
}

/**
 * The contract's methods that the service doesn't show, or that what it doesn't show can
 * replace, and that their form has to check. `undefined` when the contract doesn't show
 * them all either.
 */
function unseenIn(
  app: UpgradeApp,
  { contract }: Service,
  { members, calls }: Members,
): string[] | undefined {
  const declared = contract && definedIn(app, contract, "methods");
  if (declared === undefined || declared.hidden.length > 0) {
    return undefined;
  }
  const shown = calls.filter(({ isOpen }) => isOpen !== true);
  const ofKits = declared.calls.flatMap(({ call }) => {
    const kit = kitOf(app, call, "contract");
    const [options] = call.getArguments();
    const isShown = (name: string): boolean =>
      shown.some((it) => kitOf(app, it.call, "handlers") === kit && !it.without.has(name));
    return kit === undefined
      ? []
      : kit.asks.filter((name) => !isShown(name) && kit.has(app, options, name));
  });
  return [...declared.members.map(({ name }) => name), ...ofKits].filter(
    (name) => !members.some((it) => it.name === name && it.isOpen !== true),
  );
}

function findingsOf(app: UpgradeApp, service: Service): Finding[] {
  const policy = aboutPolicy(app, service);
  // Without one there are no rows to check, and nothing was ever refused.
  if (policy === undefined) {
    return [];
  }
  const of = `of \`${serviceName(app, service)}\``;
  const methods = definedIn(app, service.call, "methods");
  const unseen = unseenIn(app, service, methods);
  const looks = [
    ...methods.members.flatMap((member) => named(app, service, member)),
    ...methods.calls.flatMap(({ call, without }) => {
      const kit = kitOf(app, call, "handlers");
      const names = kit === undefined ? [] : asksOf(app, { kit, call });
      const own = names.filter((name) => !without.has(name));
      return kit === undefined ? [] : made(app, service, { kit, call }, own);
    }),
    ...methods.hidden.map((at) => ({ names: unseen ?? [], at, access: UNSEEN })),
  ];
  const found = looks.flatMap(({ names, at, access }) => {
    const answers = names.map((name) => ({ name, id: takesId(app, service, name) }));
    const asked = answers.filter(({ id }) => id !== "no");
    const [is, its] = asked.length > 1 ? ["take", "their"] : ["takes", "its"];
    const input = asked.every(({ id }) => id === "yes")
      ? `${is} an \`id\``
      : `may take an \`id\`: ${its} input can't be read here`;
    const text = `${asked.map(({ name }) => `\`${name}\``).join(", ")} ${of} ${input}`;
    return asked.length === 0 ? [] : [app.at(at, `${text}, and ${its} access ${access}${policy}`)];
  });
  const rest = `the code doesn't show which methods ${of} are here: look for one that takes an \`id\``;
  return [
    ...found,
    ...(unseen === undefined ? methods.hidden.map((node) => app.at(node, rest)) : []),
  ];
}

export const rowlessMethods: UpgradeNote = {
  id: "rowless-methods",
  title: "A method that takes an `id` checks that row, or says that it doesn't",
  todo: "Decide for each one who may reach which row. `access: { entry: L }` lets the service's policy decide about the row that `id` names. `rowless: true` says that everybody whom the form admits may reach any row, or that `id` is the new row's own, made by the client (a kit takes `rowless: [\"get\"]`). Until then the server doesn't start, and `docs:generate` fails.",
  detect: (app) => servicesOf(app).flatMap((service) => findingsOf(app, service)),
};
