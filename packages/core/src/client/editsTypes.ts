// What `editsOf` (`editsOf.ts`) takes and gives (RFC 0003 section 11.4), typed by the contract's method. What stands for a
// field has the shape that a drawn input takes, so an app writes one line for each, whatever draws it: `null` where nobody can
// use it, `wrong` as words or `undefined`, and no `onEscape` while there is nothing to take back.

import type { AnyContract } from "../contract/defineContract";
import type { InputOf, MethodName, OutputOf } from "../contract/infer";
import type { QuickdrawError } from "../protocol/errors";
import type { MutationName } from "./mutationTypes";

/** What a call changes: its input but for `id`, or what stands in `key`. */
export type ChangesOf<C extends AnyContract, M extends MethodName<C>, K> = [K] extends [never]
  ? Omit<InputOf<C, M>, "id">
  : K extends keyof InputOf<C, M>
    ? NonNullable<InputOf<C, M>[K]>
    : never;

/** The names of the fields that hold a V, whatever else they can hold. */
type FieldOf<T, V> = { [F in keyof T]-?: V extends NonNullable<T[F]> ? F : never }[keyof T] &
  string;

/** An emptied field is `""`, or no number. Where the method also takes `null`, it's `null`, and the compiler asks for that word. */
type OrNone<V> = null extends V ? [none: null] : [];

/** One of several, or the value itself. */
type OneOf<V> = V extends readonly (infer I)[] ? I : V;

/** One of those that somebody can choose: the value itself, or words for it. */
export type OptionOf<V> = V | { readonly id: V; readonly says: string };

/** A field that one types in. */
export interface TextInput {
  readonly value: string;
  readonly onType: ((text: string) => void) | null;
  /** Not in a field of many lines: there, Enter is a new line. */
  readonly onEnter?: () => void;
  /** Only while there's something to take back. Otherwise the key is for the dialog around the field. */
  readonly onEscape?: () => void;
  readonly onLeave?: () => void;
  readonly wrong: string | undefined;
}

/** A switch, or a tick. */
export interface ToggleInput {
  readonly on: boolean;
  readonly onToggle: ((on: boolean) => void) | null;
  readonly wrong: string | undefined;
}

/** One of several, or a value that one sets without typing. */
export interface ChoiceInput<V> {
  readonly value: V | null;
  readonly onChoose: ((value: V) => void) | null;
  readonly wrong: string | undefined;
}

/** How it stands with all that somebody has changed. A refusal stands at its field, so it isn't in here. */
export type Stands = "saving" | "saved" | "waiting" | null;

/** The inputs of one row. */
export interface RowEdits<T> {
  text<F extends FieldOf<T, string>>(field: F, ...none: OrNone<T[F]>): TextInput;
  /** A text of many lines. */
  long<F extends FieldOf<T, string>>(field: F, ...none: OrNone<T[F]>): TextInput;
  /** Its text has the reader's own decimal sign. */
  number<F extends FieldOf<T, number>>(field: F, ...none: OrNone<T[F]>): TextInput;
  toggle(field: FieldOf<T, boolean>): ToggleInput;
  choice<F extends keyof T & string>(field: F): ChoiceInput<NonNullable<T[F]>>;
  choice<F extends keyof T & string, const O extends readonly OptionOf<OneOf<NonNullable<T[F]>>>[]>(
    field: F,
    options: O | undefined,
  ): ChoiceInput<NonNullable<T[F]>> & { readonly options: O | undefined };
  /** Saves all that isn't saved yet. `null` when there's nothing, or while it's on its way. */
  readonly save: (() => void) | null;
  /** Takes back all that isn't on its way yet. `null` when there's nothing. */
  readonly back: (() => void) | null;
  readonly is: Stands;
  /** What's wrong with the whole form, and belongs to none of its fields. It goes with the next change. */
  readonly wrong: string | undefined;
}

type RowOf<T> = { readonly id: string } & { readonly [F in keyof T]?: unknown };

/** All changes as they are now: another object as soon as one of them is another one. */
export interface Edits<T> {
  /** Without a row, all inputs are empty and off. With `mayChange: false`, they show it, and are off. */
  of(row: RowOf<T> | undefined, how?: { readonly mayChange?: boolean }): RowEdits<T>;
  readonly is: Stands;
}

/** What `editsOf` keeps: the changes to a contract's rows, until the server has them. */
export interface LiveEdits<T> {
  /** The same object while nothing has changed. */
  current(): Edits<T>;
  /**
   * Calls `listener` with each new one, before the input's own function returns, and gives back what ends that. When the
   * last listener has gone, fields that save by themselves send what is typed and right.
   */
  subscribe(listener: (edits: Edits<T>) => void): () => void;
}

/** The changes that {@link editsOf} keeps, and how it saves them. */
export interface EditsTarget<C extends AnyContract, M extends MutationName<C>, K> {
  readonly contract: C;
  readonly method: M;
  /** Where the changes stand in the input, when they don't stand beside `id`: `{ id, data: { name } }` has `key: "data"`. */
  readonly key?: K;
  /** Each field by itself, all changed ones with `save`, or the whole row, for a method that makes one. Default: `"each"`. */
  readonly saves?: "each" | "together" | "new";
  /**
   * What the page itself can say about a field, given its value and the row with all changes. A number that is none is `NaN`,
   * and a field that the page's row doesn't have is `undefined`, in a new row with only an `id` for example.
   */
  readonly check?: {
    readonly [F in keyof ChangesOf<C, M, K>]?: (
      value: ChangesOf<C, M, K>[F] | null | undefined,
      all: Partial<ChangesOf<C, M, K>>,
    ) => string | undefined;
  };
  /** Words for an error that has none for a field. Default: its own message. */
  readonly why?: (error: QuickdrawError) => string;
  /** Words for an answer that is a "no", such as `{ error: "name_taken" }`. */
  readonly refused?: (answer: OutputOf<C, M>) => string | undefined;
  /**
   * It's saved, and nobody has typed on meanwhile. For a new row: it's there now, whatever stands in the form. Not called
   * once the page has gone (its listeners have), so a form that somebody has left takes them nowhere.
   */
  readonly onSaved?: (answer: OutputOf<C, M>) => void;
}

/** What a page keeps of it in its state: `EditsIn<typeof mine>`. */
export type EditsIn<L> = L extends LiveEdits<infer T> ? Edits<T> : never;
