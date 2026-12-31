// What `editsOf` keeps (`editsOf.ts`; RFC 0003 section 11.4): all that somebody has changed and the server doesn't have yet, by
// row and field, whose it is, and the words about it. What becomes of it is in `editsRules.ts`.
//
// React-free, and TanStack-free.

import { QuickdrawError, type WireIssue } from "../protocol/errors";
import { isRecord } from "../protocol/guards";
import type { NumberText } from "./numbers";
import { isSameValue } from "./values";
import { rethrowLater } from "./watch";

export type Fields = Readonly<Record<string, unknown>>;
type Timer = ReturnType<typeof setTimeout>;
/** A row as the page has it. */
export type EditedRow = Fields & { readonly id: string };

/** What became of a call that failed: the server said no, it never left, or nobody knows. */
export type Fate = "refused" | "unsent" | "unknown";

/** The world around the changes: a connection's (`editsOf.ts`), or a test's. */
export interface EditsWorld {
  /** Makes one call. What it changes shows all over the page until the answer. */
  send(input: EditedRow): Promise<unknown>;
  /** Shows `fields` over row `id` all over the page, until the function that it gives back is called. */
  show(id: string, fields: Fields): () => void;
  /** The line that is there now, another object for each hello, or `undefined`. */
  line(): object | undefined;
  /** True while whoever was here is signed out, and nobody else has come: what they change is still theirs. */
  isSignedOut(): boolean;
  /** True while the server has asked for a break. */
  isResting(): boolean;
  /** Whoever is here now, for `isTheirs`. */
  sign(): unknown;
  /**
   * Whether what was signed so may be shown to, and sent as, whoever is here now. `undefined` while nobody knows: the
   * credentials are others, and the server hasn't said yet whose they are.
   */
  isTheirs(signed: unknown): boolean | undefined;
  fateOf(error: QuickdrawError): Fate;
  /** Calls `moved` whenever one of those may be another; gives back what ends that. */
  listen(moved: () => void): () => void;
}

/** What an app says about its changes (`EditsTarget`), without the types of its contract. */
export interface EditsRules {
  readonly saves: "each" | "together" | "new";
  readonly key?: string | undefined;
  readonly check?:
    | Readonly<Record<string, ((value: unknown, all: Fields) => string | undefined) | undefined>>
    | undefined;
  readonly why?: ((error: QuickdrawError) => string) | undefined;
  readonly refused?: ((answer: unknown) => string | undefined) | undefined;
  readonly onSaved?: ((answer: unknown) => void) | undefined;
  /** Default: the reader's own. */
  readonly numbers?: NumberText | undefined;
}

/** How a value stands in a field that one types in. */
export interface Format {
  read(text: string): unknown;
  write(value: unknown): string;
  /** A text of many lines, which a pause saves. */
  readonly isLong: boolean;
}

/** What somebody typed or chose. */
export interface Change {
  readonly value: unknown;
  /** As it was typed. What was chosen has none: refused, it goes back, where a text stays. */
  readonly text?: string;
  readonly format?: Format;
}
export type Changes = ReadonlyMap<string, Change>;

/** What stands in one field, as far as it isn't the row's. */
export interface Edit {
  /** What somebody typed or chose, until the server has it. */
  now?: Change | undefined;
  wrong?: string | undefined;
  /** `wrong` is the server's, and stays until its own field changes. One of `check` is looked at again with the whole row. */
  isServers?: boolean;
  /** Somebody was done with it, and only `check` holds it back: it goes along as soon as it's right. */
  isHeld?: boolean;
  /**
   * Nobody knows what the server has, after an answer that got lost for example, or since two rows of the page say different
   * things, until the server says yes again. Whatever somebody is done with goes there.
   */
  isUnsure?: boolean | undefined;
  /** Somebody writes a text of many lines, and hasn't left it. */
  isWriting?: boolean;
  /** That text as they typed it, once a pause has saved it. */
  kept?: string | undefined;
  pause?: Timer | undefined;
}

