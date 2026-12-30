// The rules of `editsOf` (`editsOf.ts`; RFC 0003 section 11.4): what becomes of a change from the first letter until the server
// has it. They know no connection, only a world that sends, and that says whether there's a line and who is here
// (`editsWorld.ts`). What they keep is `editsState.ts`, and what a page gets of it `edits.ts`.
//
// - They hold changes, and no row: a change lives from the first letter until it's saved or taken back. When what is typed is
//   what the server has, there's nothing to save.
// - What somebody is done with is taken down as it stands then, and only that is ever sent: no letter that they typed after it,
//   nothing that `check` has a word against, and nothing that is no number.
// - One call at a time for each field, or for a whole form. What is asked for meanwhile goes after it, as one call.
// - The first change of a field goes at once, and each further one when nothing has happened in that field for a moment: whoever
//   pulls a slider makes two calls. All of them show on the page at once, so its row has what isn't sent yet in it. What the
//   server has is therefore remembered while something of a field waits or is on its way (`Parcel.had`).
// - "There's nothing to save" is the one answer that drops words. So it's only given when it's known: after an answer that got
//   lost, or where ours has hidden what others may have written, whatever somebody is done with goes (`Edit.isUnsure`).
// - An answer ends only the change that it was for. Whoever has typed on keeps their words, and a refusal of the older ones
//   says nothing.
// - What never left waits for the next line, and so does a change whose answer got lost. A new row whose answer got lost
//   doesn't, since the server may have it: whoever sent it decides.
// - A change belongs to whoever made it (`EditsWorld.sign`): nobody else sees it, and it's never sent as somebody else.
// - What the server refuses after the page has gone is there when the page comes back, with the server's words.
// - Everybody who listens hears of it before the input's own function returns. A drawn field shows what its page knows, so a
//   letter that comes a microtask later would be taken away again.
//
// React-free, and TanStack-free.

import type { QuickdrawError } from "../protocol/errors";
import {
  calm,
  canSave,
  doubt,
  editOf,
  find,
  hadIn,
  inputOf,
  isAlike,
  isBusy,
  isNothingNew,
  judge,
  lookAgain,
  mark,
  open,
  parcelOf,
  renew,
  saidBy,
  sentencesFor,
  textIn,
  underway,
  valuesOf,
  wordsFor,
  type Change,
  type Changes,
  type EditedRow,
  type EditsState,
  type Format,
  type Parcel,
  type RowChanges,
} from "./editsState";
import { copyOf } from "./keys";
import { notifyEach } from "./watch";

/** How long somebody pauses in a text of many lines before it's saved. */
const PAUSE_MS = 1000;

/** How long nothing happens in a field before a further change of it goes. */
const QUIET_MS = 300;

/** Something happens in a field: it's quiet a moment from now. Once the page has gone, nothing waits for that. */
function stir(state: EditsState, one: RowChanges, parcel: Parcel): void {
  clearTimeout(parcel.quiet);
  parcel.quiet = state.hasLeft
    ? undefined
    : setTimeout(() => {
        parcel.quiet = undefined;
        parcel.isNoisy = false;
        if (parcel.asked === undefined) {
          tidy(state, one);
        } else {
          settle(state, one);
        }
      }, QUIET_MS);
}

/** The same for a letter, and for what is taken back: they put off what waits, and make nothing wait. */
function stirAgain(state: EditsState, one: RowChanges, field: string): void {
  const parcel = state.isEach ? one.parcels.get(field) : undefined;
  if (parcel?.quiet !== undefined) {
    stir(state, one, parcel);
  }
}

/** Takes down what somebody is done with, and what `check` has held back until now. */
function post(state: EditsState, one: RowChanges): void {
  for (const [field, edit] of one.edits) {
    const { now, wrong, isHeld } = edit;
    if (isHeld === true && now !== undefined && wrong === undefined) {
      edit.isHeld = false;
      const parcel = parcelOf(state, one, field);
      parcel.notOn = undefined;
      if (!isAlike(parcel.asked?.get(field), now)) {
        // The very same may be on its way already
        const isSent = isAlike(parcel.sent?.get(field), now);
        parcel.asked = isSent ? undefined : new Map([[field, now]]);
        parcel.isNoisy = parcel.quiet !== undefined;
        stir(state, one, parcel);
      }
    }
  }
}

/** A field goes back to what is on its way, or to what the server has. */
function takeBack(state: EditsState, one: RowChanges, field: string): void {
  clearTimeout(one.edits.get(field)?.pause);
  const parcel = state.isEach ? one.parcels.get(field) : undefined;
  if (parcel !== undefined) {
    parcel.asked = undefined;
  }
  stirAgain(state, one, field);
  const { asked, sent } = underway(state, one, field);
  one.edits.set(field, { now: asked ?? sent, isUnsure: one.edits.get(field)?.isUnsure });
}

