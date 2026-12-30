// What a page gets of what somebody has changed (`editsOf.ts`; RFC 0003 section 11.4): for each field what to show, and what one
// can do there. The rules are in `editsRules.ts`.
//
// - Making the inputs of a row tells nobody anything, since a page makes them while it draws.
// - A row has the same inputs, the very same objects, until the row or one of its own changes is another one. So a letter in a
//   list costs one row, for a page that leaves out what hasn't changed.
// - What an input does goes by what is so at that moment, and not by what was drawn: a letter and an Enter may come within one
//   frame, and whoever closes a box says `save?.()` a moment after the last letter, or with the inputs of its first drawing.
//
// React-free, and TanStack-free.

import type { ChoiceInput, Stands, TextInput, ToggleInput } from "./editsTypes";
import { choose, finish, goBack, keepUp, leaveAll, save, settle, type } from "./editsRules";
import {
  canGoBack,
  canSave,
  find,
  firstHad,
  hadIn,
  isBusy,
  look,
  savedOf,
  sortOut,
  textIn,
  type EditedRow,
  type EditsRules,
  type EditsState,
  type EditsWorld,
  type Format,
  type RowChanges,
} from "./editsState";
import { numberText, type NumberText } from "./numbers";

/** `RowEdits` for any field: the contract's types come with `editsOf`. */
export interface AnyRowEdits {
  text(field: string, none?: null): TextInput;
  long(field: string, none?: null): TextInput;
  number(field: string, none?: null): TextInput;
  toggle(field: string): ToggleInput;
  choice(field: string, ...options: readonly unknown[]): ChoiceInput<unknown>;
  readonly save: (() => void) | null;
  readonly back: (() => void) | null;
  readonly is: Stands;
  readonly wrong: string | undefined;
}

export interface AnyEdits {
  of(row: EditedRow | undefined, how?: { readonly mayChange?: boolean }): AnyRowEdits;
  readonly is: Stands;
}

/** The changes to all rows, for `editsOf` and for a test. */
export interface KeptEdits {
  current(): AnyEdits;
  subscribe(listener: (edits: AnyEdits) => void): () => void;
  /** Of how many rows something is kept. */
  size(): number;
}

const wordsAs = (none: null | undefined, isLong: boolean): Format => ({
  read: (text) => (text === "" && none === null ? null : text),
  write: (value) => (typeof value === "string" ? value : ""),
  isLong,
});

const numbersAs = (none: null | undefined, { read, write }: NumberText): Format => ({
  read: (text) => (text.trim() === "" && none === null ? null : read(text)),
  write,
  isLong: false,
});

/** The reader's own way with numbers, made when a page has its first one. */
let readers: NumberText | undefined;

/** Nothing of it is left to save, and nothing is wrong. */
const isDone = (one: RowChanges): boolean =>
  !isBusy(one) &&
  one.wrong === undefined &&
  [...one.edits.values()].every(({ now, wrong }) => now === undefined && wrong === undefined);

/** How it stands with what is asked for in one row. */
function standsOf({ world }: EditsState, { parcels }: RowChanges): Stands {
  const line = world.line();
  let is: Stands = null;
  for (const { asked, sent, notOn } of parcels.values()) {
    if (sent !== undefined || (asked !== undefined && line !== undefined && line !== notOn)) {
      return "saving";
    }
    is = asked === undefined ? is : "waiting";
  }
  return is;
}

function rowStands(state: EditsState, id: string): Stands {
  const one = find(state, id);
  if (one !== undefined && !isDone(one)) {
    return standsOf(state, one);
  }
  return savedOf(state, id) === undefined ? null : "saved";
}

/** How it stands with all rows, once `sortOut` has seen to it whose they are. */
function allStand(state: EditsState): Stands {
  const all = [...state.rows.values()];
  const each = new Set(all.map((one) => standsOf(state, one)));
  if (each.has("saving") || each.has("waiting")) {
    return each.has("saving") ? "saving" : "waiting";
  }
  const isDrawnDone = all.every((one) => !one.isShown || isDone(one));
  return state.saved.size > 0 && isDrawnDone ? "saved" : null;
}

/** Does `run` with what is changed of `row`, if anything is. It says whether that changed something. */
function act(state: EditsState, row: EditedRow, run: (one: RowChanges) => boolean): void {
  const one = look(state, row);
  if (one !== undefined && run(one)) {
    settle(state, one);
  }
}

function back(state: EditsState, row: EditedRow, field?: string): void {
  act(state, row, (one) => {
    goBack(state, one, field);
    return true;
  });
}

/** A field that one types in, of a row that somebody may change. */
function typedIn(state: EditsState, row: EditedRow, field: string, format: Format): TextInput {
  const one = find(state, row.id);
  const edit = one?.edits.get(field);
  const isLeft = state.isEach && one !== undefined && canGoBack(state, one, field);
  const enter = (): void => {
    if (state.isEach) {
      act(state, row, (changes) => finish(state, changes, field, "enter"));
    } else {
      save(state, row);
    }
  };
  return {
    value: textIn(edit, hadIn(state, row, field), format),
    onType: (text) => {
      type(state, row, field, text, format);
    },
    onLeave: () => {
      act(state, row, (changes) => finish(state, changes, field, "leave"));
    },
    wrong: edit?.wrong,
    ...(!format.isLong && { onEnter: enter }),
    ...(isLeft && {
      onEscape: () => {
        back(state, row, field);
      },
    }),
  };
}

/** A field that one sets without typing, of a row that somebody may change. */
function chosenIn(state: EditsState, row: EditedRow, field: string) {
  const edit = find(state, row.id)?.edits.get(field);
  return {
    value: edit?.now === undefined ? hadIn(state, row, field) : edit.now.value,
    wrong: edit?.wrong,
    onChoose: (value: unknown): void => {
      choose(state, row, field, value);
    },
  };
}