/** What goes to the server as one call: a field, or a whole form. */
export interface Parcel {
  /** Taken down when somebody was done with it, and not sent yet. */
  asked?: Changes | undefined;
  /** On its way. */
  sent?: Changes | undefined;
  /** The line it failed on: it waits for another one. */
  notOn?: object | undefined;
  /** Ours, taken off the page's row in this turn. The page hears of that a microtask later, and its row has it until then. */
  over?: Changes | undefined;
  /** Runs while something has just happened in a field. */
  quiet?: Timer | undefined;
  /** `asked` waits until nothing has for a moment. */
  isNoisy?: boolean;
  /** `asked` as the page shows it already. */
  shown?: { readonly asked: Changes; readonly hide: () => void } | undefined;
}

/** All that is changed in one row. */
export interface RowChanges {
  readonly id: string;
  /**
   * What the server has, as far as this page knows: every field that some part of it has shown, and what the server has said
   * yes to. What of ours lies over it isn't in here.
   */
  row: Fields;
  /** Since when `row` is so (`EditsState.clock`). A row that the page had before that is an older one. */
  asOf: number;
  readonly edits: Map<string, Edit>;
  /** By field, or the one of a form under `""`. */
  readonly parcels: Map<string, Parcel>;
  /** What's wrong with the whole form. */
  wrong?: string | undefined;
  /** A page has shown it since somebody listens. What is refused later isn't, and waits for the page to come back. */
  isShown: boolean;
  /**
   * The page has gone while nobody was signed in, or nobody knew who was, and has left all that was typed. Somebody else who
   * comes ends that, so one listens for them (`keepUp`).
   */
  isLeft?: boolean;
  /** The older changes to the same row that these went into (`join`). */
  into?: RowChanges;
}

/** All that is kept of one person's changes. */
export interface Kept {
  /** Whose they are (`EditsWorld.sign`), from the first one on. */
  by?: unknown;
  readonly rows: Map<string, RowChanges>;
  /** The changes that were saved last in each row, while somebody listens. */
  readonly saved: Map<string, RowChanges>;
}

/** What is kept of whoever is here now, as far as one knows (`sortOut`), and all that the rules need to know beside it. */
export interface EditsState extends Kept {
  readonly rules: EditsRules;
  readonly world: EditsWorld;
  /** Each field saves itself, and there is no form. */
  readonly isEach: boolean;
  /**
   * What was kept when the credentials changed, until the server says who is here now. Nobody sees any of it meanwhile, and
   * nothing of it goes.
   */
  aside: Kept | undefined;
  /** One more with each row that the page has for the first time, and with each yes of the server. */
  clock: number;
  /** When the page first had a row. */
  readonly seen: WeakMap<EditedRow, number>;
  /** The fields in which a row had something of ours when the page had it, and not what the server has. */
  readonly mixed: WeakMap<EditedRow, Set<string>>;
  /** Another one each time that the page has gone. */
  visit: object;
  /**
   * The fields that the page has inputs for: it can say there what's wrong with them. A page that is there again right after it
   * has gone still has those that it had, until it reads one anew.
   */
  inputs: { readonly visit: object; readonly fields: Set<string> };
  /** For each row that somebody has touched an object that is another one with each change of it (`edits.ts`). */
  readonly stamps: Map<string, object>;
  readonly listeners: Set<() => void>;
  /** What the listeners were told last, until something changes. */
  snapshot: unknown;
  /** Somebody else is here, or may be, or it's the same one after all, and the listeners haven't heard of it yet. */
  isUntold: boolean;
  /** There were listeners, and the last one has gone. */
  hasLeft: boolean;
  stopListening: (() => void) | undefined;
}

export const isAlike = (one: Change | undefined, other: Change | undefined): boolean =>
  one !== undefined && other !== undefined && isSameValue(one.value, other.value);

/** Row `id` is another one now, for a page that leaves out what hasn't changed, and for the inputs that it has until then. */
export function renew({ stamps }: EditsState, id: string): void {
  stamps.set(id, {});
}

/** Nothing in a row waits for a quiet moment any more. */
export function calm(one: RowChanges): void {
  for (const parcel of one.parcels.values()) {
    clearTimeout(parcel.quiet);
    parcel.quiet = undefined;
    parcel.isNoisy = false;
  }
}

