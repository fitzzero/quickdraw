// What `editsOf` keeps (`editsOf.ts`; RFC 0003 section 11.4): all that somebody has changed and the server doesn't have yet, by
// row and field, and the words about it. What becomes of it is in `editsRules.ts`.
//
// React-free, and TanStack-free.

import { QuickdrawError, type WireIssue } from "../protocol/errors";
import { isRecord } from "../protocol/guards";
import { sameField } from "./live/same";
import type { NumberText } from "./numbers";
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
  /** True while the server has asked for a break. */
  isResting(): boolean;
  /** Whoever is here now, for `isTheirs`. */
  sign(): unknown;
  /** Whether what was signed so may be shown to, and sent as, whoever is here now. */
  isTheirs(signed: unknown): boolean;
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
   * Nobody knows what the server has, after an answer that got lost for example, until it says yes again. Whatever somebody is
   * done with goes there.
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
  /** Of a field: what the server has, as far as this page knows. */
  had?: unknown;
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
  /** Who changed it (`EditsWorld.sign`). */
  readonly by: unknown;
  /** The row as the page has it, with every field that some part of it has shown, and with what the server has said yes to. */
  row: Fields;
  /** How often the server has said yes, and how often it had when the page first had each row. An older one says nothing. */
  yeses: number;
  readonly seen: WeakMap<EditedRow, number>;
  readonly edits: Map<string, Edit>;
  /** By field, or the one of a form under `""`. */
  readonly parcels: Map<string, Parcel>;
  /** What's wrong with the whole form. */
  wrong?: string | undefined;
  /** A page has shown it since somebody listens. What is refused later isn't, and waits for the page to come back. */
  isShown: boolean;
}

export interface EditsState {
  readonly rules: EditsRules;
  readonly world: EditsWorld;
  /** Each field saves itself, and there is no form. */
  readonly isEach: boolean;
  readonly rows: Map<string, RowChanges>;
  /** The rows that were saved while somebody listens, and who saved them. */
  readonly saved: Map<string, unknown>;
  /** The fields that the page has inputs for: it can say there what's wrong with them. */
  readonly inputs: Set<string>;
  /** For each row with changes an object that is another one as soon as one of them is (`edits.ts`). */
  readonly stamps: Map<string, object>;
  readonly listeners: Set<() => void>;
  /** What the listeners were told last, until something changes. */
  snapshot: unknown;
  /** There were listeners, and the last one has gone. */
  hasLeft: boolean;
  stopListening: (() => void) | undefined;
}

export const isAlike = (one: Change | undefined, other: Change | undefined): boolean =>
  one !== undefined && other !== undefined && sameField(one.value, other.value);

/** Row `id` is another one now, for a page that leaves out what hasn't changed. */
export function renew({ rows, saved, stamps }: EditsState, id: string): void {
  if (rows.has(id) || saved.has(id)) {
    stamps.set(id, {});
  } else {
    stamps.delete(id);
  }
}

/** Nothing in a row waits for a quiet moment any more. */
export function calm(one: RowChanges): void {
  for (const parcel of one.parcels.values()) {
    clearTimeout(parcel.quiet);
    parcel.quiet = undefined;
    parcel.isNoisy = false;
  }
}

/** The changes to row `id`. Those of somebody who isn't here any more are forgotten. */
export function find(state: EditsState, id: string | undefined): RowChanges | undefined {
  const one = id === undefined ? undefined : state.rows.get(id);
  if (one === undefined || state.world.isTheirs(one.by)) {
    return one;
  }
  calm(one);
  for (const { pause } of one.edits.values()) {
    clearTimeout(pause);
  }
  for (const { shown } of one.parcels.values()) {
    shown?.hide();
  }
  state.rows.delete(one.id);
  renew(state, one.id);
  return undefined;
}

