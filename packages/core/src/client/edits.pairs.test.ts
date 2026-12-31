// Random orders around a `check` that compares two fields, each of which saves itself (`editsRules.ts`; RFC 0003 section 11.4):
// `min` may not be above `max`. What was right when somebody was done with it may be wrong by the time it would go, and what
// was wrong may be right again, through the other field. Two laws hold in each story:
//
// - Whatever goes is right with what stands on the screen at that moment.
// - Once nobody is typing and nothing is on its way, whatever shows no words is what the server has.
//
// The shortest story that breaks one is printed. `QD_EDITS_SEEDS=1-5000` tells more of them, and `QD_EDITS_SEEDS=369-369` one.

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ADA, pass, pretend } from "./__tests__/pretendedServer";

const [FIRST = 1, LAST = 1] = (process.env.QD_EDITS_SEEDS ?? "1-400").split("-").map(Number);

type Field = "min" | "max";
type Span = Readonly<Record<Field, unknown>>;
/** When nobody can know what stands in either. No number is above or below that. */
const UNKNOWN: Span = { min: Number.NaN, max: Number.NaN };
type Rule = (value: unknown, all: Partial<Span>) => string | undefined;

const RULES: Readonly<Record<Field, Rule>> = {
  min: (min, { max }) => (Number(min) > Number(max) ? "Too high" : undefined),
  max: (max, { min }) => (Number(max) < Number(min) ? "Too low" : undefined),
};
const FIELDS = ["min", "max"] as const;

/** Numbers from 0 to 1, the same ones for each seed. */
function numbersOf(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return (state >>> 8) / 2 ** 24;
  };
}