/** Nothing is kept for what nobody has touched, or what is done. */
export function tidy(state: EditsState, one: RowChanges): void {
  for (const [field, { now, wrong, kept, isUnsure }] of one.edits) {
    if (now === undefined && wrong === undefined && kept === undefined && isUnsure !== true) {
      one.edits.delete(field);
    }
  }
  for (const [key, { asked, sent, quiet, over }] of one.parcels) {
    if ([asked, sent, quiet, over].every((part) => part === undefined)) {
      one.parcels.delete(key);
    }
  }
  const isEmpty = one.edits.size === 0 && one.parcels.size === 0 && one.wrong === undefined;
  // Somebody else may have changed the same row since
  if (isEmpty && state.rows.get(one.id) === one) {
    state.rows.delete(one.id);
  }
}

/** Nothing of these changes lies over the page's rows any more, and none of them waits for a moment to go by. */
function takeDown({ rows }: Kept): void {
  for (const one of rows.values()) {
    calm(one);
    for (const { pause } of one.edits.values()) {
      clearTimeout(pause);
    }
    for (const parcel of one.parcels.values()) {
      parcel.shown?.hide();
      parcel.shown = undefined;
    }
  }
}

/**
 * Whoever made the changes `newer`, before the server had said who they are, is the one who made `older`. In a field stands
 * what they typed last, and all that they were done with goes. Of the page's rows both have heard (`look`).
 */
function join(state: EditsState, older: RowChanges, newer: RowChanges): void {
  older.isShown ||= newer.isShown;
  for (const [field, edit] of newer.edits) {
    if (edit.now !== undefined) {
      older.edits.set(field, edit);
    }
  }
  calm(newer);
  for (const [key, { asked }] of newer.parcels) {
    if (asked !== undefined) {
      const parcel = older.parcels.get(key) ?? {};
      parcel.asked = new Map([...(parcel.asked ?? []), ...asked]);
      older.parcels.set(key, parcel);
    }
  }
  newer.into = older;
  lookAgain(state, older);
  older.wrong = newer.wrong;
}

/**
 * Sees to it that `rows` and `saved` are of whoever is here now, before anybody looks at them, adds to them or sends anything.
 * What is somebody else's is forgotten. What may be is put aside until the server says who is here, and is there again if it's
 * still the same one, along with what they have typed since.
 */
export function sortOut(state: EditsState): void {
  const { by, rows, saved, aside, world } = state;
  const isTheirs = by === undefined || world.isTheirs(by);
  const isBack = aside && world.isTheirs(aside.by);
  if (isTheirs === true && isBack === undefined) {
    return;
  }
  const others = new Set<string>();
  state.aside = isBack === undefined ? aside : undefined;
  if (isTheirs !== true) {
    const had: Kept = { by, rows: new Map(rows), saved: new Map(saved) };
    takeDown(had);
    rows.clear();
    saved.clear();
    state.by = undefined;
    for (const id of [...had.rows.keys(), ...had.saved.keys()]) {
      others.add(id);
    }
    if (isTheirs === undefined && others.size > 0) {
      state.aside = had;
    }
  }
  if (aside !== undefined && isBack === true) {
    for (const [id, older] of aside.rows) {
      const newer = rows.get(id);
      if (newer !== undefined) {
        join(state, older, newer);
      }
      rows.set(id, older);
      others.add(id);
    }
    for (const [id, last] of aside.saved) {
      saved.set(id, saved.get(id) ?? last);
      others.add(id);
    }
    state.by = aside.by;
  }
  for (const id of others) {
    renew(state, id);
    state.snapshot = undefined;
    state.isUntold = true;
  }
}

/** What is kept of row `id`, of whoever is here now. */
function keptOf(state: EditsState, kind: "rows" | "saved", id: string): RowChanges | undefined {
  // Nothing is there, whosever it would be: that's how it is with most rows of a list
  if (state.aside === undefined && !state[kind].has(id)) {
    return undefined;
  }
  sortOut(state);
  return state[kind].get(id);
}

/** The changes to row `id`, of whoever is here now. */
export const find = (state: EditsState, id: string | undefined): RowChanges | undefined =>
  id === undefined ? undefined : keptOf(state, "rows", id);

/** The changes to row `id` that were saved last, while somebody listens. */
export const savedOf = (state: EditsState, id: string): RowChanges | undefined =>
  keptOf(state, "saved", id);

/** Where `one` is kept: with what is here, or aside. Nowhere once it's somebody else's. */
export function whereIs(state: EditsState, one: RowChanges): Kept | undefined {
  sortOut(state);
  return [state, state.aside].find((kept) => kept?.rows.get(one.id) === one);
}

