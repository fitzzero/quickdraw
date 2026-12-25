// The contracts and the services of an app: `defineContract("name", { ... })`,
// `qd.defineService(contract, { ... })`, and what stands in their `methods` and
// `channels`, also what a kit or another file puts there.

import { type CallExpression, Node, SyntaxKind } from "ts-morph";
import type { UpgradeApp } from "../app";
import { callsOf, coreName, filesWith } from "./quickdraw";
import {
  type Option,
  optionOf,
  plain,
  propertyName,
  textOf,
  valueOf,
  writtenValue,
} from "./values";

/** A property of an object, or of one that is spread into it. */
export interface Member {
  readonly name: string;
  readonly node: Node;
  /** What it's set to, as it's written there. */
  readonly value: Node | undefined;
}

/** What an object is made of. */
export interface Members {
  readonly members: readonly Member[];
  /** The calls whose results are spread into it: `...crud.handlers(task, { ... })`. */
  readonly calls: readonly CallExpression[];
  /** Whether something is spread into it that the code doesn't show. */
  readonly hidden: boolean;
}

const NOTHING: Members = { members: [], calls: [], hidden: false };

/** What `object` is made of, through what is spread into it. */
export function membersOf(app: UpgradeApp, object: Node | undefined, depth = 6): Members {
  const value = valueOf(app, object);
  if (Node.isCallExpression(value)) {
    return { ...NOTHING, calls: [value] };
  }
  if (!Node.isObjectLiteralExpression(value) || depth === 0) {
    return { ...NOTHING, hidden: object !== undefined };
  }
  const parts = value.getProperties().map((property): Members => {
    if (Node.isSpreadAssignment(property)) {
      return membersOf(app, property.getExpression(), depth - 1);
    }
    const member = {
      name: propertyName(property),
      node: property,
      value: writtenValue(property),
    };
    return { ...NOTHING, members: [member] };
  });
  // The last one of a name wins.
  const members = new Map(parts.flatMap((part) => part.members.map((it) => [it.name, it])));
  return {
    members: [...members.values()],
    calls: parts.flatMap(({ calls }) => calls),
    hidden: parts.some(({ hidden }) => hidden),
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
  return filesWith(app, "defineService")
    .flatMap((file) => file.getDescendantsOfKind(SyntaxKind.CallExpression))
    .filter((call) => {
      const callee = plain(call.getExpression());
      // A member of what an app calls `initQuickdraw()`, so it counts by its name.
      return Node.isPropertyAccessExpression(callee)
        ? callee.getName() === "defineService"
        : callee?.getText() === "defineService";
    })
    .map((call) => {
      const [named] = call.getArguments();
      return { call, named, contract: contractOf(app, named) };
    });
}

/** An option of a service's or a contract's definition, its second argument. */
export function definitionOf(app: UpgradeApp, call: CallExpression, name: string): Option {
  return optionOf(app, call.getArguments()[1], name);
}

/** What the definition has under `name`: `methods`, `channels`. */
export function definedIn(app: UpgradeApp, call: CallExpression, name: string): Members {
  const option = definitionOf(app, call, name);
  return option.state === "there"
    ? membersOf(app, option.value)
    : { ...NOTHING, hidden: option.state === "hidden" };
}
