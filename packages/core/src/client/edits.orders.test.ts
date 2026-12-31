// Random orders of all that can happen to an input, against what somebody did (`editsRules.ts`; RFC 0003 section 11.4). The cases
// in `edits.test.ts` are the orders that one can think of, and those that these stories have found.
//
// Each seed is a story: somebody types, presses, leaves and comes back, the server answers late or not at all, the line breaks,
// somebody else writes the same field or signs in. The server ends their session, and they go on typing. New credentials come, and nobody knows for a while whose they are. At times
// the page isn't drawn again for a few steps, and an app acts with the inputs of an older drawing. After each step the page has
// to show what they typed or pressed last, and before a hello nothing of what was typed under other credentials. Once all goes
// well again, the server has to have whatever they were done with last, unless it has said no to that. And nothing may go that
// nobody was done with, twice at a time, without a line, or as somebody else.
//
// The shortest story that ends badly is printed. `QD_EDITS_SEEDS=1-5000` tells more of them, and `QD_EDITS_SEEDS=369-369` one.

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pass, pretend, type Call } from "./__tests__/pretendedServer";

const [FIRST = 1, LAST = 1] = (process.env.QD_EDITS_SEEDS ?? "1-400").split("-").map(Number);

const TYPED = ["name", "note", "seats"] as const;
type Typed = (typeof TYPED)[number];
type Field = Typed | "isPacked";

/** What somebody wants a field to be, as they typed or pressed it last. */
interface Want {
  readonly value: unknown;
  /** What they see there. */
  readonly shown: unknown;
  /** They are done with it. */
  isDone: boolean;
  /** The server has said no to it. */
  isRefused: boolean;
  /** The server has said yes to it, though they had typed it once more since. */
  isSaved?: boolean;
}

/** Whoever is at the page, as far as the story knows them. */
interface Person {
  readonly wants: Map<Field, Want>;
  /** All that they were done with, by field: nothing else may ever go. */
  readonly meant: Map<string, unknown[]>;
  /** The fields of which nobody knows what the server has, since an answer got lost or a break came. */
  readonly inDoubt: Set<string>;
  /** The fields of a form that "Save" was pressed for, until the answer. */
  readonly pressed: Set<string>;
  /** The fields in which they were done with something, and haven't taken that back. */
  readonly done: Set<Field>;
}
const somebody = (): Person => ({
  wants: new Map(),
  meant: new Map(),
  inDoubt: new Set(),
  pressed: new Set(),
  done: new Set(),
});

/** The one who had typed before new credentials came, and it's still them: what they typed last stands in a field. */
const both = (one: Person, since: Person): Person => ({
  wants: new Map([...one.wants, ...since.wants]),
  meant: new Map(
    [...new Set([...one.meant.keys(), ...since.meant.keys()])].map((field) => [
      field,
      [...(one.meant.get(field) ?? []), ...(since.meant.get(field) ?? [])],
    ]),
  ),
  inDoubt: new Set([...one.inDoubt, ...since.inDoubt]),
  pressed: new Set([...one.pressed, ...since.pressed]),
  done: new Set([...one.done, ...since.done]),
});

/** How a call ends: well in the end, or also with a no. */
const KIND = ["ok", "ok", "ok", "lost", "lost, written", "break", "unsent"] as const;
const UNKIND = [...KIND, "no", "time-out", "time-out, written"] as const;
type Ending = (typeof UNKIND)[number];

/** Numbers from 0 to 1, the same ones for each seed. */
function numbersOf(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) % 2 ** 32;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

const isRight = (field: Field, value: unknown): boolean =>
  field !== "seats" || (Number(value) <= 9 && !Number.isNaN(value));