/** When the page first had `row`: of two, the later one is the newer one. */
export function firstHad(state: EditsState, row: EditedRow): number {
  let at = state.seen.get(row);
  if (at === undefined) {
    state.clock += 1;
    at = state.clock;
    state.seen.set(row, at);
  }
  return at;
}

/** What of ours lies over `field` of the page's rows. */
function oursOver(state: EditsState, one: RowChanges, field: string): readonly Change[] {
  const { sent, shown } = one.parcels.get(parcelKey(state, field)) ?? {};
  return [sent, shown?.asked].flatMap((ours) => ours?.get(field) ?? []);
}

/**
 * Part of a page has `row`, or an input that was made for it. The newest row says what the server has, but not in a field that
 * had something of ours in it. Any other may have been drawn long ago, or be there again after a refusal: where it says
 * something else than what is known, nobody knows.
 */
export function see(state: EditsState, one: RowChanges, row: EditedRow): void {
  const at = firstHad(state, row);
  const mixed = state.mixed.get(row) ?? new Set<string>();
  const known: Record<string, unknown> = { ...one.row };
  for (const [field, value] of Object.entries(row)) {
    const ours = oursOver(state, one, field);
    if (ours.some((change) => isAlike(change, { value }))) {
      state.mixed.set(row, mixed.add(field));
    }
    if (ours.length === 0) {
      const isFirst = !Object.hasOwn(known, field);
      const isSure = !mixed.has(field) && (isFirst || at >= one.asOf);
      const isTyped = one.edits.get(field)?.now !== undefined;
      if (!isSure && (isFirst || (isTyped && !isSameValue(known[field], value)))) {
        editOf(one, field).isUnsure = true;
      }
      if (isSure || isFirst) {
        known[field] = value;
      }
    }
  }
  one.row = known;
  one.asOf = Math.max(one.asOf, at);
}

/** The changes to `row`, if there are any, which hear that the page has it. */
export function look(state: EditsState, row: EditedRow): RowChanges | undefined {
  const one = find(state, row.id);
  if (one !== undefined) {
    see(state, one, row);
    one.isShown = true;
  }
  // Those that wait for a hello hear of it too: what the page has heard of the server by then is news for them as well
  const other = state.aside?.rows.get(row.id);
  if (other !== undefined) {
    see(state, other, row);
  }
  return one;
}

/** What a field shows while nothing of somebody's stands in it: what the server has. */
export function hadIn(state: EditsState, row: EditedRow, field: string): unknown {
  const one = find(state, row.id);
  const over = one?.parcels.get(parcelKey(state, field))?.over;
  return isAlike(over?.get(field), { value: row[field] }) ? one?.row[field] : row[field];
}

/** The changes to `row`, made if there are none. */
export function open(state: EditsState, row: EditedRow): RowChanges {
  sortOut(state);
  const { rows, saved, aside, rules, world } = state;
  const had = look(state, row);
  if (had !== undefined) {
    return had;
  }
  const isBlank = rules.saves === "new";
  // What the server said yes to last is known, though the page may not be drawn again since. A new form is blank again
  const last = isBlank ? undefined : saved.get(row.id);
  const one: RowChanges = {
    id: row.id,
    row: last?.row ?? {},
    asOf: last?.asOf ?? 0,
    edits: new Map(),
    parcels: new Map(),
    isShown: true,
  };
  state.by ??= world.sign();
  rows.set(row.id, one);
  see(state, one, row);
  // More is known of it than the page's row says, but not whether that may be told
  if (!isBlank && (aside?.rows.has(row.id) === true || aside?.saved.has(row.id) === true)) {
    doubt(one, Object.keys(row));
  }
  return one;
}

export function editOf(one: RowChanges, field: string): Edit {
  let edit = one.edits.get(field);
  if (edit === undefined) {
    edit = {};
    one.edits.set(field, edit);
  }
  return edit;
}

const parcelKey = (state: EditsState, field: string): string => (state.isEach ? field : "");

export function parcelOf(state: EditsState, one: RowChanges, field = ""): Parcel {
  const key = parcelKey(state, field);
  let parcel = one.parcels.get(key);
  if (parcel === undefined) {
    parcel = {};
    one.parcels.set(key, parcel);
  }
  return parcel;
}