/** Part of a page has `row`. Another part may have less of it, a list for example, and takes nothing away. */
export function see(one: RowChanges, row: EditedRow): void {
  const { yeses, seen, parcels } = one;
  one.isShown = true;
  if ((seen.get(row) ?? yeses) < yeses) {
    // It was there before the server's last yes
    return;
  }
  seen.set(row, yeses);
  one.row = { ...one.row, ...row };
  for (const [field, parcel] of parcels) {
    const isOurs = parcel.sent !== undefined || parcel.shown !== undefined;
    // Where nothing of ours lies over it, the row has what the server has, also what somebody else has written meanwhile
    if (field in row && !isOurs && !isStillOurs(parcel, row, field)) {
      parcel.had = row[field];
    }
  }
}

/** Whether the page's row still has in `field` what was taken off it in this turn. */
const isStillOurs = ({ over }: Parcel, row: Fields, field: string): boolean =>
  isAlike(over?.get(field), { value: row[field] });

/** What a field shows while nothing of somebody's stands in it: what the server has. */
export function hadIn(state: EditsState, row: EditedRow, field: string): unknown {
  const parcel = state.isEach ? find(state, row.id)?.parcels.get(field) : undefined;
  return parcel !== undefined && isStillOurs(parcel, row, field) ? parcel.had : row[field];
}

/** The changes to `row`, made if there are none. */
export function open(state: EditsState, row: EditedRow): RowChanges {
  let one = find(state, row.id);
  if (one === undefined) {
    one = {
      id: row.id,
      by: state.world.sign(),
      row,
      yeses: 0,
      seen: new WeakMap(),
      edits: new Map(),
      parcels: new Map(),
      isShown: true,
    };
    state.rows.set(row.id, one);
  }
  see(one, row);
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
    // Nothing of that field shows on the page before it is saved, so its row has what the server has
    parcel = { had: one.row[field] };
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

/** What the page itself has to say about a field as it stands now. */
export function judge(state: EditsState, one: RowChanges, field: string): string | undefined {
  const all: Record<string, unknown> = { ...one.row };
  for (const [name, { now }] of one.edits) {
    if (now !== undefined) {
      all[name] = now.value;
    }
  }
  const words = saidBy(() => state.rules.check?.[field]?.(all[field], all));
  return words === undefined && Number.isNaN(all[field])
    ? wordsFor(state, new QuickdrawError("VALIDATION", "Not a number"))
    : words;
}

export function mark(edit: Edit, wrong: string | undefined, isServers: boolean): void {
  edit.wrong = wrong;
  edit.isServers = isServers;
}

/** Nobody knows what the server has of `changes`, until it says yes to a later one. */
export function doubt(one: RowChanges, changes: Changes): void {
  for (const field of changes.keys()) {
    editOf(one, field).isUnsure = true;
  }
}

/** `field` has changed, so what the page has marked is judged anew. A sentence of the server goes with its own field only. */
export function lookAgain(state: EditsState, one: RowChanges, field: string): void {
  one.wrong = undefined;
  for (const [name, edit] of one.edits) {
    if (edit.wrong !== undefined && (edit.isServers !== true || name === field)) {
      mark(edit, judge(state, one, name), false);
    }
  }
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

/** What stands in a field that one types in. */
export function textIn(edit: Edit | undefined, had: unknown, { write }: Format): string {
  if (edit?.now !== undefined) {
    return edit.now.text ?? write(edit.now.value);
  }
  const its = write(had);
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
  const parcel = state.isEach ? one.parcels.get(field) : undefined;
  const had = parcel === undefined ? one.row[field] : parcel.had;
  return sameField(value, had) || (text !== undefined && text === format?.write(had));
}

/** Whether something of a field can be taken back. */
export function canGoBack(state: EditsState, one: RowChanges, field: string): boolean {
  const { now, wrong } = one.edits.get(field) ?? {};
  return (
    wrong !== undefined || (now !== undefined && !isAlike(now, underway(state, one, field).sent))
  );
}

/** Whether there's something to press "Save" for: also what somebody typed on while the older waits. */
export function canSave(state: EditsState, id: string): boolean {
  const one = find(state, id);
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
