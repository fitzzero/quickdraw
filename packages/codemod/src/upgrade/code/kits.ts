// The kits' methods in an app's code. `...crud.handlers(task, { access })` spreads all
// that the kit made, and an app takes a single one as `kit.get`, as
// `{ ...kit.get, ttlMs }` or out of a pattern, `const { get } = kit`.

import { type BindingElement, type CallExpression, Node } from "ts-morph";
import type { UpgradeApp } from "../app";
import { bindingOf, firstOf } from "./names";
import { coreName } from "./quickdraw";
import { plain, valueOf } from "./values";

const KITS = new Set(["crud", "search", "sharing", "admin"].map((kit) => `${kit}.handlers`));

/** One method that a kit made. */
export interface KitMethod {
  /** `crud.handlers(contract, { ... })`. */
  readonly call: CallExpression;
  readonly name: string;
}

/** The member `name` of `object`, when that is what a kit made. */
function memberOf(app: UpgradeApp, object: Node | undefined, name: string): KitMethod | undefined {
  const call = valueOf(app, object);
  return Node.isCallExpression(call) && KITS.has(coreName(app, call.getExpression()) ?? "")
    ? { call, name }
    : undefined;
}

/** The variable whose value a pattern takes apart: `const { list } = crud.handlers(...)`. */
function takenFrom(element: BindingElement): Node | undefined {
  const variable = element.getParent().getParent();
  return Node.isVariableDeclaration(variable) ? variable.getInitializer() : undefined;
}

/** The kit's method that `node` is, `kit.list` or `list`, `undefined` for anything else. */
export function kitMethodOf(app: UpgradeApp, node: Node | undefined): KitMethod | undefined {
  const value = plain(node);
  if (Node.isPropertyAccessExpression(value)) {
    return memberOf(app, value.getExpression(), value.getName());
  }
  const binding = Node.isIdentifier(value) ? bindingOf(value) : undefined;
  return Node.isBindingElement(binding)
    ? memberOf(
        app,
        takenFrom(binding),
        binding.getPropertyNameNode()?.getText() ?? binding.getName(),
      )
    : undefined;
}

/** The kit's method that `node` is, or that is spread into it: `{ ...kit.get, ttlMs: 5_000 }`. */
export function kitMethodIn(app: UpgradeApp, node: Node | undefined): KitMethod | undefined {
  const value = valueOf(app, node);
  const spreads = Node.isObjectLiteralExpression(value)
    ? value.getProperties().filter((it) => Node.isSpreadAssignment(it))
    : [];
  return (
    kitMethodOf(app, node) ??
    firstOf(spreads.toReversed(), (it) => kitMethodOf(app, it.getExpression()))
  );
}
