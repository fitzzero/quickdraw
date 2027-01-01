// The contracts and the services of an app: `defineContract("name", { ... })`,
// `qd.defineService(contract, { ... })`, and what stands in their `methods` and
// `channels`, also what a kit or another file puts there.

import { type CallExpression, Node, type ObjectLiteralExpression } from "ts-morph";
import type { UpgradeApp } from "../app";
import { laterOn } from "./changes";
import { declarationOf } from "./names";
import { canBeParameter } from "./parameters";
import { callsOf, coreName, serviceCalls } from "./quickdraw";
import {
  type Entered,
  nameIn,
  type Option,
  optionOf,
  plain,
  type Setting,
  shownAs,
  textOf,
  valueOf,
  withOneValue,
  writtenValue,
} from "./values";

/** A property of an object, or of one that is spread into it, and what it's set to. */
export interface Member extends Setting {
  readonly name: string;
  readonly node: Node;
  /** Whether the caller of the function around it can replace it, by what is spread after it. */
  readonly isOpen?: boolean;
}

/** A call of quickdraw's whose result is spread: `...crud.handlers(task, { ... })`. */
export interface SpreadCall {
  readonly call: CallExpression;
  /**
   * The names that don't come from it, because something after it sets them again, or
   * because a pattern took them out: `const { get, ...rest } = kit`.
   */
  readonly without: ReadonlySet<string>;
  /** The same for any of its methods. */
  readonly isOpen?: boolean;
}

/** What an object is made of. */
export interface Members {
  readonly members: readonly Member[];
  readonly calls: readonly SpreadCall[];
  /** What is spread into it, or it itself, where the code doesn't show what that is. */
  readonly hidden: readonly Node[];
}

const NOTHING: Members = { members: [], calls: [], hidden: [] };

function without(spread: SpreadCall, more: readonly string[]): SpreadCall {
  return { ...spread, without: new Set([...spread.without, ...more]) };
}

/** The rest of an object that a pattern took apart, `rest` in `const { get, ...rest } = kit`. */
function restOf(
  app: UpgradeApp,
  object: Node,
  from: Entered | undefined,
  depth: number,
): Members | undefined {
  const name = plain(object);
  const element = Node.isIdentifier(name) ? declarationOf(app, name) : undefined;
  if (!Node.isBindingElement(element) || element.getDotDotDotToken() === undefined) {
    return undefined;
  }
  const pattern = element.getParent();
  const variable = pattern.getParent();
  const whole = Node.isVariableDeclaration(variable) ? variable.getInitializer() : undefined;
  if (whole === undefined || !Node.isObjectBindingPattern(pattern)) {
    return undefined;
  }
  const taken = pattern
    .getElements()
    .filter((it) => it !== element)
    .map((it) => it.getPropertyNameNode()?.getText() ?? it.getName());
  const { members, calls, hidden } = membersOf(app, whole, from, depth - 1);
  return {
    members: members.filter((member) => !taken.includes(member.name)),
    calls: calls.map((it) => without(it, taken)),
    hidden,
  };
}

/** `made` with what the code sets later on the object that one of `nodes` stands for. */
function withLater(
  app: UpgradeApp,
  { members, calls, hidden }: Members,
  nodes: readonly (Node | undefined)[],
): Members {
  const later = [...new Set(nodes)].flatMap((node) => laterOn(app, node));
  const names = later.flatMap(({ name }) => name ?? []);
  return {
    members: members.filter(({ name }) => !names.includes(name)),
    calls: calls.map((it) => without(it, names)),
    hidden: [...hidden, ...new Set(later.map(({ node }) => node))],
  };
}

/** What `object` is made of, through what is spread into it. `from` is the call that led there. */
export function membersOf(app: UpgradeApp, object: Node, from?: Entered, depth = 6): Members {
  // A function of the app's can make a part: ...methodsFor("task")
  const made = depth > 0 ? shownAs(app, { value: object, from }) : undefined;
  const value = made?.value;
  if (Node.isCallExpression(value) && coreName(app, value.getExpression()) !== undefined) {
    const calls = [{ call: value, without: new Set<string>() }];
    return withLater(app, { ...NOTHING, calls }, [object]);
  }
  if (made === undefined || !Node.isObjectLiteralExpression(value)) {
    const rest = depth > 0 ? restOf(app, object, from, depth) : undefined;
    return rest ?? { ...NOTHING, hidden: [object] };
  }
  return withLater(app, partsOf(app, value, made.from, depth), [object, value]);
}