/** What is asked for of a field, and what is on its way. */
export function underway(
  state: EditsState,
  one: RowChanges,
  field: string,
): { readonly asked: Change | undefined; readonly sent: Change | undefined } {
  const { asked, sent } = one.parcels.get(parcelKey(state, field)) ?? {};
  return { asked: asked?.get(field), sent: sent?.get(field) };
}

/** What an app's own function says. One that throws says nothing, and is reported as a listener's error is. */
export function saidBy<T>(ask: () => T): T | undefined {
  try {
    return ask();
  } catch (error) {
    rethrowLater(error);
    return undefined;
  }
}

/** The server's sentences about an input. Nobody has looked at them on their way here, and they become words on a page. */
function issuesOf({ code, data }: QuickdrawError): readonly WireIssue[] {
  const issues: unknown = code === "VALIDATION" && isRecord(data) ? data.issues : undefined;
  return (Array.isArray(issues) ? (issues as unknown[]) : []).filter(
    (issue): issue is WireIssue =>
      isRecord(issue) && Array.isArray(issue.path) && typeof issue.message === "string",
  );
}

/** Words for an error that has none for a field. */
export const wordsFor = (state: EditsState, error: QuickdrawError): string =>
  saidBy(() => state.rules.why?.(error)) ?? issuesOf(error)[0]?.message ?? error.message;

/** All that somebody has typed or chosen in a row, and that isn't saved. */
export const changesIn = ({ edits }: RowChanges): Changes =>
  new Map(
    [...edits].flatMap(([field, { now }]) => (now === undefined ? [] : [[field, now] as const])),
  );

/** What the page itself has to say about a field: as the row stands now, or as it would once `going` has gone. */
export function judge(
  state: EditsState,
  one: RowChanges,
  field: string,
  going?: Changes,
): string | undefined {
  // A form goes as it stood when "Save" was pressed, whatever somebody has typed on since
  const typed = state.isEach || going === undefined ? changesIn(one) : [];
  const all = { ...one.row, ...valuesOf(new Map([...typed, ...(going ?? [])])) };
  const { check = {} } = state.rules;
  // Every object has a `constructor`, and a field may have that name
  const words = Object.hasOwn(check, field)
    ? saidBy(() => check[field]?.(all[field], all))
    : undefined;
  return words === undefined && Number.isNaN(all[field])
    ? wordsFor(state, new QuickdrawError("VALIDATION", "Not a number"))
    : words;
}

export function mark(edit: Edit, wrong: string | undefined, isServers: boolean): void {
  edit.wrong = wrong;
  edit.isServers = isServers;
}

/** Nobody knows what the server has in `fields`, until it says yes to a later change of them. */
export function doubt(one: RowChanges, fields: Iterable<string>): void {
  for (const field of fields) {
    editOf(one, field).isUnsure = true;
  }
}

/**
 * The row has changed, in `field`. So `check` is asked once more about all that it has a word against, and about what somebody
 * is done with and that hasn't gone yet. A sentence of the server goes with its own field only.
 */
export function lookAgain(state: EditsState, one: RowChanges, field?: string): void {
  one.wrong = undefined;
  for (const [name, edit] of one.edits) {
    const isMarked = edit.wrong !== undefined && (edit.isServers !== true || name === field);
    const isHeld = edit.isHeld === true && edit.now !== undefined;
    const isAsked = state.isEach && isAlike(edit.now, underway(state, one, name).asked);
    if (isMarked || isHeld || isAsked) {
      mark(edit, judge(state, one, name), false);
    }
  }
}

/** Whether `was` is what stands in a field. */
const isStill = ({ edits }: RowChanges, field: string, was: Change | undefined): boolean =>
  was === undefined || isAlike(edits.get(field)?.now, was);

/**
 * Whether `check` has a word against one of `fields`, as they would go with `going`. It stands at its field then, or in a form
 * that has no input for that field with the whole form. A field that saves itself is held back until it's right.
 */