/** Takes back all that isn't on its way yet, of one field or of the whole row. */
export function goBack(state: EditsState, one: RowChanges, field?: string): void {
  const form = state.isEach ? undefined : one.parcels.get("");
  if (form !== undefined) {
    form.asked = undefined;
  }
  for (const name of field === undefined ? [...one.edits.keys()] : [field]) {
    takeBack(state, one, name);
  }
  one.wrong = undefined;
}

/** Somebody is done with a field, for now. False when that changes nothing. */
export function finish(
  state: EditsState,
  one: RowChanges,
  field: string,
  how: "enter" | "leave" | "pause",
): boolean {
  const edit = one.edits.get(field);
  if (edit === undefined) {
    return false;
  }
  clearTimeout(edit.pause);
  edit.pause = undefined;
  const { now, kept } = edit;
  if (how !== "pause") {
    edit.isWriting = false;
    edit.kept = undefined;
  }
  if (now === undefined) {
    return kept !== edit.kept;
  }
  if (isNothingNew(state, one, field, now)) {
    takeBack(state, one, field);
    return true;
  }
  const { asked, sent } = underway(state, one, field);
  // Who only leaves sends nothing that is wrong and hasn't changed since. What waits for another line, an Enter tries again
  if (
    (how !== "enter" && edit.wrong !== undefined) ||
    (isAlike(asked ?? sent, now) && (how !== "enter" || asked === undefined))
  ) {
    return false;
  }
  mark(edit, judge(state, one, field), false);
  if (state.isEach) {
    edit.isHeld = true;
    post(state, one);
  }
  return true;
}

/** "Save" of a form: all that is changed goes as one call, unless something is wrong. */
function press(state: EditsState, one: RowChanges): void {
  const { saves, check = {} } = state.rules;
  const isNew = saves === "new";
  let isRight = true;
  let general: string | undefined;
  // Whoever presses Enter hasn't left the field, which may be back at what the server has
  for (const [field, { now }] of [...one.edits]) {
    if (now !== undefined && isNothingNew(state, one, field, now)) {
      takeBack(state, one, field);
    }
  }
  for (const field of new Set([...(isNew ? Object.keys(check) : []), ...one.edits.keys()])) {
    const edit = editOf(one, field);
    const isMeant = isNew || edit.now !== undefined;
    mark(edit, isMeant ? judge(state, one, field) : undefined, false);
    if (edit.wrong !== undefined) {
      isRight = false;
      // Said by the form when the page has no input for it
      general ??= state.inputs.has(field) ? undefined : edit.wrong;
    }
  }
  one.wrong = isRight ? undefined : (general ?? one.wrong);
  if (isRight) {
    const changes = [...one.edits].flatMap(([field, { now }]) =>
      now === undefined ? [] : [[field, now] as const],
    );
    const parcel = parcelOf(state, one);
    parcel.asked = new Map(changes);
    parcel.notOn = undefined;
  }
}

export function save(state: EditsState, row: EditedRow): void {
  if (canSave(state, row.id)) {
    const one = open(state, row);
    if (state.isEach) {
      for (const field of [...one.edits.keys()]) {
        finish(state, one, field, "enter");
      }
    } else {
      press(state, one);
    }
    settle(state, one);
  }
}

/** Sends what is asked for and isn't on its way, as soon as there's a line. */
function pump(state: EditsState): void {
  const line = state.world.line();
  if (line === undefined) {
    return;
  }
  for (const id of [...state.rows.keys()]) {
    const one = find(state, id);
    for (const parcel of one?.parcels.values() ?? []) {
      const { asked, sent, notOn, isNoisy } = parcel;
      if (one !== undefined && asked !== undefined && sent === undefined) {
        if (state.world.isResting()) {
          // It lies over the page's row for as long as the break takes, and hides what others write there
          doubt(one, asked);
        } else if (notOn !== line && isNoisy !== true) {
          go(state, one, parcel, asked, line);
        }
      }
    }
  }
}

function go(
  state: EditsState,
  one: RowChanges,
  parcel: Parcel,
  asked: Changes,
  line: object,
): void {
  parcel.sent = asked;
  parcel.asked = undefined;
  /** Ends the call, unless somebody else is here by now, or nobody: then nobody hears of it. */
  const ends = (end: () => void): void => {
    if (find(state, one.id) === one) {
      parcel.sent = undefined;
      end();
    }
  };
  state.world.send(inputOf(state, one, asked)).then(
    (answer: unknown) => {
      ends(() => {
        answered(state, one, parcel, asked, answer);
      });
    },
    (error: QuickdrawError) => {
      ends(() => {
        failed(state, one, parcel, asked, line, error);
      });
    },
  );
}