/** What stands in the literal `value`. */
function partsOf(
  app: UpgradeApp,
  value: ObjectLiteralExpression,
  from: Entered | undefined,
  depth: number,
): Members {
  const parts = value.getProperties().map((property): Members => {
    if (Node.isSpreadAssignment(property)) {
      return membersOf(app, property.getExpression(), from, depth - 1);
    }
    const name = nameIn(app, property);
    return name === undefined
      ? { ...NOTHING, hidden: [property] }
      : {
          ...NOTHING,
          members: [{ name, node: property, value: writtenValue(property), from }],
        };
  });
  // `{ ...handlers, ...methods }`, where `methods` is the function's parameter
  const isOpenAfter = (index: number): boolean =>
    parts.slice(index + 1).some(({ hidden }) => hidden.some(canBeParameter));
  // The last one of a name wins.
  const members = new Map(
    parts.flatMap((part, index) =>
      part.members.map((it) => [
        it.name,
        { ...it, isOpen: it.isOpen === true || isOpenAfter(index) },
      ]),
    ),
  );
  const calls = parts.flatMap((part, index) => {
    const later = parts.slice(index + 1).flatMap((it) => it.members.map(({ name }) => name));
    return part.calls.map((it) => ({
      ...without(it, later),
      isOpen: it.isOpen === true || isOpenAfter(index),
    }));
  });
  return {
    members: [...members.values()],
    calls,
    hidden: parts.flatMap(({ hidden }) => hidden),
  };
}

/** The `defineContract(...)` that `contract`, an expression, stands for. */
export function contractOf(
  app: UpgradeApp,
  contract: Node | undefined,
): CallExpression | undefined {
  const value = valueOf(app, contract);
  return Node.isCallExpression(value) && coreName(app, value.getExpression()) === "defineContract"
    ? value
    : undefined;
}

/** Every contract of the app. */
export function contractsOf(app: UpgradeApp): CallExpression[] {
  return callsOf(app, "defineContract");
}

/** The name in `defineContract("taskService", ...)`, or the text that stands in its place. */
export function contractName(app: UpgradeApp, contract: CallExpression): string {
  const [name] = contract.getArguments();
  return textOf(app, name) ?? name?.getText() ?? "";
}

/** A service: `qd.defineService(contract, { ... })`. */
export interface Service {
  readonly call: CallExpression;
  /** The contract as the call names it. */
  readonly named: Node | undefined;
  /** Its `defineContract(...)`, unless the code doesn't show where it is. */
  readonly contract: CallExpression | undefined;
}

/** Every service of the app, those of its tests too. */
export function servicesOf(app: UpgradeApp): Service[] {
  return serviceCalls(app).map((call) => {
    const [named] = call.getArguments();
    return { call, named, contract: contractOf(app, named) };
  });
}

/** What to call a service in a finding: its contract's name, or the text that stands for the contract. */
export function serviceName(app: UpgradeApp, { contract, named }: Service): string {
  return contract === undefined ? (named?.getText() ?? "") : contractName(app, contract);
}

/** An option of a service's or a contract's definition, its second argument. */
export function definitionOf(app: UpgradeApp, call: CallExpression, name: string): Option {
  return optionOf(app, call.getArguments()[1], name);
}

/**
 * The words that a finding on a service with a policy ends with: none when the code shows
 * the policy. `undefined` for a service without one, which such a finding isn't about.
 */
export function aboutPolicy(app: UpgradeApp, { call }: Service): string | undefined {
  const { state } = definitionOf(app, call, "access");
  if (state === "missing") {
    return undefined;
  }
  return state === "there"
    ? ""
    : "; it matters only if the service has a policy, which the code doesn't show";
}

/** What the definition has under `name`: `methods`, `channels`. */
export function definedIn(app: UpgradeApp, call: CallExpression, name: string): Members {
  const option = withOneValue(definitionOf(app, call, name));
  if (option.state === "there" && option.value !== undefined) {
    return membersOf(app, option.value, option.from);
  }
  return { ...NOTHING, hidden: option.state === "hidden" ? [call] : [] };
}