export function isAgainst(
  state: EditsState,
  one: RowChanges,
  fields: Iterable<string>,
  going: Changes,
): boolean {
  const { isEach, inputs } = state;
  let isWrong = false;
  let general: string | undefined;
  for (const field of new Set(fields)) {
    const words = judge(state, one, field, going);
    isWrong ||= words !== undefined;
    // Whoever has typed on hears nothing of the older one
    if (words !== undefined && isStill(one, field, going.get(field))) {
      const edit = editOf(one, field);
      mark(edit, words, false);
      edit.isHeld = isEach;
      general ??= isEach || inputs.fields.has(field) ? undefined : words;
    }
  }
  one.wrong = general ?? one.wrong;
  return isWrong;
}

/** The server's sentences by field, the first one for each of `fields`. */
export function sentencesFor(
  error: QuickdrawError,
  key: string | undefined,
  fields: ReadonlySet<string>,
): Map<string, string> {
  const said = new Map<string, string>();
  for (const { path, message } of issuesOf(error)) {
    const field = key !== undefined && path[0] === key ? path[1] : path[0];
    if (typeof field === "string" && fields.has(field) && !said.has(field)) {
      said.set(field, message);
    }
  }
  return said;
}

/** Whether something of a row is asked for or on its way. */
export const isBusy = ({ parcels }: RowChanges): boolean =>
  [...parcels.values()].some(({ asked, sent }) => asked !== undefined || sent !== undefined);

/** What somebody typed, or the text for what they chose. */
export const textOf = ({ value, text }: Change, { write }: Format): string => text ?? write(value);

/** What stands in a field that one types in. */
export function textIn(edit: Edit | undefined, had: unknown, format: Format): string {
  if (edit?.now !== undefined) {
    return textOf(edit.now, format);
  }
  const its = format.write(had);
  // A server that cuts the ends off a text takes no line break from whoever is still writing
  return edit?.kept !== undefined && edit.kept.trim() === its.trim() ? edit.kept : its;
}

/**
 * Whether there's nothing to save: the server has it, or what one would see of it. Not while that is about to change, because
 * the field is on its way, and not when nobody knows.
 */
export function isNothingNew(
  state: EditsState,
  one: RowChanges,
  field: string,
  change: Change,
): boolean {
  const { asked, sent } = underway(state, one, field);
  // A field can still take back what it asked for. In a form "Save" was pressed for all of it
  const isBound = sent !== undefined || (asked !== undefined && !state.isEach);
  if (isBound || one.edits.get(field)?.isUnsure === true) {
    return false;
  }
  const { value, text, format } = change;
  const had = one.row[field];
  return isSameValue(value, had) || (text !== undefined && text === format?.write(had));
}

/** Whether something of a field can be taken back. */
export function canGoBack(state: EditsState, one: RowChanges, field: string): boolean {
  const { now, wrong } = one.edits.get(field) ?? {};
  return (
    wrong !== undefined || (now !== undefined && !isAlike(now, underway(state, one, field).sent))
  );
}

/** Whether there's something to press "Save" for: also what somebody typed on while the older waits. */
export function canSave(state: EditsState, row: EditedRow): boolean {
  const one = look(state, row);
  const { asked, sent } = (state.isEach ? undefined : one?.parcels.get("")) ?? {};
  if (sent !== undefined) {
    return false;
  }
  if (state.rules.saves === "new" && asked === undefined) {
    return true;
  }
  return one !== undefined && [...one.edits.keys()].some((field) => isToSave(state, one, field));
}

/** Whether what stands in a field is something that nobody has asked to save yet. */
function isToSave(state: EditsState, one: RowChanges, field: string): boolean {
  const { now } = one.edits.get(field) ?? {};
  const { asked, sent } = underway(state, one, field);
  return now !== undefined && !isAlike(asked ?? sent, now) && !isNothingNew(state, one, field, now);
}

/** What `changes` are, by field. */
export const valuesOf = (changes: Changes): Record<string, unknown> =>
  Object.fromEntries([...changes].map(([field, { value }]) => [field, value] as const));

/** The input of the call that saves `changes`. */
export function inputOf(
  { rules }: EditsState,
  { id, row }: RowChanges,
  changes: Changes,
): EditedRow {
  const { id: _id, ...fields } = {
    ...(rules.saves === "new" ? row : {}),
    ...valuesOf(changes),
    id,
  };
  return rules.key === undefined ? { ...fields, id } : { id, [rules.key]: fields };
}