/** Shows what is asked for all over the page until its call does. Without a line the page has the old one, until it goes. */
function reflect(state: EditsState): void {
  const line = state.world.line();
  for (const one of state.rows.values()) {
    for (const parcel of one.parcels.values()) {
      const { asked, notOn, shown } = parcel;
      const coming = line === undefined || line === notOn ? undefined : asked;
      if (coming !== shown?.asked) {
        // The new one first, so nobody sees an older one between the two
        parcel.shown = coming && {
          asked: coming,
          hide: state.world.show(one.id, valuesOf(coming)),
        };
        if (shown !== undefined) {
          parcel.over = shown.asked;
          // Just before the page hears of it
          queueMicrotask(() => {
            parcel.over = undefined;
            tidy(state, one);
          });
          shown.hide();
        }
      }
    }
  }
}

function answered(
  state: EditsState,
  one: RowChanges,
  parcel: Parcel,
  sent: Changes,
  answer: unknown,
): void {
  const { saves, refused, onSaved } = state.rules;
  const no = saidBy(() => refused?.(answer));
  if (no !== undefined) {
    refuse(state, one, sent, no);
    settle(state, one);
    return;
  }
  // The page may not be drawn again, as in a tab that nobody looks at, and the rows that it has know nothing of this
  one.row = { ...one.row, ...valuesOf(sent) };
  one.yeses += 1;
  for (const [field, change] of sent) {
    parcel.had = change.value;
    const edit = editOf(one, field);
    edit.isUnsure = false;
    // Whoever typed the same once more, after something else that still waits, isn't done with it
    if (isAlike(edit.now, change) && parcel.asked?.has(field) !== true) {
      edit.kept = edit.isWriting === true ? edit.now?.text : undefined;
      edit.now = undefined;
      edit.wrong = undefined;
    }
  }
  state.saved.set(one.id, one.by);
  // Whoever has typed on isn't done. But a new row is there now, whatever stands in the form
  const isLeft = saves !== "new" && [...one.edits.values()].some(({ now }) => now !== undefined);
  const isHeard = !isLeft && !state.hasLeft;
  settle(state, one);
  if (isHeard) {
    notifyEach([onSaved], (hear) => hear?.(answer));
  }
}

function failed(
  state: EditsState,
  one: RowChanges,
  parcel: Parcel,
  sent: Changes,
  line: object,
  error: QuickdrawError,
): void {
  const fate = error.code === "CANCELLED" ? "unsent" : state.world.fateOf(error);
  const isResting = error.code === "RATE_LIMITED";
  if (fate === "unknown") {
    doubt(one, sent);
  }
  // The same value twice does no harm, and the same new row twice might
  const isLost = fate === "unknown" && error.code !== "TIMEOUT" && state.rules.saves !== "new";
  if (isResting || isLost || fate === "unsent") {
    parcel.asked ??= sent;
    parcel.notOn = isResting ? undefined : line;
  } else {
    refuse(state, one, sent, error);
  }
  settle(state, one);
}

/** The server said no to `sent`: `no` is its error, or the app's words for an answer. */
function refuse(
  state: EditsState,
  one: RowChanges,
  sent: Changes,
  no: QuickdrawError | string,
): void {
  const { isEach, rules, inputs } = state;
  const fields = new Set([...sent.keys(), ...(isEach ? [] : inputs)]);
  const said = typeof no === "string" ? new Map() : sentencesFor(no, rules.key, fields);
  const words = typeof no === "string" ? no : wordsFor(state, no);
  if (isEach) {
    for (const [field, change] of sent) {
      refuseField(state, one, field, change, said.get(field) ?? words);
    }
    return;
  }
  for (const [field, sentence] of said) {
    const { now } = one.edits.get(field) ?? {};
    // Whoever has typed on there, or taken it back, hears nothing of the older one
    if (sent.has(field) ? isAlike(now, sent.get(field)) : now === undefined) {
      mark(editOf(one, field), sentence, true);
    }
  }
  if (
    sent.size === 0 ||
    [...sent].some(([field, was]) => isAlike(one.edits.get(field)?.now, was))
  ) {
    one.wrong = said.size > 0 ? undefined : words;
  }
}

function refuseField(
  state: EditsState,
  one: RowChanges,
  field: string,
  sent: Change,
  words: string,
): void {
  const edit = editOf(one, field);
  const { now } = edit;
  if (isAlike(now, sent)) {
    mark(edit, words, true);
    // A switch and a choice go back, and a text stays as it was typed
    edit.now = now?.text === undefined ? undefined : now;
  } else if (
    now !== undefined &&
    isAlike(now, underway(state, one, field).asked) &&
    isNothingNew(state, one, field, now)
  ) {
    // Whoever has gone back meanwhile to what the server has is there already
    takeBack(state, one, field);
  }
}

