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
  /** Whether one side of a condition lacks it, so that what was set before counts there. */
  readonly isPartly?: boolean;
  /** Whether its value may be `undefined`, which takes away what was set before. */
  readonly isEmptied?: boolean;
  /** Whether that's only because the code doesn't show the value: `env.NAME`. */
  readonly isUnseen?: boolean;
  /** Whether another side has another value for it, which isn't in `value`. */
  readonly isVarying?: boolean;
  /** Whether what comes after it, or another side, has a value for it that the code sets later. */
  readonly isReplaced?: boolean;
  /** Whether it's seen only through a function of the app's, the rest of a pattern or a name in brackets. */
  readonly isIndirect?: boolean;
}

/** An option of an object that is built, or a part of it, where this can't see it. */
export interface Hidden {
  readonly state: "hidden";
  /** The expressions that can hold it and that the code doesn't show. */
  readonly by: readonly Node[];
  /** Whether that's because the code sets it later, or can. */
  readonly isSetLater?: boolean;
}

/** Whether an object has an option, as far as the code shows. */
export type Option = There | Hidden | { readonly state: "missing" };

export const MISSING: Option = { state: "missing" };

/** The option is written there and holds `undefined`, which also takes an earlier value away. */
export const UNDEFINED: Option = { state: "missing" };

/** The same, on one side of a condition. */
export const PARTLY_UNDEFINED: Option = { state: "missing" };

export function hidden(...by: readonly Node[]): Hidden {
  return { state: "hidden", by };
}

/**
 * The option for a note that looks at its value: hidden when another side of a condition, or
 * a later change, has another one, wherever that is written.
 */
export function withOneValue(option: Option): Option {
  const isOther =
    option.state === "there" && (option.isReplaced === true || option.isVarying === true);
  return isOther ? hidden(option.node) : option;
}

/** What an option is set to, `undefined` when it isn't there, or when that's one of several values. */
export function setTo(option: Option): Node | undefined {
  const one = withOneValue(option);
  return one.state === "there" ? one.value : undefined;
}

/** Where an option is written: its property, or what a call gives for that. */
export function placeOf({ node, value }: There): Node {
  const isGiven = value !== undefined && value !== node && !value.getAncestors().includes(node);
  return isGiven ? value : node;
}

/** Whether every side of the conditions sets the option, so that what was set before counts on none. */
export function isSet(option: Option): boolean {
  return option === UNDEFINED || (option.state === "there" && option.isPartly !== true);
}

/** Whether the option is there with a value whatever the conditions come to. */
export function isWhole(option: Option): boolean {
  return option.state === "there" && isSet(option) && option.isEmptied !== true;
}

/** Whether something can hold `undefined`: `unseen` when only its value isn't shown, as with `env.NAME`. */
export type Emptiness = "no" | "unseen" | "yes";

/** What `option` says about that. */
export function emptinessOf(option: Option): Emptiness {
  if (option.state !== "there") {
    return option.state === "hidden" ? "unseen" : "yes";
  }
  return isWhole(option) ? "no" : isSet(option) && option.isUnseen === true ? "unseen" : "yes";
}

/** The same for what can come to any of several. */
export function anyEmptiness(all: readonly Emptiness[]): Emptiness {
  return all.includes("yes") ? "yes" : all.includes("unseen") ? "unseen" : "no";
}

/**
 * The option for a note that asks whether it's missing: hidden when a condition can leave it
 * out. What the call itself sets it to counts as a value, also when the code doesn't show that
 * one: whoever wrote `keyPrefix: env.NAME` there knows of the option.
 */
export function onEveryPath(option: Option): Option {
  if (option.state !== "there" || isWhole(option)) {
    return option;
  }
  const isWritten = isSet(option) && option.isUnseen === true && option.isIndirect !== true;
  return isWritten ? option : hidden(option.node);
}

/**
 * What `options` come to: one that is there, best one that no function leads to, hidden when
 * one may be there, and missing without any. `isPartly` when a side is left without one.
 */
export function oneOf(options: readonly Option[], isPartly: boolean): Option {
  const there = options.filter((it) => it.state === "there");
  const by = options.flatMap((it) => (it.state === "hidden" ? it.by : []));
  const isSetLater = options.some((it) => it.state === "hidden" && it.isSetLater === true);
  const isEmptied =
    isSetLater ||
    options.some(
      (it) => it === UNDEFINED || it === PARTLY_UNDEFINED || (it.state === "there" && it.isEmptied),
    );
  const isUnseen =
    isEmptied &&
    !isSetLater &&
    options.every(
      (it) =>
        it !== UNDEFINED &&
        it !== PARTLY_UNDEFINED &&
        (it.state !== "there" || it.isEmptied !== true || it.isUnseen === true),
    );
  const first = there.find((it) => it.isIndirect !== true) ?? there[0];
  if (first === undefined) {
    const missing = isEmptied ? PARTLY_UNDEFINED : MISSING;
    const isHidden = by.length > 0;
    return isHidden ? { ...hidden(...by), isSetLater } : isPartly ? missing : UNDEFINED;
  }
  // The same text in the same function is the same value.
  const isSame = there.every(
    (it) => it.from === first.from && it.value?.getText() === first.value?.getText(),
  );
  // What stands after it in an object, and isn't shown, can have another one: the last come first here.
  const isOpen = options.slice(0, options.indexOf(first)).some(({ state }) => state === "hidden");
  const isVarying = !isSame || isOpen || there.some((it) => it.isVarying === true);
  const isReplaced = isSetLater || first.isReplaced === true;
  return { ...first, isPartly, isEmptied, isUnseen, isVarying, isReplaced };
}

/** The option when any of several objects has it, and hidden when one of them may. */
export function anyOf(options: readonly Option[]): Option {
  const option = oneOf(options, !options.every(isSet));
  // A side that the code doesn't show can have another value.
  const isOpen = options.some(({ state }) => state === "hidden");
  return option.state === "there" && isOpen ? { ...option, isVarying: true } : option;
}
