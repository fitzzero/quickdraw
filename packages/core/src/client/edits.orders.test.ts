// Random orders of all that can happen to an input, against what somebody did (`editsRules.ts`; RFC 0003 section 11.4). The cases
// in `edits.test.ts` are the orders that one can think of, and those that these stories have found.
//
// Each seed is a story: somebody types, presses, leaves and comes back, the server answers late or not at all, the line breaks,
// somebody else writes the same field or signs in. After each step the page has to show what they typed or pressed last. Once
// all goes well again, the server has to have whatever they were done with last, unless it has said no to that. And nothing
// may go that nobody was done with, twice at a time, without a line, or as somebody else.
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

  const wants = new Map<Field, Want>();
  /** All that they were done with, by field: nothing else may ever go. */
  const meant = new Map<string, unknown[]>();
  /** The fields of which nobody knows what the server has, since an answer got lost or a break came. */
  const inDoubt = new Set<string>();
  /** The fields of a form that "Save" was pressed for, until the answer. */
  const pressed = new Set<string>();
  /** When they did something in a field last. */
  const stirred = new Map<Field, number>();
  let leave: (() => void) | undefined = w.leave;
  // A page hears of its row a moment after it's another one, so in the same turn it has the old one
  let drawn = w.row();
  const its = () => w.its(drawn);
  const input = (field: Typed) => {
    if (field === "seats") {
      return its().number(field);
    }
    return field === "note" ? its().long(field) : its().text(field);
  };
  const open = (): Call[] => w.calls.filter((call) => !call.isAnswered());
  const isUnderway = (field: Field): boolean => open().some((call) => field in call.input);
  /** They are done with what stands in a field. */
  const mean = (field: Field): void => {
    const shown = field === "isPacked" ? its().toggle(field).on : input(field).value;
    const value = field === "seats" ? Number(shown) : shown;
    meant.set(field, [...(meant.get(field) ?? []), ...(isRight(field, value) ? [value] : [])]);
  };
  /** Whoever is done with a field that is back where the page heard it to be has changed nothing, unless something still goes. */
  const forget = (field: Field, value: unknown): boolean => {
    const isBack = w.heardOf.get("1")?.[field] === value && !isUnderway(field);
    return isBack && !inDoubt.has(field) && !pressed.has(field) && wants.delete(field);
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
    }
  };

  const type = (): void => {
    const field = anyField();
    const text = pick(
      field === "seats" ? ["", "3", "4", "12", "x"] : ["Ada", "Be", "Ada", "B", ""],
    );
    told.push(`types "${text}" in ${field}`);
    const value = field === "seats" ? Number(text === "" ? "x" : text) : text;
    if (input(field).value !== text) {
      wants.set(field, { value, shown: text, isDone: false, isRefused: false });
    }
    input(field).onType?.(text);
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
    if (isEach) {
      finish(field);
      stirred.set(field, Date.now());
    } else {
      finishForm();
    }
    input(field).onEnter?.();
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
    input(field).onLeave?.();
  };
  /** One mistake keeps a whole form back, and nobody presses twice while it's on its way. */
  function finishForm(): void {
    if (its().save === null) {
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
    const { save: press } = its();
    told.push("presses Save");
    if (isEach && press !== null) {
      for (const field of wants.keys()) {
        finish(field);
        stirred.set(field, Date.now());
      }
    } else {
      finishForm();
    }
    press?.();
  };
  const press = (): void => {
    const on = !its().toggle("isPacked").on;
    told.push(`presses ${on ? "on" : "off"}`);
    wants.set("isPacked", { value: on, shown: on, isDone: isEach, isRefused: false });
    forget("isPacked", on);
    its().toggle("isPacked").onToggle?.(on);
    if (isEach) {
      mean("isPacked");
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
      onEscape();
      stirred.set(field, Date.now());
    } else if (!isEach && back !== null) {
      wants.clear();
      pressed.clear();
      back();
    }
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
      } else if (how !== "no" && how !== "unsent") {
        inDoubt.add(field);
      }
      if (how === "ok" || how === "no" || how.startsWith("time-out")) {
        pressed.delete(field);
      }
    }
    if (how === "ok" || how === "unsent") {
      await call[how]();
    } else if (how.startsWith("lost")) {
      w.drop();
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
    w.drop();
    for (const call of open()) {
      await answer(call, pick(["lost", "lost, written"]));
    }
  };
  const bringLineBack = (): void => {
    w.rest(false);
    // A line that breaks ends its calls first
    if (open().length === 0) {
      told.push("the line is back, and no break");
      w.drop();
      w.connect();
    }
  };
  const wait = async (): Promise<void> => {
    const ms = pick([50, 200, 300, 1000]);
    told.push(`${ms} ms later`);
    if (ms === 1000 && isEach && wants.get("note")?.isRefused === false) {
      finish("note");
    }
    await pass(ms);
  };
  const writeElsewhere = (): void => {
    const field = anyField();
    const row = w.row();
    const want = wants.get(field);
    const server = w.stored.get("1") ?? row;
    // While ours lies over the row in a burst or on its way, no page can know of it
    if (isUnderway(field) || Date.now() - (stirred.get(field) ?? -Infinity) < 300) {
      return;
    }
    const value = field === "seats" ? 7 : pick(["Ada", "Be"]);
    told.push(`somebody else writes ${field} = ${value}`);
    // Theirs is the last one, unless something of ours still goes. A long text that is back where it was is nobody's
    const isOver = want?.isDone === true || want?.isSaved === true || (isEach && field === "note");
    if (isOver && want?.value === server[field]) {
      wants.delete(field);
    }
    w.put({ ...server, [field]: value });
  };
  const goOrCome = (): void => {
    told.push(leave === undefined ? "comes back" : "leaves the page");
    if (leave === undefined) {
      leave = w.comeBack();
      return;
    }
    for (const [field, want] of [...wants]) {
      if (isEach) {
        finish(field, true);
      }
      if (!want.isDone) {
        wants.delete(field);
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
    wants.clear();
    meant.clear();
    inDoubt.clear();
    pressed.clear();
    w.signIn(`user ${told.length}`);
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
    for (const [field, { shown }] of leave === undefined ? [] : wants) {
      const seen = field === "isPacked" ? its().toggle(field).on : input(field).value;
      if (seen !== shown) {
        wrong(`${field} was ${String(shown)}, and one sees ${String(seen)}`);
      }
    }
  };
  const steps = 10 + Math.floor(next() * 50);
  for (let step = 0; step < steps; step += 1) {
    const done = pick(all)();
    look();
    await done;
    await pass();
    drawn = w.row();
    look();
  }

  told.push("all goes well from here on");
  for (let round = 0; round < 12; round += 1) {
    for (const call of open()) {
      await answer(call, "ok");
    }
    bringLineBack();
    await pass(1100);
    drawn = w.row();
    look();
  }
  for (const [field, { value, isDone }] of wants) {
    if (isDone && w.stored.get("1")?.[field] !== value) {
      wrong(`${field} = ${String(value)} was meant, and the server has another one`);
    }
  }
  leave?.();
  for (const call of open()) {
    await call.ok();
  }
  // Only what nobody knows for sure is remembered
  const isKnown = isKind && !told.some((what) => /lost|break/u.test(what));
  const left = [w.layers(), w.listens(), vi.getTimerCount(), isKnown ? w.edits.size() : 0];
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