/** Gives back the same input for each key, until `isStill` says that it's another one. */
function onceEach() {
  const made = new Map<string, unknown>();
  return <Input>(key: string, make: () => Input, isStill?: (had: Input) => boolean): Input => {
    const had = made.get(key) as Input | undefined;
    if (had !== undefined && isStill?.(had) !== false) {
      return had;
    }
    const input = make();
    made.set(key, input);
    return input;
  };
}

/** What a page draws `row` with. Without a row, or for somebody who may not change it (`isOff`), nothing can be used. */
function inputsOf(state: EditsState, row: EditedRow | undefined, isOff: boolean): AnyRowEdits {
  const on = isOff ? undefined : row;
  const once = onceEach();
  const typed = (field: string, format: Format): TextInput =>
    on === undefined
      ? { value: format.write(row?.[field]), onType: null, wrong: undefined }
      : typedIn(state, on, field, format);
  const chosen = (field: string) =>
    on === undefined
      ? { value: row?.[field], onChoose: null, wrong: undefined }
      : chosenIn(state, on, field);
  /** The key of an input. From now on the page can say what's wrong with that field. */
  const at = (kind: string, field: string, none?: null): string => {
    if (on !== undefined) {
      const { inputs, visit } = state;
      state.inputs = inputs.visit === visit ? inputs : { visit, fields: new Set() };
      state.inputs.fields.add(field);
    }
    return `${kind} ${field} ${none}`;
  };
  const words = (kind: string, field: string, none: null | undefined): TextInput =>
    once(at(kind, field, none), () => typed(field, wordsAs(none, kind === "long")));
  const saveAll = (): void => {
    if (on !== undefined) {
      save(state, on);
    }
  };
  const backAll = (): void => {
    if (on !== undefined) {
      back(state, on);
    }
  };
  return {
    text: (field, none) => words("text", field, none),
    long: (field, none) => words("long", field, none),
    number: (field, none) =>
      once(at("number", field, none), () => {
        const numbers = state.rules.numbers ?? (readers ??= numberText());
        return typed(field, numbersAs(none, numbers));
      }),
    toggle: (field) =>
      once(at("toggle", field), () => {
        const { value, wrong, onChoose } = chosen(field);
        return { on: value === true, onToggle: onChoose, wrong };
      }),
    choice(field, ...options) {
      const make = () => {
        const { value, wrong, onChoose } = chosen(field);
        // What is no number yet is nothing that one could choose
        const its = Number.isNaN(value) ? null : (value ?? null);
        return { value: its, onChoose, wrong, ...(options.length > 0 && { options: options[0] }) };
      };
      return once(at(`choice${options.length}`, field), make, (had) => had.options === options[0]);
    },
    get save() {
      return on !== undefined && canSave(state, on) ? saveAll : null;
    },
    get back() {
      const one = find(state, on?.id);
      const isLeft =
        one !== undefined && [...one.edits.keys()].some((field) => canGoBack(state, one, field));
      return isLeft ? backAll : null;
    },
    get is() {
      return on === undefined ? null : rowStands(state, on.id);
    },
    get wrong() {
      return find(state, on?.id)?.wrong;
    },
  };
}

/** `edits.of`: the same object for a row, until the row or one of its own changes is another one, or the page has gone. */
function inputsFor(state: EditsState): AnyEdits["of"] {
  const made = new WeakMap<EditedRow, { readonly stamp: unknown; readonly inputs: AnyRowEdits }>();
  const off = new WeakMap<EditedRow, AnyRowEdits>();
  const none = inputsOf(state, undefined, true);
  return (row, { mayChange = true } = {}) => {
    if (row === undefined) {
      return none;
    }
    if (!mayChange) {
      const inputs = off.get(row) ?? inputsOf(state, row, true);
      off.set(row, inputs);
      return inputs;
    }
    const had = made.get(row);
    if (had === undefined) {
      firstHad(state, row);
    }
    look(state, row);
    // Another page may have other inputs, and says which by reading them
    const stamp = state.stamps.get(row.id) ?? state.visit;
    if (had !== undefined && had.stamp === stamp) {
      return had.inputs;
    }
    const inputs = inputsOf(state, row, false);
    made.set(row, { stamp, inputs });
    return inputs;
  };
}

/** The changes to the rows of `world`, by `rules`. */
export function createEdits(world: EditsWorld, rules: EditsRules): KeptEdits {
  const visit = {};
  const state: EditsState = {
    rules,
    world,
    isEach: rules.saves === "each",
    rows: new Map(),
    saved: new Map(),
    aside: undefined,
    seen: new WeakMap(),
    mixed: new WeakMap(),
    clock: 0,
    visit,
    inputs: { visit, fields: new Set() },
    stamps: new Map(),
    listeners: new Set(),
    snapshot: undefined,
    isUntold: false,
    hasLeft: false,
    stopListening: undefined,
  };
  const of = inputsFor(state);
  const current = (): AnyEdits => {
    sortOut(state);
    state.snapshot ??= Object.freeze({ of, is: allStand(state) });
    return state.snapshot as AnyEdits;
  };
  return Object.freeze({
    current,
    subscribe(listener: (edits: AnyEdits) => void): () => void {
      const hear = (): void => {
        listener(current());
      };
      state.listeners.add(hear);
      state.hasLeft = false;
      keepUp(state);
      return () => {
        if (state.listeners.delete(hear) && state.listeners.size === 0) {
          leaveAll(state);
        }
      };
    },
    size: () => state.rows.size + (state.aside?.rows.size ?? 0),
  });
}
