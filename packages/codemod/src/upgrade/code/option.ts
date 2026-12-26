// The answer to whether an object has an option, and how the answers for several objects
// become one: for what is spread into an object, and for the sides of a condition.

import type { CallExpression, Node } from "ts-morph";
import type { Written } from "./syntax";

/** A call that led into a function of the app's own: it says what the function's parameters hold. */
export interface Entered {
  readonly fn: Written;
  readonly call: CallExpression;
  /** The call that led to this one, when it stands in such a function itself. */
  readonly from: Entered | undefined;
}

/** What something is set to. */
export interface Setting {
  /** As it's written. */
  readonly value: Node | undefined;
  /** The call that led to where it's written. */
  readonly from: Entered | undefined;
}

/** An option that the code shows. */
export interface There extends Setting {
  readonly state: "there";
  /** The property that sets it. */
  readonly node: Node;
  /** Whether one side of a condition lacks it. */
  readonly isPartly?: boolean;
  /** Whether another side has another value for it, which isn't in `value`. */
  readonly isVarying?: boolean;
  /** Whether it's seen only through a function of the app's, the rest of a pattern or a name in brackets. */
  readonly isIndirect?: boolean;
}

/** Whether an object has an option, as far as the code shows. */
export type Option =
  | There
  | { readonly state: "missing" }
  /** The object, or a part of it, is built where this can't see it. */
  | {
      readonly state: "hidden";
      /** The expressions that can hold it and that the code doesn't show. */
      readonly by: readonly Node[];
    };

export const MISSING: Option = { state: "missing" };

/** The option is written there and holds `undefined`, which also takes an earlier value away. */
export const UNDEFINED: Option = { state: "missing" };

/** The same, on one side of a condition. */
export const PARTLY_UNDEFINED: Option = { state: "missing" };

export function hidden(...by: readonly Node[]): Option {
  return { state: "hidden", by };
}

/** What an option is set to, `undefined` when it isn't there. */
export function setTo(option: Option): Node | undefined {
  return option.state === "there" ? option.value : undefined;
}

/** Where an option is written: its property, or what a call gives for that. */
export function placeOf({ node, value }: There): Node {
  const isGiven = value !== undefined && value !== node && !value.getAncestors().includes(node);
  return isGiven ? value : node;
}

/** Whether the option is there whatever the conditions come to. */
export function isWhole(option: Option): boolean {
  return option.state === "there" && option.isPartly !== true;
}

/**
 * The option for a note that asks whether it's missing: hidden when a condition can leave it
 * out. With a condition in the call itself, or in a `const`, it counts as there.
 */
export function onEveryPath(option: Option): Option {
  return option.state === "there" && option.isPartly === true && option.isIndirect === true
    ? hidden(option.node)
    : option;
}

/** The first of `options` that is there, hidden when one may be, and `otherwise` without any. */
export function oneOf(options: readonly Option[], isPartly: boolean, otherwise: Option): Option {
  const there = options.filter((it) => it.state === "there");
  const by = options.flatMap((it) => (it.state === "hidden" ? it.by : []));
  if (there[0] === undefined) {
    return by.length > 0 ? hidden(...by) : otherwise;
  }
  return {
    ...there[0],
    isPartly,
    isVarying: there.length > 1 || there[0].isVarying === true,
    isIndirect: there.every((it) => it.isIndirect === true),
  };
}

/** The option when any of several objects has it, and hidden when one of them may. */
export function anyOf(options: readonly Option[]): Option {
  const isTaken = options.some((it) => it === UNDEFINED || it === PARTLY_UNDEFINED);
  return oneOf(options, !options.every(isWhole), isTaken ? PARTLY_UNDEFINED : MISSING);
}