/** Tells story `seed`, and gives back all of it if it breaks a law. */
async function tell(seed: number): Promise<string[]> {
  const next = numbersOf(seed * 7919);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;
  // An app may have a word at only one of the two
  const known = pick([FIELDS, FIELDS, ["min"], ["max"]] as const);
  const check: Partial<Record<Field, Rule>> = Object.fromEntries(
    known.map((field) => [field, RULES[field]]),
  );
  const w = pretend({ check });
  w.put({ ...ADA, min: 2, max: 4 });
  const told = [`story ${seed}, with a word at ${known.join(" and ")}`];
  let isBad = false;
  const wrong = (what: string): void => {
    isBad = true;
    told.push(`!! ${what}`);
  };

  const input = (field: Field) => w.its().number(field);
  const numberIn = (field: Field): number => Number(input(field).value || "none");
  const screen = (): Span => ({ min: numberIn("min"), max: numberIn("max") });
  let looked = 0;
  /** What went since the last look, against what stood on the screen by then. */
  const look = (stood: (field: Field, value: unknown) => Span): void => {
    for (const { input: sent } of w.calls.slice(looked)) {
      told.push(`  > ${JSON.stringify(sent)}`);
      for (const field of known) {
        const value = sent[field];
        const words = field in sent && RULES[field](value, { ...stood(field, value), ...sent });
        if (typeof words === "string") {
          wrong(`${field} = ${String(value)} goes, and it's ${words.toLowerCase()}`);
        }
      }
    }
    looked = w.calls.length;
  };
  let leave: (() => void) | undefined = w.leave;
  /** The fields that somebody is typing in, and isn't done with. */
  let typing = new Set<Field>();
  /** The same of whoever was here when the credentials changed, and what they saw, until the line is back. */
  let before: { readonly typing: Set<Field>; readonly screen: Span } | undefined;
  const open = () => w.calls.filter((call) => !call.isAnswered());
  /** Rows have come anew since somebody has changed something by hand, and theirs may still have lain over them. */
  let isNews = false;

  // By hand: what one sees changes, or somebody is done with it
  const type = (field: Field): void => {
    const text = pick(["1", "2", "3", "4", "5", "x", ""]);
    if (input(field).value !== text) {
      told.push(`types "${text}" in ${field}`);
      typing.add(field);
      input(field).onType?.(text);
    }
  };
  const end = (field: Field): void => {
    const how = pick(["onEnter", "onLeave", "onEscape"] as const);
    if (input(field)[how] !== undefined) {
      told.push(`${how} in ${field}`);
      typing.delete(field);
      input(field)[how]?.();
    }
  };
  const slide = (field: Field): void => {
    const value = pick([1, 2, 3, 4, 5]);
    told.push(`slides ${field} to ${value}`);
    typing.delete(field);
    w.its().choice(field).onChoose?.(value);
  };
  const save = (): void => {
    const { save: press } = w.its();
    if (press !== null) {
      told.push("presses Save");
      typing.clear();
      press();
    }
  };
  const goOrCome = (): void => {
    told.push(leave === undefined ? "comes back" : "leaves the page");
    if (leave === undefined) {
      leave = w.comeBack();
      return;
    }
    const stood = screen();
    const typed = new Set(typing);
    typing.clear();
    before?.typing.clear();
    leave();
    leave = undefined;
    // What was only typed goes by all that stood there, and what was entered before by what is left of it
    const left = screen();
    look((field, value) => (typed.has(field) && value === stood[field] ? stood : left));
  };

  // By itself
  const answer = async (how: string): Promise<void> => {
    const call = pick(open());
    if (call !== undefined) {
      told.push(`  ${how}: ${JSON.stringify(call.input)}`);
      await (how === "no" ? call.no("CONFLICT") : call[how as "ok" | "lost" | "unsent"]());
    }
  };
  const endCalls = async (): Promise<void> => {
    for (const call of open()) {
      await call.lost(next() < 0.5);
    }
  };
  const drop = async (): Promise<void> => {
    told.push("the line breaks");
    w.drop();
    await endCalls();
  };
  const newCredentials = async (): Promise<void> => {
    told.push("new credentials");
    // What was typed since the last ones is nobody's
    before ??= { typing, screen: screen() };
    typing = new Set();
    w.setAuth();
    await endCalls();
  };
  const endSession = async (): Promise<void> => {
    if (before === undefined) {
      told.push("the session ends");
      w.signOut();
      await endCalls();
    }
  };
  const connect = (): void => {
    if (open().length === 0) {
      told.push("the line is back");
      typing = new Set([...typing, ...(before?.typing ?? [])]);
      isNews = true;
      before = undefined;
      w.drop();
      w.connect();
    }
  };
  const write = (): void => {
    const field = pick(FIELDS);
    const value = pick([1, 2, 3, 4, 5]);
    told.push(`somebody else writes ${field} = ${value}`);
    isNews = true;
    w.put({ ...ADA, ...w.stored.get("1"), [field]: value });
  };
  const wait = async (ms = pick([50, 300])): Promise<void> => {
    told.push(`${ms} ms later`);
    await pass(ms);
  };

  const byHand = async (act: (field: Field) => void): Promise<void> => {
    if (leave !== undefined) {
      const { min, max } = screen();
      act(pick(FIELDS));
      const now = screen();
      // What somebody else has written under one of theirs shows only once that is taken back
      look(() => (isNews ? UNKNOWN : now));
      // With each change that somebody makes, a word of `check` goes if it isn't so any more
      const isOther = !Object.is(now.min, min) || !Object.is(now.max, max);
      for (const field of isOther && !isNews ? FIELDS : []) {
        const { wrong: words } = input(field);
        const isIts = words === "Too high" || words === "Too low";
        if (isIts && check[field]?.(now[field], now) === undefined) {
          wrong(`${field} says "${words}", and that isn't so any more`);
        }
      }
      isNews &&= !isOther;
    }
  };
  const byItself = async (act: () => Promise<void> | void): Promise<void> => {
    // With the hello they see again what they had typed before, but for what they have typed since
    const seen = (field: Field): unknown =>
      before === undefined || input(field).onEscape !== undefined
        ? numberIn(field)
        : before.screen[field];
    const stood: Span = { min: seen("min"), max: seen("max") };
    await act();
    await pass();
    look(() => stood);
  };
  const quietDown = async (): Promise<void> => {
    for (let round = 0; round < 6; round += 1) {
      await byItself(connect);
      await byItself(async () => {
        await wait(300);
      });
      while (open().length > 0) {
        await byItself(async () => {
          await answer("ok");
        });
      }
    }
    for (const field of leave === undefined || typing.size > 0 ? [] : FIELDS) {
      if (input(field).wrong === undefined && numberIn(field) !== w.stored.get("1")?.[field]) {
        wrong(`${field} is ${input(field).value}, without a word, and the server has another one`);
      }
    }
  };

  const steps = [
    ...[type, type, type, type, end, end, end, slide, save].map((act) => () => byHand(act)),
    () => byItself(goOrCome),
    ...["ok", "ok", "no", "lost", "unsent"].map((how) => () => byItself(() => answer(how))),
    ...[drop, connect, connect, newCredentials, endSession, write, wait, wait].map(
      (act) => () => byItself(() => act()),
    ),
    quietDown,
  ];
  for (let step = 0; step < 40; step += 1) {
    await pick(steps)();
  }
  await quietDown();
  leave?.();
  await quietDown();
  return isBad ? told : [];
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it("sends nothing that check has a word against by then, and keeps nothing back that is right", async () => {
  const bad: string[][] = [];
  for (let seed = FIRST; seed <= LAST; seed += 1) {
    const story = await tell(seed);
    if (story.length > 0) {
      bad.push(story);
    }
  }
  const [shortest = []] = bad.sort((one, other) => one.length - other.length);
  expect(shortest.join("\n"), `${bad.length} of ${LAST - FIRST + 1} end badly`).toBe("");
}, 120_000);