/** Nothing is kept for what nobody has touched, or what is done. */
function tidy(state: EditsState, one: RowChanges): void {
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

/** Listens to the world while somebody listens to the changes, or one of them waits or is on its way, and no longer. */
export function keepUp(state: EditsState): void {
  if (state.listeners.size > 0 || [...state.rows.values()].some(isBusy)) {
    state.stopListening ??= state.world.listen(() => {
      moved(state);
    });
  } else {
    state.stopListening?.();
    state.stopListening = undefined;
  }
}

function tell(state: EditsState): void {
  state.snapshot = undefined;
  keepUp(state);
  notifyEach(state.listeners, (hear) => {
    if (state.listeners.has(hear)) {
      hear();
    }
  });
}

/** What can go goes, what waits shows, and what is done is forgotten. */
function advance(state: EditsState): void {
  pump(state);
  reflect(state);
  for (const one of [...state.rows.values()]) {
    tidy(state, one);
  }
}

/** After each change of a row. */
export function settle(state: EditsState, one: RowChanges): void {
  advance(state);
  renew(state, one.id);
  tell(state);
}

/** The line has come or gone, a break is over, or somebody else is here. */
function moved(state: EditsState): void {
  const { rows, saved, world } = state;
  let isNews = false;
  for (const [id, by] of [...saved]) {
    if (!world.isTheirs(by)) {
      saved.delete(id);
      renew(state, id);
      isNews = true;
    }
  }
  const line = world.line();
  for (const id of [...rows.keys()]) {
    const one = find(state, id);
    // Rows come anew with a new line, and what has waited for it lies over them from now on
    for (const { asked, shown, notOn } of line === undefined ? [] : (one?.parcels.values() ?? [])) {
      if (one !== undefined && asked !== undefined && shown === undefined && notOn !== line) {
        doubt(one, asked);
      }
    }
    if (one !== undefined && line === undefined) {
      // Without a line nothing waits for a pause or a quiet moment, and a closed connection leaves no timer
      for (const [field, { pause }] of [...one.edits]) {
        isNews = (pause !== undefined && finish(state, one, field, "pause")) || isNews;
      }
      calm(one);
    }
    // What is asked for goes now, or waits now
    if (one === undefined || isBusy(one)) {
      renew(state, id);
      isNews = true;
    }
  }
  advance(state);
  if (isNews) {
    tell(state);
  }
}

/** The page has gone. What is typed and right is asked for, a form keeps what "Save" was pressed for, and the rest goes. */
export function leaveAll(state: EditsState): void {
  const { rows, saved, inputs, stamps } = state;
  state.hasLeft = true;
  saved.clear();
  inputs.clear();
  for (const one of [...rows.values()].filter(({ isShown }) => isShown)) {
    one.isShown = false;
    one.wrong = undefined;
    calm(one);
    for (const field of [...one.edits.keys()]) {
      if (state.isEach) {
        finish(state, one, field, "leave");
      }
      const { pause, isUnsure } = one.edits.get(field) ?? {};
      clearTimeout(pause);
      const { asked, sent } = underway(state, one, field);
      one.edits.set(field, { now: asked ?? sent, isUnsure });
    }
  }
  advance(state);
  stamps.clear();
  for (const id of rows.keys()) {
    renew(state, id);
  }
  tell(state);
}

export function type(
  state: EditsState,
  row: EditedRow,
  field: string,
  text: string,
  format: Format,
): void {
  if (text === textIn(find(state, row.id)?.edits.get(field), hadIn(state, row, field), format)) {
    return;
  }
  const one = open(state, row);
  const edit = editOf(one, field);
  edit.now = { value: format.read(text), text, format };
  edit.isHeld = false;
  stirAgain(state, one, field);
  lookAgain(state, one, field);
  clearTimeout(edit.pause);
  if (format.isLong && state.isEach) {
    edit.isWriting = true;
    edit.pause = setTimeout(() => {
      if (finish(state, one, field, "pause")) {
        settle(state, one);
      }
    }, PAUSE_MS);
  }
  settle(state, one);
}

export function choose(state: EditsState, row: EditedRow, field: string, value: unknown): void {
  const one = open(state, row);
  const edit = editOf(one, field);
  // An app may go on changing the list that it hands over
  edit.now = { value: copyOf(value) };
  lookAgain(state, one, field);
  mark(edit, judge(state, one, field), false);
  if (edit.wrong === undefined && isNothingNew(state, one, field, edit.now)) {
    takeBack(state, one, field);
  } else if (state.isEach) {
    edit.isHeld = true;
    post(state, one);
  }
  settle(state, one);
}