/** Tells story `seed`, and gives back all of it if it ends badly. */
async function tell(seed: number, saves: "each" | "together", isKind: boolean): Promise<string[]> {
  const next = numbersOf(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;
  // Most of a story is about one field, so that a lot happens to the same one
  const favourite = pick(TYPED);
  const anyField = (): Typed => (next() < 0.7 ? favourite : pick(TYPED));
  const isEach = saves === "each";
  const check = { seats: (n: unknown) => (Number(n) > 9 ? "Nine at most" : undefined) };
  const w = pretend({ saves, check });
  const told = [`story ${seed}`];
  let isBad = false;
  const wrong = (what: string): void => {
    isBad = true;
    told.push(`!! ${what}`);
  };

  let { wants, meant, inDoubt, pressed, done } = somebody();
  const whoIsHere = (one: Person): void => {
    ({ wants, meant, inDoubt, pressed, done } = one);
  };
  const they = (): Person => ({ wants, meant, inDoubt, pressed, done });
  /** Whoever was here when the credentials changed, until a hello says who is here now. */
  let before: Person | undefined;
  /** The server has ended their session. */
  let isOut = false;
  /** When they did something in a field last. */
  const stirred = new Map<Field, number>();
  let leave: (() => void) | undefined = w.leave;
  // A page hears of its row a moment after it's another one, so in the same turn it has the old one
  let drawn = w.row();
  const its = () => w.its(drawn);
  /** The inputs as they were drawn last. */
  let page = its();
  /** All drawings since the page came: an app may still have the inputs of an older one, or the row. */
  let former = [{ row: drawn, inputs: page }];
  /** How many of those somebody else has seen, who was here before. */
  let theirs = 0;
  /**
   * Either the page has a list, too, that was loaded once and copies its rows with each drawing, or the app acts with older
   * inputs at times. Nobody can tell such a copy from somebody else's change, and an older input may agree with it.
   */
  const hasList = next() < 0.5;
  /** The row as the page heard it at some time. */
  const loaded = [w.row()];
  /** For how many steps it isn't drawn again, however much happens. */
  let isLate = 0;
  /** It's drawn after this step: somebody has typed through an older input, and only a drawing tells the rules of newer rows. */
  let isDue = false;
  /** What the server has, as far as the page can know: the row that it was drawn with last, and each yes since. */
  let known: Readonly<Record<string, unknown>> = drawn;
  /** What the page was told that somebody else has written, while nothing of theirs lay over it, and wasn't drawn with since. */
  const unseen = new Set<string>();
  /** What stands in each field on the screen: as it was drawn last, or as they typed it since. */
  const screen = new Map<Typed, string>();
  const draw = (): void => {
    drawn = w.row();
    page = its();
    former.push({ row: drawn, inputs: page });
    const heard: Record<string, unknown> = { ...w.heardOf.get("1") };
    for (const field of unseen) {
      if (w.layers(field) > 0) {
        // Too late: theirs lies over it by now, and nobody has told the page
        heard[field] = known[field];
      } else {
        unseen.delete(field);
      }
    }
    known = heard;
    for (const field of TYPED) {
      screen.set(field, input(field, page).value);
    }
    loaded.push(w.heardOf.get("1") ?? drawn);
    if (hasList && next() < 0.3) {
      w.its({ ...pick(loaded) });
    }
  };
  /** What an app has in its hands for whatever isn't typing: mostly what was drawn last. */
  const held = () => {
    const { row, inputs } = pick(former);
    const now = [() => page, its];
    return pick(hasList ? now : [...now, ...now, () => inputs, () => w.its(row)])();
  };
  const input = (field: Typed, on = its()) => {
    if (field === "seats") {
      return on.number(field);
    }
    return field === "note" ? on.long(field) : on.text(field);
  };
  const open = (): Call[] => w.calls.filter((call) => !call.isAnswered());
  const isUnderway = (field: Field): boolean => open().some((call) => field in call.input);
  /** They are done with what stands in a field. */
  const mean = (field: Field): void => {
    const shown = field === "isPacked" ? its().toggle(field).on : input(field).value;
    const value = field === "seats" ? Number(shown) : shown;
    meant.set(field, [...(meant.get(field) ?? []), ...(isRight(field, value) ? [value] : [])]);
  };
  /**
   * Whoever is done with a field that is back where they saw it has changed nothing, unless something still goes, or nobody can
   * tell what somebody may have done there before.
   */
  const forget = (field: Field, value: unknown, their = they()): boolean => {
    const isBack = known[field] === value && !isUnderway(field);
    const isSure = their.wants !== wants || before === undefined || before.wants.size === 0;
    const isOpen = their.inDoubt.has(field) || their.pressed.has(field);
    return isBack && isSure && !isOpen && their.wants.delete(field);
  };
  /** They are done with a field, as far as it's right. */
  const finish = (field: Field, isLeft = false): void => {
    const want = wants.get(field);
    mean(field);
    if (want === undefined || forget(field, want.value)) {
      return;
    }
    // Whoever only leaves doesn't ask for the very same again
    if (isRight(field, want.value) && !(isLeft && want.isRefused)) {
      want.isDone = true;
      want.isRefused = false;
      done.add(field);
    }
  };

  const type = (): void => {
    const field = anyField();
    const text = pick(
      field === "seats" ? ["", "3", "4", "12", "x"] : ["Ada", "Be", "Ada", "B", ""],
    );
    told.push(`types "${text}" in ${field}`);
    const value = field === "seats" ? Number(text === "" ? "x" : text) : text;
    if (screen.get(field) === text) {
      // That stands there already
      return;
    }
    // The server may have refused the very same a moment ago, and the page isn't drawn with its sentence yet
    const { value: stands, wrong: sentence } = input(field);
    const isRefused = stands === text && sentence !== undefined;
    wants.set(field, { value, shown: text, isDone: false, isRefused });
    screen.set(field, text);
    isDue = !hasList && next() < 0.1;
    input(field, isDue ? pick(former).inputs : page).onType?.(text);
    if (field === "note") {
      // A pause may save it at any moment
      mean(field);
    }
    stirred.set(field, Date.now());
  };
  const enter = (): void => {
    const field = anyField();
    if (field === "note") {
      // A new line there
      return;
    }
    told.push(`presses Enter in ${field}`);
    const on = held();
    if (isEach) {
      finish(field);
      stirred.set(field, Date.now());
    } else {
      finishForm(on);
    }
    input(field, on).onEnter?.();
  };
  const leaveField = (): void => {
    const field = anyField();
    told.push(`leaves ${field}`);
    if (isEach) {
      finish(field, true);
      stirred.set(field, Date.now());
    } else {
      forget(field, wants.get(field)?.value);
    }
    input(field, held()).onLeave?.();
  };
  /** One mistake keeps a whole form back, and nobody presses twice while it's on its way. */
  function finishForm(on: ReturnType<typeof its>): void {
    if (on.save === null) {
      return;
    }
    for (const field of ["name", "note", "seats", "isPacked"] as const) {
      mean(field);
    }
    const all = [...wants].filter(([field, { value }]) => !forget(field, value));
    if (all.every(([field, { value }]) => isRight(field, value))) {
      for (const [field] of all) {
        finish(field);
        pressed.add(field);
      }
    }
  }
  const save = (): void => {
    const on = held();
    const { save: press } = on;
    told.push("presses Save");
    for (const [field, { value, isDone }] of wants) {
      // "Save" may be off while something waits or is on its way, as that may be the very same
      if (press === null && on.is === null && !isDone && value !== known[field]) {
        wrong(`${field} = ${String(value)} isn't saved, and there's no "Save"`);
      }
    }
    if (isEach && press !== null) {
      for (const field of wants.keys()) {
        finish(field);
        stirred.set(field, Date.now());
      }
    } else {
      finishForm(on);
    }
    press?.();
  };
  const press = (): void => {
    const on = !its().toggle("isPacked").on;
    told.push(`presses ${on ? "on" : "off"}`);
    wants.set("isPacked", { value: on, shown: on, isDone: isEach, isRefused: false });
    forget("isPacked", on);
    const isOld = !hasList && next() < 0.2;
    const inputs = isOld ? pick(former.slice(theirs)).inputs : its();
    inputs.toggle("isPacked").onToggle?.(on);
    if (isEach) {
      mean("isPacked");
      done.add("isPacked");
    }
    stirred.set("isPacked", Date.now());
  };
  const takeBack = (): void => {
    const field = anyField();
    const { onEscape } = input(field);
    const { back } = its();
    told.push(`takes back ${isEach ? field : "all"}`);
    if (isEach && onEscape !== undefined) {
      wants.delete(field);
      done.delete(field);
      onEscape();
      stirred.set(field, Date.now());
    } else if (!isEach && back !== null) {
      wants.clear();
      pressed.clear();
      done.clear();
      back();
    }
  };

  /** A pause in a long text is over: by itself, or because the line breaks. */
  const endPause = (): void => {
    if (isEach && wants.get("note")?.isRefused === false) {
      finish("note");
    }
  };
  const drop = (): void => {
    endPause();
    w.drop();
  };
  /** The server says no to what somebody was done with: a text stays, and so does all of a form. */
  const refuse = (field: Field, value: unknown): void => {
    const want = wants.get(field);
    if (want !== undefined && Object.is(want.value, value)) {
      want.isDone = false;
      want.isRefused = true;
      if (isEach && field === "isPacked") {
        wants.delete(field);
      }
    } else if (want?.isDone === true && want.value === known[field] && !inDoubt.has(field)) {
      // They have gone back to where the page saw it, so nothing is left to save
      wants.delete(field);
    }
  };
  const answer = async (call: Call, how: Ending): Promise<void> => {
    const { id: _id, ...fields } = call.input;
    told.push(`  ${how}: ${Object.keys(fields).join(", ")}`);
    if (how.endsWith("written")) {
      call.write();
    }
    for (const field of Object.keys(fields)) {
      if (how === "ok") {
        inDoubt.delete(field);
        const want = wants.get(field as Field);
        if (want !== undefined && want.value === fields[field]) {
          want.isSaved = true;
        }
      } else if (how !== "no" && how !== "unsent" && (how !== "break" || w.hasLine())) {
        // Without a line nothing of theirs lies over the page's rows, so a break hides nothing
        inDoubt.add(field);
      }
      if (how === "ok" || how === "no" || how.startsWith("time-out")) {
        pressed.delete(field);
      }
    }
    if (how === "ok" || how === "unsent") {
      known = how === "ok" ? { ...known, ...fields } : known;
      await call[how]();
    } else if (how.startsWith("lost")) {
      drop();
      await call.lost();
    } else if (how === "break") {
      w.rest(true);
      await call.no("RATE_LIMITED", { retryAfterMs: 5000 });
    } else {
      for (const [field, value] of Object.entries(fields)) {
        refuse(field as Field, value);
      }
      await call.no(how === "no" ? "CONFLICT" : "TIMEOUT");
    }
  };
  const answerOne = async (): Promise<void> => {
    if (open().length > 0) {
      await answer(pick(open()), pick(isKind ? KIND : UNKIND));
    }
  };
  const breakLine = async (): Promise<void> => {
    told.push("the line breaks");
    drop();
    for (const call of open()) {
      await answer(call, pick(["lost", "lost, written"]));
    }
  };
  const bringLineBack = (): void => {
    w.rest(false);
    // A line that breaks ends its calls first
    if (open().length === 0) {
      told.push("the line is back, and no break");
      drop();
      if (before !== undefined) {
        told.push("  and it's still the same one");
        whoIsHere(both(before, they()));
        before = undefined;
      }
      w.connect();
      isOut = false;
    }
  };
  /** Nobody knows whose they are before the next hello, and the line of the last ones ends its calls. */
  const newCredentials = async (): Promise<void> => {
    told.push("new credentials");
    endPause();
    const ends = open().map((call) => [call, pick(["lost", "lost, written", "unsent"])] as const);
    for (const [call, how] of ends) {
      const { id: _id, ...fields } = call.input;
      told.push(`  ${how}: ${Object.keys(fields).join(", ")}`);
      for (const field of how === "unsent" ? [] : Object.keys(fields)) {
        inDoubt.add(field);
      }
      if (how === "lost, written") {
        call.write();
      }
    }
    // What was typed since the last ones, and before any hello, is nobody's
    before ??= they();
    whoIsHere(somebody());
    w.setAuth();
    isOut = false;
    for (const [call, how] of ends) {
      await (how === "unsent" ? call.unsent() : call.lost());
    }
  };
  /** They see all of it as before, also what they type from now on, and nothing goes before they are back. */
  const endSession = async (): Promise<void> => {
    if (before !== undefined) {
      return;
    }
    told.push("the session ends");
    endPause();
    w.signOut();
    isOut = true;
    for (const call of open()) {
      await answer(call, pick(["lost", "lost, written"]));
    }
  };
  const wait = async (): Promise<void> => {
    const ms = pick([50, 200, 300, 1000]);
    told.push(`${ms} ms later`);
    if (ms === 1000) {
      endPause();
    }
    await pass(ms);
  };
  const writeElsewhere = (): void => {
    const field = anyField();
    const row = w.row();
    const server = w.stored.get("1") ?? row;
    // While ours lies over the row in a burst or on its way, no page can know of it
    if (isUnderway(field) || Date.now() - (stirred.get(field) ?? -Infinity) < 300) {
      return;
    }
    const value = field === "seats" ? 7 : pick(["Ada", "Be"]);
    told.push(`somebody else writes ${field} = ${value}`);
    // Theirs is the last one, unless something of ours still goes. A long text that is back where it was is nobody's
    for (const all of [wants, before?.wants]) {
      const { value: was, isDone, isSaved } = all?.get(field) ?? {};
      const isOver = isDone === true || isSaved === true || (isEach && field === "note");
      if (isOver && was === server[field]) {
        all?.delete(field);
        // An older one from before new credentials is no more their last word than this one
        before?.wants.delete(field);
      }
    }
    if (w.hasLine() && w.layers(field) === 0) {
      unseen.add(field);
    }
    w.put({ ...server, [field]: value });
  };
  const goOrCome = (): void => {
    told.push(leave === undefined ? "comes back" : "leaves the page");
    if (leave === undefined) {
      leave = w.comeBack();
      former = [];
      theirs = 0;
      isLate = 0;
      draw();
      return;
    }
    for (const [field, want] of [...wants]) {
      if (isEach) {
        finish(field, true);
      }
      // An app takes its page away to have them sign in
      if (!want.isDone && !isOut) {
        wants.delete(field);
        // What they were done with there since they have new credentials is their last word then, and not an older one
        if (done.has(field)) {
          before?.wants.delete(field);
        }
      }
    }
    // Of whoever was here before nothing is dropped: the app may have taken its page away because nobody knows who is here
    for (const [field, want] of isEach ? [...(before?.wants ?? [])] : []) {
      const { value, isRefused } = want;
      if (isRight(field, value) && !isRefused) {
        before?.meant.set(field, [...(before.meant.get(field) ?? []), value]);
        want.isDone = !forget(field, value, before);
      }
    }
    leave();
    leave = undefined;
  };
  const signIn = async (): Promise<void> => {
    if (next() < 0.8) {
      return;
    }
    told.push("somebody else signs in");
    const late = open().map((call) => [call, next() < 0.5] as const);
    for (const [call, isWritten] of late) {
      if (isWritten) {
        call.write();
      }
    }
    if (before === undefined) {
      whoIsHere(somebody());
    } else {
      told.push("  and they have typed already");
    }
    before = undefined;
    w.signIn(`user ${told.length}`);
    isOut = false;
    // All rows of the page come anew for them. An app may still have the inputs from before
    isLate = 0;
    theirs = former.length;
    draw();
    // Nobody hears of these any more
    for (const [call] of late) {
      await call.lost();
    }
  };

  const here = (act: () => void) => (): void => {
    if (leave !== undefined) {
      act();
    }
  };
  const byHand = [type, type, type, type, enter, leaveField, save, takeBack, press, press].map(
    here,
  );
  const byItself = [answerOne, answerOne, answerOne, breakLine, bringLineBack, bringLineBack, wait];
  const all = [
    ...byHand,
    ...byItself,
    wait,
    wait,
    goOrCome,
    writeElsewhere,
    writeElsewhere,
    signIn,
    () => (next() < 0.3 ? newCredentials() : undefined),
    () => (next() < 0.3 ? endSession() : undefined),
  ];

  let looked = 0;
  /** What went since the last look, and what one sees. */
  const look = (): void => {
    for (const { input: sent, isInTime } of w.calls.slice(looked)) {
      const { id: _id, ...fields } = sent;
      told.push(`  > ${JSON.stringify(fields)}`);
      for (const [field, value] of Object.entries(fields)) {
        if (meant.get(field)?.includes(value) !== true) {
          wrong(`${field} = ${String(value)} goes, and nobody was done with it`);
        }
        if (open().filter((call) => field in call.input).length > 1) {
          wrong(`two calls at a time for ${field}`);
        }
      }
      if (!isInTime) {
        wrong("it goes without a line, or in a break");
      }
    }
    looked = w.calls.length;
    for (const [field, { shown }] of leave === undefined || isLate > 0 ? [] : wants) {
      const seen = field === "isPacked" ? its().toggle(field).on : input(field).value;
      if (seen !== shown) {
        wrong(`${field} was ${String(shown)}, and one sees ${String(seen)}`);
      }
    }
    // The row of a page that isn't drawn again may still have something of theirs in it
    for (const field of leave === undefined ? [] : (before?.wants.keys() ?? [])) {
      const seen = field === "isPacked" ? its().toggle(field).on : input(field).value;
      if (String(seen) !== String(drawn[field]) && !wants.has(field) && !done.has(field)) {
        wrong(`one sees something in ${field}, and nobody knows who is here`);
      }
    }
  };
  draw();
  const steps = 10 + Math.floor(next() * 50);
  for (let step = 0; step < steps; step += 1) {
    const acting = pick(all)();
    look();
    await acting;
    await pass();
    isLate = isLate > 0 ? isLate - 1 : pick([0, 0, 0, 0, 0, 0, 0, 1, 2, 4]);
    isLate = isDue ? 0 : isLate;
    isDue = false;
    if (isLate === 0) {
      draw();
    } else {
      told.push("  isn't drawn again");
    }
    look();
  }

  told.push("all goes well from here on");
  isLate = 0;
  for (let round = 0; round < 12; round += 1) {
    for (const call of open()) {
      await answer(call, "ok");
    }
    bringLineBack();
    await pass(1100);
    draw();
    look();
  }
  for (const [field, { value, isDone }] of wants) {
    if (isDone && w.stored.get("1")?.[field] !== value) {
      wrong(`${field} = ${String(value)} was meant, and the server has another one`);
    }
  }
  if (leave === undefined && told.some((what) => /session|credentials/u.test(what))) {
    // What their page has left for them waits, and somebody listens for whoever comes, until they have seen it again
    leave = w.comeBack();
    draw();
  }
  leave?.();
  for (const call of open()) {
    await call.ok();
  }
  // Only what nobody knows for sure is remembered
  const isKnown = isKind && !told.some((what) => /lost|break|credentials|session/u.test(what));
  const kept = isKnown ? w.edits.size() : 0;
  const left = [w.layers(), w.showing(), w.listens(), vi.getTimerCount(), kept];
  if (left.some((count) => count > 0)) {
    wrong(`something is left: ${left.join(", ")}`);
  }
  return isBad ? told : [];
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it.each([
  ["each", true],
  ["each", false],
  ["together", true],
  ["together", false],
] as const)(
  "loses no word in any order (%s, kind: %s)",
  async (saves, isKind) => {
    const bad: string[][] = [];
    for (let seed = FIRST; seed <= LAST; seed += 1) {
      const story = await tell(seed, saves, isKind);
      if (story.length > 0) {
        bad.push(story);
      }
    }
    const [shortest = []] = bad.sort((one, other) => one.length - other.length);
    expect(shortest.join("\n"), `${bad.length} of ${LAST - FIRST + 1} end badly`).toBe("");
  },
  120_000,
);
