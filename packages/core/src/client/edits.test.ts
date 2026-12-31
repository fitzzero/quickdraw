// The rules of `editsOf` (RFC 0003 section 11.4) against a pretended server, with a clock of its own: what becomes of a letter, a
// press and an answer in every order, and that nothing of what somebody typed is lost or sent without them. The same against a
// real server is `test/client-core/edits.test.ts`.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADA, pass, pretend, type Call, type World } from "./__tests__/pretendedServer";
import type { AnyRowEdits } from "./edits";
import type { EditedRow, EditsRules } from "./editsState";
import { numberText } from "./numbers";

/** Lets a field be quiet for long enough. */
const quiet = async (): Promise<void> => await pass(300);

/** The call `at` that the page made. */
function call({ calls }: World, at = calls.length - 1): Call {
  const made = calls[at];
  if (made === undefined) {
    throw new Error(`there is no call ${at}`);
  }
  return made;
}

/** Somebody types `text` in `field`. */
function type(w: World, field: string, text: string, of = w.row()): void {
  w.its(of).text(field).onType?.(text);
}
function enter(w: World, field: string, text: string, of = w.row()): void {
  type(w, field, text, of);
  w.its(of).text(field).onEnter?.();
}

const issue = (path: unknown, message: unknown) => ({ issues: [{ path, message }] });

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a field that saves itself", () => {
  it("is typed, entered and saved, and one sees it everywhere from the moment it goes", async () => {
    const w = pretend();
    expect(w.its().text("name").onEscape).toBeUndefined();
    type(w, "name", "Ada L");
    expect(w.its().text("name").value).toBe("Ada L");
    expect(w.row().name).toBe("Ada");
    expect([w.calls.length, w.is()]).toEqual([0, null]);
    w.its().text("name").onEnter?.();
    expect([w.row().name, w.is(), w.its().is]).toEqual(["Ada L", "saving", "saving"]);
    await call(w).ok();
    expect([w.its().text("name").value, w.is(), w.its().is]).toEqual(["Ada L", "saved", "saved"]);
    await quiet();
    expect(w.edits.size()).toBe(0);
    // Typed and taken back, it's as saved as before
    type(w, "name", "Ada Lo");
    expect([w.is(), w.its().is]).toEqual([null, null]);
    w.its().text("name").onEscape?.();
    expect([w.is(), w.its().is]).toEqual(["saved", "saved"]);
    expect(w.calls).toHaveLength(1);
  });

  it("asks nobody when what is typed is what the row has", () => {
    const w = pretend();
    type(w, "name", "Adax");
    enter(w, "name", "Ada");
    w.its().text("name").onLeave?.();
    expect(w.calls).toHaveLength(0);
    expect(w.edits.size()).toBe(0);
  });

  it("asks nobody when somebody else has written the very same meanwhile", () => {
    const w = pretend();
    type(w, "name", "Cid");
    w.put({ ...ADA, name: "Cid" });
    w.its().text("name").onEnter?.();
    expect([w.calls.length, w.edits.size()]).toEqual([0, 0]);
  });

  it("asks nobody but `check` about a field that is named like something that every object has", () => {
    const team = { id: "7", constructor: "Ada's", valueOf: "" };
    const w = pretend({ check: { name: () => "Not asked" } });
    for (const field of ["constructor", "valueOf"]) {
      enter(w, field, "Bo's", team);
      expect(w.its(team).text(field).wrong).toBeUndefined();
    }
    expect(w.inputs()).toEqual<EditedRow[]>([
      { id: "7", constructor: "Bo's" },
      { id: "7", valueOf: "Bo's" },
    ]);
  });

  it("asks nobody for a letter in an empty field that is taken away again", () => {
    const w = pretend();
    w.put({ ...ADA, name: null, seats: null });
    for (const typed of [() => w.its().text("name"), () => w.its().number("seats")]) {
      typed().onType?.("1");
      typed().onType?.("");
      typed().onLeave?.();
      expect(typed().wrong).toBeUndefined();
    }
    type(w, "name", "a");
    type(w, "name", "");
    w.leave();
    expect(w.calls).toHaveLength(0);
    expect(w.edits.size()).toBe(0);
  });

  it("keeps what somebody types on while it's on its way", async () => {
    const w = pretend();
    enter(w, "name", "B");
    type(w, "name", "Be");
    await call(w).ok();
    expect([w.its().text("name").value, w.row().name, w.calls.length]).toEqual(["Be", "B", 1]);
    await quiet();
    w.its().text("name").onLeave?.();
    await call(w).ok();
    expect([w.row().name, w.calls.length]).toEqual(["Be", 2]);
  });

  it("makes one more call of all that is entered while one is on its way, with the newest", async () => {
    const w = pretend();
    for (const text of ["B", "Be", "Ben"]) {
      enter(w, "name", text);
    }
    await quiet();
    expect(w.calls).toHaveLength(1);
    await call(w).ok();
    expect(w.inputs()).toEqual([
      { id: "1", name: "B" },
      { id: "1", name: "Ben" },
    ]);
  });

  it("stays as it was typed when it's refused, with a sentence that goes with the next letter", async () => {
    const w = pretend();
    const name = () => w.its().text("name");
    enter(w, "name", "Ben");
    await call(w).no("VALIDATION", issue(["name"], "That name is taken"));
    expect([name().value, name().wrong]).toEqual(["Ben", "That name is taken"]);
    expect([w.row().name, w.is()]).toEqual(["Ada", null]);
    // Whoever only leaves asks nobody a second time for the very same, and an Enter does
    name().onLeave?.();
    await quiet();
    expect(w.calls).toHaveLength(1);
    name().onEnter?.();
    expect([w.calls.length, name().wrong]).toEqual([2, undefined]);
    await call(w).no("CONFLICT", undefined, "taken");
    expect(name().wrong).toBe("taken");
    type(w, "name", "Benn");
    expect(name().wrong).toBeUndefined();
    name().onEscape?.();
    expect([name().value, name().onEscape]).toEqual(["Ada", undefined]);
  });

  it("asks once when somebody presses Enter twice, also when the server refuses it", async () => {
    const w = pretend();
    enter(w, "name", "Ben");
    w.its().text("name").onEnter?.();
    w.its().text("name").onLeave?.();
    await call(w).no("CONFLICT", undefined, "taken");
    await quiet();
    expect(w.calls).toHaveLength(1);
    expect(w.its().text("name").wrong).toBe("taken");
  });

  it("hears a no that is an answer, and one sees the old value again", async () => {
    const isError = (answer: unknown): string | undefined =>
      typeof answer === "object" && answer !== null && "error" in answer ? "taken" : undefined;
    const w = pretend({ key: "data", refused: isError });
    enter(w, "name", "Ben");
    expect(call(w).input).toEqual({ id: "1", data: { name: "Ben" } });
    await call(w).answer({ error: "name_taken" });
    expect([w.its().text("name").wrong, w.row().name]).toEqual(["taken", "Ada"]);
  });

  it("finds its field in a path that begins with the key", async () => {
    const w = pretend({ key: "data" });
    enter(w, "name", "");
    await call(w).no("VALIDATION", issue(["data", "name"], "Give it a name"));
    expect(w.its().text("name").wrong).toBe("Give it a name");
  });

  it("takes only text for a sentence, and for a value", async () => {
    const like = { says: "x", html: "<img>" };
    const w = pretend({ why: () => "Look at it again" });
    const issues = [
      [{ path: ["name"], message: like }],
      [null, 7, { path: "name", message: "x" }],
      { 0: { path: ["name"], message: "x" } },
      [{ path: ["__proto__"], message: "x" }],
      [],
    ];
    for (const sent of issues) {
      enter(w, "name", "B");
      await call(w).no("VALIDATION", { issues: sent });
      expect(w.its().text("name").wrong).toBe("Look at it again");
      w.its().text("name").onEscape?.();
      await quiet();
    }
    const strange = w.its({ id: "1", name: like, seats: "2", isPacked: "yes" });
    expect([
      strange.text("name").value,
      strange.number("seats").value,
      strange.toggle("isPacked").on,
    ]).toEqual(["", "", false]);
  });

  it("without words of the app's says what the server says, also about no field that is there", async () => {
    const w = pretend();
    enter(w, "name", "B");
    await call(w).no("VALIDATION", issue(["to"], "That's before it begins"), "Invalid input");
    expect(w.its().text("name").wrong).toBe("That's before it begins");
    await quiet();
    enter(w, "name", "C");
    await call(w).no("FORBIDDEN", undefined, "Not yours");
    expect(w.its().text("name").wrong).toBe("Not yours");
  });

  it("shows what somebody types while somebody else changes the same field, and saves it over theirs", async () => {
    const w = pretend();
    type(w, "name", "Mine");
    w.put({ ...ADA, name: "Theirs", seats: 9 });
    expect([w.its().text("name").value, w.its().number("seats").value]).toEqual(["Mine", "9"]);
    w.its().text("name").onEscape?.();
    expect(w.its().text("name").value).toBe("Theirs");
    type(w, "name", "Mine");
    w.its().text("name").onLeave?.();
    expect(call(w).input).toEqual({ id: "1", name: "Mine" });
  });

  it("goes after somebody says save, which is how a box around it closes", async () => {
    const w = pretend();
    expect(w.its().save).toBeNull();
    type(w, "name", "X");
    w.its().save?.();
    expect([w.calls.length, w.its().save]).toEqual([1, null]);
    // Typed on while that is on its way: there's something to save again
    type(w, "name", "Xy");
    w.its().save?.();
    expect(w.its().save).toBeNull();
    await call(w).ok();
    await quiet();
    expect(w.inputs().map(({ name }) => name)).toEqual(["X", "Xy"]);
  });

  it("is null only where the page says so, once it's emptied", async () => {
    const w = pretend();
    enter(w, "name", "");
    w.its().text("from", null).onType?.("");
    w.its().text("from", null).onEnter?.();
    w.its().number("seats", null).onType?.(" ");
    w.its().number("seats", null).onLeave?.();
    expect(w.inputs()).toEqual([
      { id: "1", name: "" },
      { id: "1", from: null },
      { id: "1", seats: null },
    ]);
  });

  it("goes along when check held it back and another field makes it right", async () => {
    const w = pretend({
      check: { to: (to, { from }) => (String(to) < String(from) ? "Too early" : undefined) },
    });
    enter(w, "to", "0");
    expect([w.its().text("to").wrong, w.calls.length]).toEqual(["Too early", 0]);
    type(w, "from", "00");
    expect(w.its().text("to").wrong).toBe("Too early");
    type(w, "from", "/");
    expect([w.its().text("to").wrong, w.calls.length]).toEqual([undefined, 0]);
    w.its().text("from").onLeave?.();
    expect(w.inputs()).toEqual([
      { id: "1", to: "0" },
      { id: "1", from: "/" },
    ]);
  });

  it("that check held back doesn't go with what somebody types after it, until they are done again", () => {
    const w = pretend({ check: { seats: (n) => (Number(n) > 9 ? "Nine at most" : undefined) } });
    const seats = () => w.its().number("seats");
    seats().onType?.("12");
    seats().onEnter?.();
    seats().onType?.("1");
    enter(w, "name", "Ben");
    expect(w.inputs()).toEqual([{ id: "1", name: "Ben" }]);
    seats().onLeave?.();
    expect(call(w).input).toEqual({ id: "1", seats: 1 });
  });

  it("knows two rows with the same field apart", async () => {
    const w = pretend();
    w.put({ ...ADA, id: "2", name: "Bo" });
    type(w, "name", "Ada L");
    type(w, "name", "Bob", w.row("2"));
    expect([w.its().text("name").value, w.its(w.row("2")).text("name").value]).toEqual([
      "Ada L",
      "Bob",
    ]);
    w.its().text("name").onEnter?.();
    expect(w.inputs()).toEqual([{ id: "1", name: "Ada L" }]);
    expect([w.its().is, w.its(w.row("2")).is, w.is()]).toEqual(["saving", null, "saving"]);
    await call(w).no("NOT_FOUND", undefined, "It's gone");
    expect(w.its().text("name").wrong).toBe("It's gone");
    expect(w.its(w.row("2")).text("name").wrong).toBeUndefined();
  });

  it("sends what somebody typed back to, when an answer got lost and nobody knows what the server has", async () => {
    const w = pretend();
    enter(w, "name", "Ben");
    w.drop();
    await call(w).lost(true);
    enter(w, "name", "Ada", ADA);
    w.connect();
    await call(w).ok();
    expect(w.stored.get("1")?.name).toBe("Ada");
    // After a time-out the server may still be at it
    await quiet();
    enter(w, "name", "Ben");
    await call(w).no("TIMEOUT", undefined, "No answer");
    expect([w.its().text("name").value, w.its().text("name").wrong]).toEqual(["Ben", "No answer"]);
    enter(w, "name", "Ada");
    await quiet();
    await call(w).ok();
    expect(w.inputs().map(({ name }) => name)).toEqual(["Ben", "Ada", "Ben", "Ada"]);
  });

  it("goes once more for each answer that gets lost, also back to where it was before", async () => {
    const w = pretend();
    const packed = () => w.its().toggle("isPacked");
    packed().onToggle?.(true);
    w.drop();
    await call(w).lost(true);
    packed().onToggle?.(false);
    w.connect();
    w.drop();
    await call(w).lost();
    // It was `false` when somebody began, so that alone would look as if there were nothing to save
    expect(w.stored.get("1")?.isPacked).toBe(true);
    w.leave();
    w.connect();
    await call(w).ok();
    expect(w.inputs().map(({ isPacked }) => isPacked)).toEqual([true, false, false]);
    expect([w.stored.get("1")?.isPacked, w.edits.size()]).toEqual([false, 0]);
  });

  it("keeps what somebody types once more, though the same is on its way and something else waits", async () => {
    const w = pretend();
    enter(w, "name", "Ben");
    enter(w, "name", "Bo");
    type(w, "name", "Ben");
    // This answer is about the first one, and not about the third
    await call(w).ok();
    await quiet();
    await call(w).ok();
    expect(w.inputs().map(({ name }) => name)).toEqual(["Ben", "Bo"]);
    expect([w.its().text("name").value, w.row().name]).toEqual(["Ben", "Bo"]);
    w.its().text("name").onLeave?.();
    await quiet();
    await call(w).ok();
    expect(w.stored.get("1")?.name).toBe("Ben");
  });

  it("asks for nothing more when somebody is back at what is on its way", async () => {
    const w = pretend();
    for (const text of ["Ben", "Bo", "Ben"]) {
      enter(w, "name", text);
    }
    await call(w).ok();
    await quiet();
    expect(w.calls).toHaveLength(1);
    expect([w.its().text("name").value, w.is()]).toEqual(["Ben", "saved"]);
  });

  it("goes back to the first value as a change like any other, while newer words wait", async () => {
    const w = pretend();
    enter(w, "name", "Ben");
    enter(w, "name", "Be");
    await call(w).ok();
    // The server has "Ben" by now, and the page's row shows "Be"
    enter(w, "name", "Ada");
    await quiet();
    await call(w).ok();
    expect(w.inputs().map(({ name }) => name)).toEqual(["Ben", "Ada"]);
    expect(w.stored.get("1")?.name).toBe("Ada");
  });

  it("isn't asked for again by whoever leaves it after an Enter", async () => {
    const w = pretend();
    enter(w, "name", "Ben");
    const told = w.heard.length;
    w.its().text("name").onLeave?.();
    expect([w.calls.length, w.heard.length]).toEqual([1, told]);
    await call(w).no("CANCELLED");
    await quiet();
    w.its().text("name").onLeave?.();
    expect([w.calls.length, w.is()]).toEqual([1, "waiting"]);
  });

  it("sends the old value after an Escape too, when an answer got lost before that", async () => {
    const w = pretend();
    enter(w, "name", "Ben");
    w.drop();
    await call(w).lost(true);
    w.its().text("name").onEscape?.();
    expect([w.its().text("name").value, w.is()]).toEqual(["Ada", null]);
    type(w, "name", "Adam");
    enter(w, "name", "Ada");
    w.connect();
    await call(w).ok();
    await quiet();
    expect(w.inputs().map(({ name }) => name)).toEqual(["Ben", "Ada"]);
    expect([w.stored.get("1")?.name, w.edits.size()]).toEqual(["Ada", 0]);
  });

  it("isn't misled by a page that is drawn a little later than the answer comes", async () => {
    const w = pretend();
    const drawn = w.row();
    enter(w, "name", "Ben", drawn);
    type(w, "name", "Ada", drawn);
    await call(w).ok();
    w.its(drawn).text("name").onEnter?.();
    await quiet();
    await call(w).ok();
    expect(w.inputs().map(({ name }) => name)).toEqual(["Ben", "Ada"]);
    expect(w.stored.get("1")?.name).toBe("Ada");
  });

  it("goes over what somebody else has written since, though it's what this page saved a moment ago", async () => {
    const w = pretend();
    enter(w, "name", "Ben");
    await call(w).ok();
    w.put({ ...ADA, name: "Theirs" });
    type(w, "name", "Be");
    enter(w, "name", "Ben");
    await quiet();
    await call(w).ok();
    expect(w.stored.get("1")?.name).toBe("Ben");
  });

  it("goes by the whole row, though a list on the same page has less of it", async () => {
    const w = pretend();
    w.put({ ...ADA, note: "x" });
    w.its().text("note").onType?.("");
    // The list draws last, and its rows have no note
    w.its({ id: "1", name: "Ada" });
    w.leave();
    expect(w.inputs()).toEqual([{ id: "1", note: "" }]);
  });

  it("says nothing when the app's own function throws, reports it, and loses no letter", async () => {
    const reported: unknown[] = [];
    vi.spyOn(globalThis, "queueMicrotask").mockImplementation((run) => {
      try {
        run();
      } catch (error) {
        reported.push(error);
      }
    });
    const mistake = (): never => {
      throw new TypeError("a mistake of the app's own");
    };
    const w = pretend({ check: { name: mistake }, why: mistake, refused: mistake });
    enter(w, "name", "B");
    expect([w.its().text("name").value, w.calls.length]).toEqual(["B", 1]);
    await call(w).no("CONFLICT", undefined, "taken");
    expect(w.its().text("name").wrong).toBe("taken");
    expect(reported.length).toBeGreaterThan(1);
  });
});

// `check` may say something about two fields together, though each saves itself. It goes by the row as it stands at that moment.
describe("a field that isn't right without another one", () => {
  /** A row with `min` and `max`, and a page that wants `max` to be no less. */
  function span() {
    const w = pretend({
      check: { max: (max, { min }) => (Number(max) < Number(min) ? "Too low" : undefined) },
    });
    w.put({ ...ADA, min: 10, max: 20 });
    const field = (name: string) => w.its().number(name);
    const typed = (name: string, text: string): void => {
      field(name).onType?.(text);
    };
    const entered = (name: string, text: string): void => {
      typed(name, text);
      field(name).onEnter?.();
    };
    return { ...w, field, typed, entered, wrong: () => field("max").wrong };
  }

  it("is held back again when somebody types on in the other one", async () => {
    const w = span();
    w.typed("max", "5");
    w.field("max").onLeave?.();
    expect(w.wrong()).toBe("Too low");
    // On the way to 15
    w.typed("min", "1");
    expect(w.wrong()).toBeUndefined();
    w.typed("min", "15");
    expect(w.wrong()).toBe("Too low");
    w.field("min").onLeave?.();
    await quiet();
    expect(w.inputs()).toEqual([{ id: "1", min: 15 }]);
    expect([w.field("max").value, w.wrong()]).toEqual(["5", "Too low"]);
    await call(w).ok();
    w.entered("min", "3");
    await quiet();
    expect(w.inputs().slice(1)).toEqual([
      { id: "1", max: 5 },
      { id: "1", min: 3 },
    ]);
  });

  type Span = ReturnType<typeof span>;
  it.each<[string, (w: Span) => void, (w: Span) => Promise<void> | void]>([
    ["the line", (w) => w.drop(), (w) => w.connect()],
    ["the end of a break", (w) => w.rest(true), (w) => w.rest(false)],
    ["a quiet moment", () => undefined, async (w) => await call(w, 0).ok()],
    ["the answer to an older one", () => undefined, async (w) => await call(w, 0).ok()],
  ])(
    "is held back while it waits for %s, once the other one makes it wrong",
    async (what, stop, goOn) => {
      const w = span();
      if (what.startsWith("a quiet") || what.startsWith("the answer")) {
        w.entered("max", "19");
        await (what.startsWith("the answer") ? quiet() : pass());
      }
      stop(w);
      w.entered("max", "15");
      expect(w.wrong()).toBeUndefined();
      w.entered("min", "17");
      // One hears of it at once, and not only when it would have gone
      expect(w.wrong()).toBe("Too low");
      await goOn(w);
      await quiet();
      const sent = () => w.inputs().filter((input) => input.max !== 19);
      expect(sent()).toEqual([{ id: "1", min: 17 }]);
      expect([w.field("max").value, w.wrong()]).toEqual(["15", "Too low"]);
      await call(w).ok();
      expect(w.is()).toBeNull();
      w.entered("min", "12");
      await quiet();
      expect(sent().slice(1)).toEqual([
        { id: "1", max: 15 },
        { id: "1", min: 12 },
      ]);
    },
  );

  it("is as wrong as before once the other one is taken back", async () => {
    const w = span();
    w.entered("max", "5");
    w.typed("min", "1");
    w.field("min").onEscape?.();
    expect(w.wrong()).toBe("Too low");
    enter(w, "name", "Ben");
    await quiet();
    expect(w.inputs()).toEqual([{ id: "1", name: "Ben" }]);
  });

  it("loses its word, and doesn't go, when that happens while somebody is typing in it", () => {
    const w = span();
    w.typed("min", "30");
    w.entered("max", "25");
    w.typed("max", "26");
    expect(w.wrong()).toBe("Too low");
    w.field("min").onEscape?.();
    expect([w.wrong(), w.calls.length]).toEqual([undefined, 0]);
  });

  it("stays where it is with a new line, while somebody is typing in the other one", () => {
    const w = span();
    w.entered("max", "5");
    // On the way to 15
    w.typed("min", "1");
    w.drop();
    w.connect();
    expect([w.wrong(), w.calls.length]).toEqual([undefined, 0]);
  });

  it.each(["Enter", "leaving", "Escape", "a choice"])(
    "goes when the other one is back where the server is, by %s",
    async (how) => {
      const w = span();
      w.drop();
      w.typed("min", "30");
      w.entered("max", "25");
      expect(w.wrong()).toBe("Too low");
      if (how === "Escape") {
        w.field("min").onEscape?.();
      } else if (how === "a choice") {
        w.its().choice("min").onChoose?.(10);
      } else {
        w.typed("min", "10");
        w.field("min")[how === "Enter" ? "onEnter" : "onLeave"]?.();
      }
      expect([w.wrong(), w.is()]).toEqual([undefined, "waiting"]);
      w.connect();
      expect(w.inputs()).toEqual([{ id: "1", max: 25 }]);
    },
  );

  it("goes along later, too, when somebody has typed on and left it while it was still wrong", () => {
    const w = span();
    w.entered("max", "1");
    w.typed("max", "5");
    w.field("max").onLeave?.();
    expect([w.wrong(), w.calls.length]).toEqual(["Too low", 0]);
    w.typed("min", "3");
    expect([w.wrong(), w.calls.length]).toEqual([undefined, 0]);
    w.field("min").onLeave?.();
    expect(w.inputs()).toEqual([
      { id: "1", max: 5 },
      { id: "1", min: 3 },
    ]);
  });

  it("goes along though the other one is wrong by itself when somebody leaves that", () => {
    const w = pretend({
      check: {
        min: (min) => (Number(min) < 0 ? "Not below zero" : undefined),
        max: (max, { min }) => (Number(max) < Number(min) ? "Too low" : undefined),
      },
    });
    w.put({ ...ADA, min: 10, max: 20 });
    w.its().number("max").onType?.("5");
    w.its().number("max").onLeave?.();
    w.its().number("min").onType?.("-1");
    w.its().number("min").onLeave?.();
    expect([w.its().number("min").wrong, w.its().number("max").wrong]).toEqual([
      "Not below zero",
      undefined,
    ]);
    expect(w.inputs()).toEqual([{ id: "1", max: 5 }]);
  });

  it("waits with its words for the page to come back, when that has gone by the time it would go", async () => {
    const w = span();
    w.drop();
    w.entered("max", "15");
    w.typed("min", "17");
    w.leave();
    w.connect();
    expect(w.inputs()).toEqual([{ id: "1", min: 17 }]);
    await call(w).ok();
    expect(w.listens()).toBe(0);
    w.comeBack();
    expect([w.field("max").value, w.wrong()]).toEqual(["15", "Too low"]);
  });

  it.each([
    ["min", "max"],
    ["max", "min"],
  ])(
    "goes with the page when only both together are wrong, whichever was typed first: %s",
    (...order) => {
      const w = pretend({
        check: {
          min: (min, { max }) => (Number(min) > Number(max) ? "Too high" : undefined),
          max: (max, { min }) => (Number(max) < Number(min) ? "Too low" : undefined),
        },
      });
      w.put({ ...ADA, min: 10, max: 20 });
      for (const field of order) {
        w.its()
          .number(field)
          .onType?.(field === "min" ? "18" : "12");
      }
      w.leave();
      expect([w.calls.length, w.edits.size()]).toEqual([0, 0]);
    },
  );

  it("has other inputs when it's held back while something happens in another row", () => {
    const w = span();
    w.put({ ...ADA, id: "2" });
    const row = w.row();
    w.rest(true);
    w.its(row).number("max").onType?.("15");
    w.its(row).number("max").onEnter?.();
    w.its(row).number("min").onType?.("17");
    const its = w.its(row);
    expect([its.is, its.number("max").wrong]).toEqual(["saving", "Too low"]);
    // The break is over, and nobody has said so yet
    w.rest(false, false);
    enter(w, "name", "Bo", w.row("2"));
    expect(w.inputs()).toEqual([{ id: "2", name: "Bo" }]);
    expect([w.its(row) === its, w.its(row).is]).toEqual([false, null]);
  });

  it("says nothing of an older value that would be wrong by now, once somebody has typed on", async () => {
    const w = span();
    w.drop();
    w.entered("max", "15");
    w.typed("max", "30");
    w.entered("min", "17");
    w.connect();
    await quiet();
    expect(w.inputs()).toEqual([{ id: "1", min: 17 }]);
    expect([w.field("max").value, w.wrong()]).toEqual(["30", undefined]);
    w.field("max").onLeave?.();
    expect(call(w).input).toEqual({ id: "1", max: 30 });
  });
});

describe("a text of many lines", () => {
  const note = (w: World) => w.its().long("note");

  it("goes after a pause of a second, and Enter is a new line", async () => {
    const w = pretend();
    expect(note(w).onEnter).toBeUndefined();
    note(w).onType?.("a");
    await pass(900);
    note(w).onType?.("ab");
    await pass(900);
    expect(w.calls).toHaveLength(0);
    await pass(100);
    expect(w.inputs()).toEqual([{ id: "1", note: "ab" }]);
  });

  it("goes after its pause though the page isn't drawn any more, as in a tab that nobody looks at", async () => {
    const w = pretend();
    const drawn = w.row();
    w.its(drawn).long("note").onType?.("One");
    await pass(1000);
    w.its(drawn).long("note").onType?.("");
    // The server has "One" by now, and the page would still show the empty note from before
    await call(w).ok();
    await pass(1000);
    expect(w.inputs().map((input) => input.note)).toEqual(["One", ""]);
  });

  it("keeps the line break that the server cut off, for whoever is still writing", async () => {
    const w = pretend();
    note(w).onType?.("One\n\n");
    await pass(1000);
    w.put({ ...ADA, note: "One" });
    await call(w).answer({ note: "One" });
    expect([note(w).value, note(w).onEscape, w.is()]).toEqual(["One\n\n", undefined, "saved"]);
    note(w).onType?.("One\n\nTwo");
    await pass(1000);
    expect(call(w).input.note).toBe("One\n\nTwo");
    w.put({ ...ADA, note: "One\n\nTwo" });
    await call(w).answer({});
    // Somebody else's text is another one
    w.put({ ...ADA, note: "Theirs" });
    expect(note(w).value).toBe("Theirs");
    // Left, it shows what the server made of it
    note(w).onType?.("Mine ");
    await pass(1000);
    w.put({ ...ADA, note: "Mine" });
    await call(w).answer({});
    expect(note(w).value).toBe("Mine ");
    note(w).onLeave?.();
    expect(note(w).value).toBe("Mine");
    await quiet();
    expect(w.edits.size()).toBe(0);
  });
});

describe("a switch and a choice", () => {
  it("go at once, and go back when they are refused", async () => {
    const w = pretend();
    const size = () => w.its().choice("size");
    size().onChoose?.("m");
    expect([size().value, w.row().size]).toEqual(["m", "m"]);
    await call(w).no("FORBIDDEN");
    expect([size().value, size().wrong]).toEqual(["s", "FORBIDDEN"]);
    await quiet();
    size().onChoose?.("l");
    expect(size().wrong).toBeUndefined();
    await call(w).ok();
    await quiet();
    expect([size().value, w.edits.size()]).toEqual(["l", 0]);
  });

  it("go once more when somebody changes their mind while one is on its way", async () => {
    const w = pretend();
    const packed = () => w.its().toggle("isPacked");
    packed().onToggle?.(true);
    packed().onToggle?.(false);
    expect([packed().on, w.calls.length]).toEqual([false, 1]);
    await call(w).ok();
    await quiet();
    expect(w.inputs()).toEqual([
      { id: "1", isPacked: true },
      { id: "1", isPacked: false },
    ]);
    await call(w).ok();
    await quiet();
    expect([packed().on, w.row().isPacked, w.edits.size()]).toEqual([false, false, 0]);
  });

  it("send nothing more when the first is refused and somebody is back where the server is", async () => {
    const w = pretend();
    w.its().toggle("isPacked").onToggle?.(true);
    w.its().toggle("isPacked").onToggle?.(false);
    await call(w).no("FORBIDDEN");
    await quiet();
    expect(w.calls).toHaveLength(1);
    expect([w.its().toggle("isPacked").on, w.its().toggle("isPacked").wrong]).toEqual([
      false,
      undefined,
    ]);
    expect(w.edits.size()).toBe(0);
  });

  it("can be a list, which goes by what it holds, though the app goes on changing its own", async () => {
    const w = pretend();
    const tags = () => w.its().choice("tags");
    tags().onChoose?.(["a"]);
    expect([w.calls.length, w.edits.size()]).toEqual([0, 0]);
    const picked = ["a", "b"];
    tags().onChoose?.(picked);
    picked.push("c");
    tags().onChoose?.(picked);
    expect(tags().value).toEqual(["a", "b", "c"]);
    await call(w).ok();
    await quiet();
    expect(w.inputs().map((input) => input.tags)).toEqual([
      ["a", "b"],
      ["a", "b", "c"],
    ]);
  });

  it("can be a date, which is another one when its time is, by itself or in a list", async () => {
    const [first, second] = [new Date(1000), new Date(2000)];
    const w = pretend();
    w.put({ ...ADA, due: first, days: [first] });
    const [due, days] = [() => w.its().choice("due"), () => w.its().choice("days")];
    due().onChoose?.(new Date(1000));
    days().onChoose?.([new Date(1000)]);
    expect([w.calls.length, w.edits.size()]).toEqual([0, 0]);
    due().onChoose?.(second);
    days().onChoose?.([second]);
    // The first one again, while the other is on its way
    due().onChoose?.(first);
    await call(w, 0).ok();
    await call(w, 1).ok();
    await quiet();
    expect(w.inputs().map(({ id: _id, ...fields }) => fields)).toEqual([
      { due: second },
      { days: [second] },
      { due: first },
    ]);
  });

  // An app with `binary: true` may send bytes and files. None of these has fields of its own, so none is the same as another
  it.each<[string, unknown, unknown]>([
    ["bytes", new Uint8Array([1]).buffer, new Uint8Array([2]).buffer],
    ["a file", new Blob(["a"]), new Blob(["b"])],
    ["an address", new URL("https://a.example"), new URL("https://b.example")],
  ])("can be %s, and a second one goes after the first", async (_, first, second) => {
    const w = pretend();
    const choose = (value: unknown): void => {
      w.its().choice("size").onChoose?.(value);
    };
    choose(first);
    choose(second);
    await call(w, 0).ok();
    await quiet();
    await call(w, 1).ok();
    await quiet();
    choose(first);
    const sent = w.inputs().map(({ size }) => size);
    expect(sent.map((value) => (value === first ? "first" : value === second && "second"))).toEqual(
      ["first", "second", "first"],
    );
  });

  it("can be days that the app changes afterwards, and hands over again", async () => {
    const w = pretend();
    const stay = { from: new Date(1000), to: new Date(9000) };
    w.its().choice("stay").onChoose?.(stay);
    stay.from.setTime(2000);
    w.its().choice("stay").onChoose?.(stay);
    await call(w, 0).ok();
    await quiet();
    expect(w.inputs().map((input) => input.stay)).toEqual([
      { from: new Date(1000), to: new Date(9000) },
      { from: new Date(2000), to: new Date(9000) },
    ]);
  });

  it("give back the options that they get, and none without", () => {
    const { size, bare } = {
      size: pretend().its().choice("size", ["s", "m"]),
      bare: pretend().its().choice("size"),
    };
    expect(size).toMatchObject({ value: "s", options: ["s", "m"] });
    expect("options" in bare).toBe(false);
    expect("options" in pretend().its().choice("size", undefined)).toBe(true);
  });
});

describe("a number", () => {
  it("has the reader's own sign, and is never sent when it is none", async () => {
    const w = pretend({
      numbers: numberText("de"),
      check: {
        seats: (n) =>
          Number.isNaN(n) ? "That's no number" : Number(n) > 9 ? "Nine at most" : undefined,
      },
    });
    const seats = () => w.its().number("seats");
    expect(seats().value).toBe("2");
    seats().onType?.("1,5");
    seats().onEnter?.();
    expect(call(w).input.seats).toBe(1.5);
    await call(w).ok();
    expect(seats().value).toBe("1,5");
    await quiet();
    // It never speaks first, and then with each letter until it's right
    seats().onType?.("x");
    expect(seats().wrong).toBeUndefined();
    seats().onLeave?.();
    expect([seats().wrong, w.calls.length]).toEqual(["That's no number", 1]);
    seats().onType?.("12");
    expect(seats().wrong).toBe("Nine at most");
    seats().onType?.("1");
    expect(seats().wrong).toBeUndefined();
    seats().onType?.("");
    seats().onEnter?.();
    expect([seats().wrong, w.calls.length]).toEqual(["That's no number", 1]);
    expect(w.its().choice("seats").value).toBeNull();
  });

  it("without a word of check's gets one from why", () => {
    const w = pretend({ why: ({ code, message }) => `${code}: ${message}` });
    w.its().number("seats").onType?.("Infinity");
    w.its().number("seats").onEnter?.();
    expect(w.calls).toHaveLength(0);
    expect(w.its().number("seats").wrong).toBe("VALIDATION: Not a number");
  });

  it("goes with a typed one and with − and + in one field, each as it was", async () => {
    const w = pretend();
    const seats = () => w.its().number("seats");
    const by = (step: number): void => {
      const { value, onChoose } = w.its().choice("seats");
      onChoose?.(Number(value) + step);
    };
    seats().onType?.("5");
    seats().onLeave?.();
    by(1);
    expect(seats().value).toBe("6");
    by(1);
    expect([seats().value, w.calls.length]).toEqual(["7", 1]);
    await call(w).ok();
    await quiet();
    expect([w.calls.length, call(w).input.seats, seats().value]).toEqual([2, 7, "7"]);
    await call(w).no("VALIDATION", issue(["seats"], "Six at most"));
    expect([seats().value, seats().wrong]).toEqual(["5", "Six at most"]);
    await quiet();
    by(1);
    expect(seats().wrong).toBeUndefined();
    await call(w).ok();
    await quiet();
    expect([seats().value, w.edits.size()]).toEqual(["6", 0]);
  });

  it("asks nobody when it is the same number in other words", () => {
    const w = pretend();
    w.its().number("seats").onType?.("2.0");
    w.its().number("seats").onEnter?.();
    expect([w.calls.length, w.its().number("seats").value, w.edits.size()]).toEqual([0, "2", 0]);
  });

  it("that somebody types on after an Enter is never sent as it stands, when the answer gets lost", async () => {
    const w = pretend();
    const seats = () => w.its().number("seats");
    seats().onType?.("5");
    seats().onEnter?.();
    seats().onType?.("5x");
    w.drop();
    await call(w).lost();
    w.connect();
    expect(w.inputs().map((input) => input.seats)).toEqual([5, 5]);
    await call(w).ok();
    expect([seats().value, w.is()]).toEqual(["5x", null]);
  });
});

describe("what changes quickly", () => {
  it("goes in two calls, the first and the last, and shows everywhere at once", async () => {
    const w = pretend();
    const shown: unknown[] = [];
    for (let step = 1; step <= 60; step += 1) {
      w.its()
        .choice("seats")
        .onChoose?.(100 + step);
      shown.push([w.its().choice("seats").value, w.row().seats, w.is()]);
      if (w.calls.length === 1 && step === 3) {
        // A quick line: the first is long there
        await call(w).ok();
      }
      await pass(16);
    }
    expect(shown).toEqual(
      Array.from({ length: 60 }, (_, at) => [101 + at, 101 + at, "saving"] as const),
    );
    expect(w.calls).toHaveLength(1);
    await pass(283);
    expect(w.calls).toHaveLength(1);
    await pass(1);
    expect(w.inputs().map(({ seats }) => seats)).toEqual([101, 160]);
    expect(w.is()).toBe("saving");
    await call(w).ok();
    expect([w.stored.get("1")?.seats, w.is()]).toEqual([160, "saved"]);
    await quiet();
    expect([w.calls.length, w.edits.size(), w.row()]).toEqual([2, 0, w.stored.get("1")]);
  });

  it.each([
    [9, 100],
    [10, 100],
    [6, 160],
    [7, 160],
  ])("ends where one sees it, after %i presses on a switch %i ms apart", async (presses, apart) => {
    const w = pretend();
    const packed = () => w.its().toggle("isPacked");
    for (let press = 0; press < presses; press += 1) {
      packed().onToggle?.(!packed().on);
      if (press === 0) {
        await call(w).ok();
      }
      await pass(apart);
    }
    await quiet();
    if (w.calls.length > 1) {
      await call(w).ok();
    }
    // A field that ends where the server is sends nothing more
    expect(w.calls).toHaveLength(presses % 2 === 1 ? 1 : 2);
    expect([packed().on, w.stored.get("1")?.isPacked]).toEqual([presses % 2 === 1, packed().on]);
    await quiet();
    expect([w.edits.size(), w.is()]).toEqual([0, "saved"]);
  });

  it("waits whatever asks for it, an Enter too, and a pause of 300 ms makes the next one the first again", async () => {
    const w = pretend();
    enter(w, "name", "B");
    await call(w).ok();
    await pass(200);
    enter(w, "name", "Be");
    expect([w.calls.length, w.is()]).toEqual([1, "saving"]);
    // A letter is no quiet moment
    await pass(200);
    type(w, "name", "Ben");
    await pass(200);
    expect(w.calls).toHaveLength(1);
    w.its().text("name").onLeave?.();
    await pass(299);
    expect(w.calls).toHaveLength(1);
    await pass(1);
    expect(w.inputs().map(({ name }) => name)).toEqual(["B", "Ben"]);
    await call(w).ok();
    await quiet();
    enter(w, "name", "Bena");
    expect(w.calls).toHaveLength(3);
  });

  it("isn't misled by a page that still draws what somebody has just taken back", async () => {
    const w = pretend();
    const press = (isPacked: boolean, row = w.row()) => {
      w.its(row).toggle("isPacked").onToggle?.(isPacked);
    };
    press(true);
    await call(w).ok();
    press(false);
    // All in one go, before the page hears that its row is another one
    const drawn = w.row();
    press(true, drawn);
    expect([drawn.isPacked, w.its(drawn).toggle("isPacked").on]).toEqual([false, true]);
    press(false, drawn);
    expect(w.its(drawn).toggle("isPacked").on).toBe(false);
    await quiet();
    expect(w.inputs().map(({ isPacked }) => isPacked)).toEqual([true, false]);
  });

  it("shows the server's in the same moment, when somebody takes back what waits for a break to end", async () => {
    const w = pretend();
    enter(w, "name", "Ben");
    w.rest(true);
    await call(w).no("RATE_LIMITED", { retryAfterMs: 5000 });
    await quiet();
    const drawn = w.row();
    expect(drawn.name).toBe("Ben");
    w.its(drawn).text("name").onEscape?.();
    expect(w.its(drawn).text("name").value).toBe("Ada");
    expect(w.row().name).toBe("Ada");
  });

  it("makes no other field wait, and no other row", () => {
    const w = pretend();
    w.put({ ...ADA, id: "2" });
    w.its().toggle("isPacked").onToggle?.(true);
    w.its().choice("size").onChoose?.("m");
    w.its(w.row("2")).toggle("isPacked").onToggle?.(true);
    expect(w.calls).toHaveLength(3);
  });

  it("goes right away when the page does, and nothing waits in a field after that", async () => {
    const w = pretend();
    const seats = () => w.its().choice("seats");
    for (const value of [3, 4, 5]) {
      seats().onChoose?.(value);
    }
    await call(w).ok();
    expect(w.calls).toHaveLength(1);
    w.leave();
    expect(w.inputs().map((input) => input.seats)).toEqual([3, 5]);
    await call(w).ok();
    expect([w.edits.size(), vi.getTimerCount(), w.listens()]).toEqual([0, 0, 0]);
  });

  it("goes after the first one's answer, when the page goes before that", async () => {
    const w = pretend();
    w.its().choice("seats").onChoose?.(3);
    w.its().choice("seats").onChoose?.(4);
    w.leave();
    expect(w.calls).toHaveLength(1);
    await call(w).ok();
    expect(w.inputs().map((input) => input.seats)).toEqual([3, 4]);
  });

  it("can be taken back while it waits, and shows nowhere any more", async () => {
    const w = pretend();
    enter(w, "name", "B");
    await call(w).ok();
    enter(w, "name", "Be");
    expect(w.row().name).toBe("Be");
    w.its().text("name").onEscape?.();
    expect([w.row().name, w.its().text("name").value]).toEqual(["B", "B"]);
    await quiet();
    expect([w.calls.length, w.edits.size()]).toEqual([1, 0]);
  });

  it("waits for the line when that goes meanwhile, and the page has the old one until then", async () => {
    const w = pretend();
    w.its().choice("seats").onChoose?.(3);
    await call(w).ok();
    w.its().choice("seats").onChoose?.(4);
    expect([w.row().seats, w.is()]).toEqual([4, "saving"]);
    w.drop();
    expect([w.row().seats, w.is(), w.its().choice("seats").value]).toEqual([3, "waiting", 4]);
    expect(vi.getTimerCount()).toBe(0);
    w.connect();
    expect([w.row().seats, w.is(), w.calls.length]).toEqual([4, "saving", 2]);
  });

  it("is quick for a form as well: nothing waits there but for Save", async () => {
    const w = pretend({ saves: "together" });
    for (const value of [3, 4, 5]) {
      w.its().choice("seats").onChoose?.(value);
    }
    expect(w.calls).toHaveLength(0);
    w.its().save?.();
    expect(w.inputs()).toEqual([{ id: "1", seats: 5 }]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("without a line", () => {
  it("waits, and goes when the line is back", async () => {
    const w = pretend();
    w.drop();
    enter(w, "name", "X");
    expect([w.is(), w.its().is, w.calls.length]).toEqual(["waiting", "waiting", 0]);
    expect([w.its().text("name").value, w.row().name]).toEqual(["X", "Ada"]);
    w.connect();
    expect([w.is(), w.calls.length, w.row().name]).toEqual(["saving", 1, "X"]);
    await call(w).ok();
    expect(w.is()).toBe("saved");
  });

  it("sends what somebody entered, and not the letters that they typed after it", async () => {
    const w = pretend();
    w.drop();
    enter(w, "name", "Ben");
    type(w, "name", "Benj");
    w.connect();
    expect(w.inputs()).toEqual([{ id: "1", name: "Ben" }]);
    await call(w).ok();
    expect([w.its().text("name").value, w.row().name]).toEqual(["Benj", "Ben"]);
  });

  it("sends a change once more when its answer got lost", async () => {
    const w = pretend();
    enter(w, "name", "X");
    w.drop();
    await call(w).lost();
    expect([w.is(), w.its().text("name").value]).toEqual(["waiting", "X"]);
    expect(w.its().text("name").wrong).toBeUndefined();
    w.connect();
    expect(w.calls).toHaveLength(2);
    await call(w).ok();
    expect(w.row().name).toBe("X");
  });

  it("sends the newest when the answer to an older one got lost", async () => {
    const w = pretend();
    enter(w, "name", "Ben");
    enter(w, "name", "Bo");
    w.drop();
    await call(w).lost();
    w.connect();
    await call(w).ok();
    expect(w.inputs().map(({ name }) => name)).toEqual(["Ben", "Bo"]);
    expect([w.its().text("name").value, w.is()]).toEqual(["Bo", "saved"]);
  });

  it("sends the old value too when somebody goes back to it after an outage, in which others may have written", async () => {
    const w = pretend();
    w.drop();
    enter(w, "name", "Ben");
    enter(w, "name", "Ada");
    // Whoever puts it back while there's no line has changed nothing
    expect(w.is()).toBeNull();
    enter(w, "name", "Ben");
    await quiet();
    w.stored.set("1", { ...ADA, name: "Theirs" });
    w.connect();
    enter(w, "name", "Ada");
    // "Theirs" came with the new line, under what was on its way by then
    await call(w).no("CONFLICT");
    await quiet();
    await call(w).ok();
    expect(w.inputs().map(({ name }) => name)).toEqual(["Ben", "Ada"]);
    expect(w.stored.get("1")?.name).toBe("Ada");
  });

  it("takes a switch no way back whose call found no line for as long as it may take", async () => {
    const w = pretend();
    w.its().toggle("isPacked").onToggle?.(true);
    // The socket seems to be there, and the hello of its next one isn't
    await call(w).unsent();
    const packed = w.its().toggle("isPacked");
    expect([packed.on, packed.wrong, w.is()]).toEqual([true, undefined, "waiting"]);
    w.connect();
    expect(w.inputs()).toHaveLength(2);
    await call(w).ok();
    expect(w.stored.get("1")?.isPacked).toBe(true);
  });

  it("waits for the next hello after a CANCELLED, and asks a server that says so by itself only then", async () => {
    const w = pretend();
    enter(w, "name", "X");
    await call(w).no("CANCELLED");
    await quiet();
    expect([w.calls.length, w.is()]).toEqual([1, "waiting"]);
    // Whoever doesn't want to wait may try
    w.its().text("name").onEnter?.();
    expect(w.calls).toHaveLength(2);
    await call(w).no("CANCELLED");
    w.connect();
    expect(w.calls).toHaveLength(3);
  });

  it("goes on after the break that the server has asked for, and says nothing of it", async () => {
    const w = pretend();
    enter(w, "name", "X");
    w.rest(true);
    await call(w).no("RATE_LIMITED", { retryAfterMs: 5000 });
    w.its().toggle("isPacked").onToggle?.(true);
    expect([w.is(), w.calls.length, w.its().text("name").wrong]).toEqual(["saving", 1, undefined]);
    // The page shows them all the while
    expect([w.row().name, w.row().isPacked]).toEqual(["X", true]);
    w.rest(false);
    expect(w.calls).toHaveLength(3);
    await call(w, 1).ok();
    await call(w, 2).ok();
    expect(w.is()).toBe("saved");
  });

  it.each(["line", "break"])(
    "goes over what somebody else has written while it waited for the end of a %s, also back to the old value",
    async (what) => {
      const w = pretend();
      enter(w, "name", "Ben");
      if (what === "line") {
        await call(w).unsent();
      } else {
        w.rest(true);
        await call(w).no("RATE_LIMITED", { retryAfterMs: 5000 });
      }
      await quiet();
      w.put({ ...ADA, name: "Theirs" });
      enter(w, "name", "Ada");
      w.rest(false);
      w.connect();
      await quiet();
      await call(w).ok();
      expect(w.inputs().map(({ name }) => name)).toEqual(["Ben", "Ada"]);
      expect(w.stored.get("1")?.name).toBe("Ada");
    },
  );

  it("tells a page nothing about a line that nothing waits for", () => {
    const w = pretend();
    const before = w.edits.current();
    w.drop();
    w.connect();
    expect([w.heard, w.edits.current() === before]).toEqual([[], true]);
  });

  it("ends a pause and leaves no timer when the line goes", async () => {
    const w = pretend();
    w.its().long("note").onType?.("a");
    w.its().toggle("isPacked").onToggle?.(true);
    w.drop();
    // The switch is still on its way, as far as anybody knows
    expect([vi.getTimerCount(), w.is()]).toEqual([0, "saving"]);
    await call(w).lost();
    expect([vi.getTimerCount(), w.is()]).toEqual([0, "waiting"]);
    w.connect();
    expect(w.inputs().slice(1)).toEqual([
      { id: "1", isPacked: true },
      { id: "1", note: "a" },
    ]);
  });
});

describe("a form with a button", () => {
  const together = (rules: Partial<EditsRules> = {}) => pretend({ saves: "together", ...rules });

  it("saves all that is changed as one call, and says at each field what's wrong with it", async () => {
    const saved: unknown[] = [];
    const w = together({
      onSaved: (answer) => saved.push((answer as EditedRow).id),
      check: { to: (value) => (value === "" ? "Say until when" : undefined) },
    });
    expect([w.its().save, w.its().back]).toEqual([null, null]);
    type(w, "from", "c");
    type(w, "to", "");
    w.its().text("to").onLeave?.();
    expect([w.calls.length, w.its().text("to").wrong]).toEqual([0, "Say until when"]);
    // The key closes the dialog
    expect(w.its().text("from").onEscape).toBeUndefined();
    w.its().save?.();
    expect(w.calls).toHaveLength(0);
    type(w, "to", "d");
    w.its().toggle("isPacked").onToggle?.(true);
    expect(w.calls).toHaveLength(0);
    w.its().text("to").onEnter?.();
    expect(w.inputs()).toEqual([{ id: "1", from: "c", to: "d", isPacked: true }]);
    expect([w.its().save, w.is(), w.row().from]).toEqual([null, "saving", "c"]);
    await call(w).no("VALIDATION", {
      issues: [
        { path: ["to"], message: "Too late" },
        { path: ["to"], message: "Never the second one" },
        { path: [], message: "x" },
      ],
    });
    expect([w.its().text("to").wrong, w.its().text("from").wrong]).toEqual(["Too late", undefined]);
    expect([w.its().toggle("isPacked").on, w.row().isPacked]).toEqual([true, false]);
    w.its().save?.();
    await call(w).no("INTERNAL");
    expect(w.its().wrong).toBe("INTERNAL");
    w.its().save?.();
    expect(w.its().wrong).toBeUndefined();
    await call(w).ok();
    expect([saved, w.edits.size(), w.its().save]).toEqual([["1"], 0, null]);
    type(w, "from", "q");
    w.its().back?.();
    expect([w.its().text("from").value, w.edits.size()]).toEqual(["c", 0]);
  });

  it("keeps a refused choice as well", async () => {
    const w = together();
    w.its().choice("size").onChoose?.("l");
    w.its().save?.();
    await call(w).no("VALIDATION", issue(["size"], "None left"));
    const { value, wrong } = w.its().choice("size");
    expect([value, wrong, w.row().size]).toEqual(["l", "None left", "s"]);
  });

  it("forgets a no that is an answer with the next letter, and a late one for something older says nothing", async () => {
    const w = together({ key: "data", refused: () => "taken" });
    enter(w, "name", "Ben");
    expect(w.its().save).toBeNull();
    await call(w).answer({ error: "name_taken" });
    expect([w.its().wrong, w.its().text("name").value, w.row().name]).toEqual([
      "taken",
      "Ben",
      "Ada",
    ]);
    type(w, "name", "Benn");
    expect(w.its().wrong).toBeUndefined();
    type(w, "name", "Ben");
    w.its().save?.();
    type(w, "name", "Bea");
    await call(w).answer({ error: "name_taken" });
    expect([w.its().wrong, w.its().text("name").value]).toEqual([undefined, "Bea"]);
    expect(w.its().save).not.toBeNull();
  });

  it("isn't done for whoever types on while it's on its way", async () => {
    const saved: unknown[] = [];
    const w = together({ onSaved: (answer) => saved.push((answer as EditedRow).name) });
    type(w, "name", "Ada L");
    w.its().save?.();
    type(w, "name", "Ada Love");
    await call(w).ok();
    expect([saved, w.row().name, w.its().text("name").value]).toEqual([[], "Ada L", "Ada Love"]);
    w.its().save?.();
    await call(w).ok();
    expect([saved, w.its().back]).toEqual([["Ada Love"], null]);
  });

  it("judges two values that mean something together", () => {
    const w = together({
      check: {
        to: (to, { from }) => (String(to) < String(from) ? "That's before it begins" : undefined),
      },
    });
    type(w, "from", "2027-03-12");
    type(w, "to", "2027-03-10");
    w.its().text("to").onLeave?.();
    expect(w.its().text("to").wrong).toBe("That's before it begins");
    type(w, "from", "2027-03-09");
    expect(w.its().text("to").wrong).toBeUndefined();
    w.its().save?.();
    expect(w.inputs()).toEqual([{ id: "1", from: "2027-03-09", to: "2027-03-10" }]);
  });

  it("has nothing to save of a field that is back where the server is", () => {
    const w = pretend({ saves: "together" });
    type(w, "name", "Adam");
    expect(w.its().save).not.toBeNull();
    type(w, "name", "Ada");
    expect(w.its().save).toBeNull();
    w.its().toggle("isPacked").onToggle?.(true);
    w.its().save?.();
    expect(w.inputs()).toEqual([{ id: "1", isPacked: true }]);
    expect(w.its().text("name").value).toBe("Ada");
  });

  it("keeps a sentence of the server's while another field changes", async () => {
    const w = together();
    type(w, "name", "Ben");
    type(w, "from", "c");
    w.its().save?.();
    await call(w).no("VALIDATION", issue(["name"], "Taken"));
    type(w, "from", "d");
    expect(w.its().text("name").wrong).toBe("Taken");
    type(w, "name", "Benn");
    expect(w.its().text("name").wrong).toBeUndefined();
  });

  it("says nothing more of an older no while it goes once more", async () => {
    const w = together();
    w.its().text("to");
    enter(w, "name", "Ben");
    const issues = [
      { path: ["name"], message: "Taken" },
      { path: ["to"], message: "Say until when" },
    ];
    await call(w).no("VALIDATION", { issues });
    const words = () => ["name", "to"].map((field) => w.its().text(field).wrong);
    expect(words()).toEqual(["Taken", "Say until when"]);
    w.its().save?.();
    expect(words()).toEqual([undefined, undefined]);
    await call(w).ok();
    expect([words(), w.is()]).toEqual([[undefined, undefined], "saved"]);
  });

  it("goes as it was pressed, though what somebody types after that would make it wrong", () => {
    const w = together({
      check: { to: (to, { from }) => (String(to) < String(from) ? "Too early" : undefined) },
    });
    w.drop();
    enter(w, "to", "c");
    type(w, "from", "d");
    w.connect();
    expect(w.inputs()).toEqual([{ id: "1", to: "c" }]);
  });

  it("says by itself what is wrong with a field that the page has no input for", async () => {
    const w = together({ check: { size: () => "Choose a size" } });
    type(w, "name", "Ben");
    w.its().save?.();
    await call(w).no("VALIDATION", issue(["id"], "No such row"));
    expect([w.its().wrong, w.its().text("name").wrong]).toEqual(["No such row", undefined]);
    // A field that is there says it itself, though nobody has touched it
    w.its().text("to");
    w.its().save?.();
    await call(w).no("VALIDATION", issue(["to"], "Say until when"));
    expect([w.its().wrong, w.its().text("to").wrong]).toEqual([undefined, "Say until when"]);
  });

  it("finds each of its fields in the key", async () => {
    const w = together({ key: "data" });
    type(w, "name", "");
    w.its().number("seats").onType?.("12");
    w.its().save?.();
    expect(w.inputs()).toEqual([{ id: "1", data: { name: "", seats: 12 } }]);
    const issues = [
      { path: ["data", "seats"], message: "Nine at most" },
      { path: ["data", "name"], message: "Give it a name" },
    ];
    await call(w).no("VALIDATION", { issues });
    expect([w.its().text("name").wrong, w.its().number("seats").wrong, w.its().wrong]).toEqual([
      "Give it a name",
      "Nine at most",
      undefined,
    ]);
  });

  it("says what's wrong with all of it until somebody changes something, takes it back or goes", async () => {
    const w = together();
    const refused = async (): Promise<void> => {
      type(w, "name", "Ben");
      w.its().save?.();
      await call(w).no("CONFLICT", undefined, "Not now");
      expect(w.its().wrong).toBe("Not now");
    };
    await refused();
    type(w, "name", "Bo");
    expect(w.its().wrong).toBeUndefined();
    await refused();
    w.its().back?.();
    expect([w.its().wrong, w.edits.size()]).toEqual([undefined, 0]);
    await refused();
    w.leave();
    w.comeBack();
    expect([w.its().wrong, w.edits.size()]).toEqual([undefined, 0]);
  });

  it("has no pause, so check says nothing until somebody leaves a long text", async () => {
    const w = together({ check: { note: () => "Too long" } });
    w.its().long("note").onType?.("x");
    await pass(1000);
    expect([w.its().long("note").wrong, vi.getTimerCount()]).toEqual([undefined, 0]);
    w.its().long("note").onLeave?.();
    expect(w.its().long("note").wrong).toBe("Too long");
  });

  it("goes when the line is back, as it was when Save was pressed, also once the page has gone", async () => {
    const w = together();
    w.drop();
    type(w, "from", "c");
    w.its().save?.();
    expect([w.is(), w.its().save]).toEqual(["waiting", null]);
    type(w, "to", "never saved");
    w.leave();
    w.connect();
    expect(w.inputs()).toEqual([{ id: "1", from: "c" }]);
    await call(w).ok();
    expect([w.edits.size(), w.listens()]).toEqual([0, 0]);
  });

  it("takes Save once more for what is typed on while the older waits for the line", async () => {
    const w = together();
    w.drop();
    enter(w, "from", "c");
    type(w, "from", "cc");
    // Typed and taken away again in another field: the rest still waits
    type(w, "to", "bb");
    type(w, "to", "b");
    w.its().text("to").onLeave?.();
    expect(w.is()).toBe("waiting");
    w.its().save?.();
    w.connect();
    expect(w.inputs()).toEqual([{ id: "1", from: "cc" }]);
  });

  it("sends nothing of what is taken back while it waits for the line", () => {
    const w = together();
    w.drop();
    enter(w, "from", "c");
    w.its().back?.();
    expect([w.is(), w.its().text("from").value]).toEqual([null, "a"]);
    w.connect();
    expect([w.calls.length, w.edits.size()]).toEqual([0, 0]);
  });

  it("sends once more what was pressed, and not a letter after it, when the answer got lost", async () => {
    const w = together();
    w.its().number("seats").onType?.("5");
    w.its().save?.();
    w.its().number("seats").onType?.("5x");
    w.drop();
    await call(w).lost();
    w.connect();
    expect(w.inputs()).toEqual([
      { id: "1", seats: 5 },
      { id: "1", seats: 5 },
    ]);
  });

  it("says nothing of a refusal at a field that somebody has taken back meanwhile", async () => {
    const w = together();
    type(w, "to", "d");
    w.its().save?.();
    // On its way, it can't be taken back. What is typed after it can
    expect(w.its().back).toBeNull();
    type(w, "to", "dd");
    type(w, "from", "c");
    w.its().back?.();
    expect([w.its().text("to").value, w.its().text("from").value]).toEqual(["d", "a"]);
    type(w, "to", "e");
    await call(w).no("VALIDATION", issue(["to"], "Too late"));
    expect([w.its().text("to").wrong, w.its().wrong]).toEqual([undefined, undefined]);
  });
});

describe("something new", () => {
  const blank = { id: "9", name: "", isPacked: false };

  it("goes as a whole row, and never twice by itself after an answer got lost", async () => {
    const saved: unknown[] = [];
    const w = pretend({
      saves: "new",
      onSaved: (answer) => saved.push((answer as EditedRow).id),
      check: { name: (value) => (value === "" ? "Give it a name" : undefined) },
    });
    const its = () => w.its(blank);
    its().text("name").onLeave?.();
    expect(its().text("name").wrong).toBeUndefined();
    its().save?.();
    expect([its().text("name").wrong, w.calls.length]).toEqual(["Give it a name", 0]);
    type(w, "name", "Tent", blank);
    expect(its().text("name").wrong).toBeUndefined();
    its().save?.();
    expect(w.inputs()).toEqual([{ id: "9", name: "Tent", isPacked: false }]);
    w.drop();
    await call(w).lost();
    expect([its().wrong, its().text("name").value, its().is]).toEqual(["No answer", "Tent", null]);
    w.connect();
    expect(w.calls).toHaveLength(1);
    its().save?.();
    // With the same id, so a method that keeps it can't make two
    expect(call(w).input).toEqual(w.inputs()[0]);
    await call(w).ok();
    expect([saved, w.edits.size()]).toEqual([["9"], 0]);
  });

  it.each(["new", "together"] as const)(
    "goes once when somebody presses twice (%s)",
    async (saves) => {
      const w = pretend({ saves });
      const its = () => w.its(saves === "new" ? blank : ADA);
      its().text("name").onType?.("Tent");
      const { save } = its();
      save?.();
      save?.();
      expect(its().save).toBeNull();
      await call(w).ok();
      await quiet();
      expect(w.calls).toHaveLength(1);
    },
  );

  it("is there once it's saved, whatever somebody has typed on", async () => {
    const made: unknown[] = [];
    const w = pretend({ saves: "new", onSaved: (answer) => made.push((answer as EditedRow).id) });
    type(w, "name", "Tent", blank);
    w.its(blank).save?.();
    type(w, "name", "Tents", blank);
    await call(w).ok();
    expect(made).toEqual(["9"]);
  });

  it("puts all of it into the key, and its id beside it", () => {
    const w = pretend({ saves: "new", key: "data" });
    type(w, "name", "Tent", blank);
    w.its(blank).save?.();
    expect(w.inputs()).toEqual([{ id: "9", data: { name: "Tent", isPacked: false } }]);
  });

  it("goes with its words when the line is back, though the page has gone, and by itself when it never left", async () => {
    const opened: unknown[] = [];
    const w = pretend({ saves: "new", onSaved: (answer) => opened.push(answer) });
    w.drop();
    enter(w, "name", "Tent", blank);
    w.leave();
    w.connect();
    expect(w.inputs()).toEqual([{ ...blank, name: "Tent" }]);
    await call(w).unsent();
    w.connect();
    expect(w.calls).toHaveLength(2);
    await call(w).ok();
    // Whoever has left the form is somewhere else by now, and stays there
    expect([opened, w.edits.size()]).toEqual([[], 0]);
  });

  it("isn't made when somebody takes it back while it waits for the line", () => {
    const w = pretend({ saves: "new" });
    w.drop();
    enter(w, "name", "Tent", blank);
    w.its(blank).back?.();
    w.connect();
    expect(w.calls).toHaveLength(0);
  });

  it("says what is wrong with a field that the page has no input for", () => {
    const w = pretend({ saves: "new", check: { place: () => "Choose a place" } });
    type(w, "name", "Tent", blank);
    w.its(blank).save?.();
    expect([w.its(blank).wrong, w.calls.length]).toEqual(["Choose a place", 0]);
  });

  it("asks check about a field that its row doesn't have, too", () => {
    const asked: unknown[] = [];
    const w = pretend({
      saves: "new",
      check: {
        name(name) {
          asked.push(name);
          return typeof name === "string" && name.trim() !== "" ? undefined : "Give it a name";
        },
      },
    });
    const its = () => w.its({ id: "9" });
    expect(its().text("name").value).toBe("");
    its().save?.();
    expect([asked, its().text("name").wrong, w.calls.length]).toEqual([
      [undefined],
      "Give it a name",
      0,
    ]);
  });
});

describe("the page goes", () => {
  it("and what is typed goes to the server, and what it refused before doesn't", async () => {
    const w = pretend();
    type(w, "name", "X");
    w.leave();
    expect(w.inputs()).toEqual([{ id: "1", name: "X" }]);
    await call(w).ok();
    expect([w.edits.size(), w.listens(), vi.getTimerCount()]).toEqual([0, 0, 0]);

    const v = pretend();
    enter(v, "name", "X");
    await call(v).no("CONFLICT");
    v.leave();
    expect([v.calls.length, v.edits.size(), v.listens()]).toEqual([1, 0, 0]);
  });

  it("while there's no line, and it goes when that is back", async () => {
    const w = pretend();
    w.drop();
    type(w, "name", "X");
    w.leave();
    expect([w.calls.length, w.listens()]).toEqual([0, 1]);
    w.connect();
    expect(w.calls).toHaveLength(1);
    await call(w).ok();
    expect([w.edits.size(), w.listens()]).toEqual([0, 0]);
  });

  it.each(["with", "without"])(
    "%s a line, and nobody knows whether the server has what got no answer in time",
    async (line) => {
      const w = pretend();
      const packed = () => w.its().toggle("isPacked");
      packed().onToggle?.(true);
      w.stored.set("1", { ...ADA, isPacked: true });
      await call(w).no("TIMEOUT");
      expect(packed().on).toBe(false);
      if (line === "without") {
        w.drop();
      }
      w.leave();
      w.drop();
      const leave = w.comeBack();
      packed().onToggle?.(true);
      packed().onToggle?.(false);
      w.connect();
      await quiet();
      await call(w).ok();
      expect(w.stored.get("1")?.isPacked).toBe(false);
      await quiet();
      leave();
      // Known again, it's forgotten
      expect(w.edits.size()).toBe(0);
    },
  );

  it("without what is no number, or what check has a word against, but with what was entered before", async () => {
    const w = pretend({ check: { name: (name) => (name === "" ? "Give it a name" : undefined) } });
    w.its().number("seats").onType?.("5x");
    type(w, "name", "");
    w.leave();
    expect([w.calls.length, w.edits.size()]).toEqual([0, 0]);

    const v = pretend();
    v.its().number("seats").onType?.("5");
    v.its().number("seats").onEnter?.();
    v.its().number("seats").onType?.("5x");
    v.leave();
    await call(v).no("CONFLICT", undefined, "Not five");
    v.comeBack();
    const { value, wrong } = v.its().number("seats");
    expect([value, wrong]).toEqual(["5", "Not five"]);
  });

  it("in the middle of a long text, and nobody waits for the pause", () => {
    const w = pretend();
    w.its().long("note").onType?.("One");
    w.leave();
    expect([w.inputs(), vi.getTimerCount()]).toEqual([[{ id: "1", note: "One" }], 0]);
  });

  it("and finds what the server refused after that when it comes back, with the server's words", async () => {
    const w = pretend();
    w.put({ ...ADA, id: "2" });
    type(w, "name", "Ben");
    w.leave();
    await call(w).no("VALIDATION", issue(["name"], "That name is taken"));
    expect(w.listens()).toBe(0);
    // Another page of the same rows, which doesn't show this one: it goes on its way
    const leaveOther = w.comeBack();
    w.its(w.row("2")).toggle("isPacked").onToggle?.(true);
    await call(w).ok();
    expect(w.is()).toBe("saved");
    leaveOther();
    const leaveAgain = w.comeBack();
    expect([w.its().text("name").value, w.its().text("name").wrong]).toEqual([
      "Ben",
      "That name is taken",
    ]);
    // Seen now, so it goes with the page
    leaveAgain();
    expect([w.calls.length, w.edits.size()]).toEqual([2, 0]);
  });

  it("once for each listener, and only the last one counts", () => {
    const w = pretend();
    const second = w.comeBack();
    type(w, "name", "X");
    w.leave();
    w.leave();
    expect(w.calls).toHaveLength(0);
    second();
    expect(w.calls).toHaveLength(1);
  });

  it("fifty times, and leaves nothing behind", async () => {
    const w = pretend();
    w.leave();
    for (let time = 0; time < 50; time += 1) {
      const leave = w.comeBack();
      w.its().toggle("isPacked").onToggle?.(!w.its().toggle("isPacked").on);
      await call(w).ok();
      leave();
    }
    expect([w.listens(), w.edits.size(), vi.getTimerCount()]).toEqual([0, 0, 0]);
  });
});

// React does the first at once in development (`<StrictMode>`), and a component that is given the same object doesn't look again.
describe("a page that comes back", () => {
  const blank = { id: "9", name: "", seats: 0 };
  const needed = { name: (name: unknown) => (name === "" ? "Give it a name" : undefined) };
  const words = issue(["name"], "Give it a name");

  it.each(["check", "the server"])(
    "still has the inputs that it had, for what %s says about an untouched row",
    async (who) => {
      const w = pretend({ saves: "new", ...(who === "check" && { check: needed }) });
      const { save } = w.its(blank);
      w.its(blank).text("name");
      w.its(blank).number("seats");
      w.leave();
      w.comeBack();
      // It draws none of its inputs again before that
      const its = w.its(blank);
      (who === "check" ? its.save : save)?.();
      if (who === "the server") {
        await call(w).no("VALIDATION", words);
      }
      expect([w.its(blank).text("name").wrong, w.its(blank).wrong]).toEqual([
        "Give it a name",
        undefined,
      ]);
    },
  );

  it("draws its untouched rows anew, so everybody says once more which inputs they have", () => {
    const w = pretend();
    const its = w.its(ADA);
    expect(w.its(ADA)).toBe(its);
    w.leave();
    w.comeBack();
    expect(w.its(ADA)).not.toBe(its);
    expect(w.its(ADA)).toBe(w.its(ADA));
  });

  it("as another one with other inputs says by itself what is wrong with a field that only the last one had", async () => {
    const w = pretend({ saves: "new", check: needed });
    w.its(blank).text("name");
    w.leave();
    w.comeBack();
    w.its(blank).number("seats").onType?.("2");
    w.its(blank).save?.();
    expect(w.its(blank).wrong).toBe("Give it a name");
  });

  it("finds the words for all of the form, when the server said them about another field once it had gone", async () => {
    const w = pretend({ saves: "new" });
    w.its(blank).text("name");
    w.its(blank).number("seats").onType?.("2");
    w.its(blank).save?.();
    w.leave();
    await call(w).no("VALIDATION", words);
    w.comeBack();
    expect(w.its(blank).wrong).toBe("Give it a name");
  });
});

// An app may keep the inputs of its first drawing, in a clean-up function for example, or the row that they were made for. And
// a page isn't always drawn again before the next key.
describe("an older drawing", () => {
  const sent = (w: World, field = "name"): unknown[] => w.inputs().map((input) => input[field]);

  /** What an app may still have from its first drawing, and what it does with that. */
  const WAYS: readonly [string, (w: World, first: AnyRowEdits) => void][] = [
    ["`save` of its inputs", (_w, first) => first.save?.()],
    ["`save` of its row", (w) => w.its(ADA).save?.()],
    ["Enter", (_w, first) => first.text("name").onEnter?.()],
    ["leaving", (_w, first) => first.text("name").onLeave?.()],
  ];

  it.each(WAYS)("sends the first text, once I had saved another one, by %s", async (_, act) => {
    const w = pretend();
    const first = w.its();
    enter(w, "name", "Bea");
    await call(w).ok();
    await quiet();
    type(w, "name", "Ada");
    w.its();
    act(w, first);
    await quiet();
    expect(sent(w)).toEqual(["Bea", "Ada"]);
  });

  it.each(WAYS)("sends it once somebody else had written another one, by %s", (_, act) => {
    const w = pretend();
    const first = w.its();
    w.put({ ...ADA, name: "Cid" });
    type(w, "name", "Ada");
    w.its();
    act(w, first);
    expect(sent(w)).toEqual(["Ada"]);
  });

  it.each(WAYS.slice(0, 3))("sends it with a whole form, by %s", (_, act) => {
    const w = pretend({ saves: "together" });
    const first = w.its();
    w.put({ ...ADA, name: "Cid" });
    type(w, "name", "Ada");
    w.its();
    act(w, first);
    expect(w.inputs()).toEqual([{ id: "1", name: "Ada" }]);
  });

  it("takes a switch back and forth through its first input", async () => {
    const w = pretend();
    const first = w.its();
    for (const on of [true, false, true]) {
      first.toggle("isPacked").onToggle?.(on);
      await call(w).ok();
      await quiet();
      expect(w.its().toggle("isPacked").on).toBe(on);
    }
    expect(sent(w, "isPacked")).toEqual([true, false, true]);
  });

  it.each(WAYS.slice(0, 1).concat(WAYS.slice(2)))(
    "sends what somebody typed over the newer one of two parts, by %s",
    (_, act) => {
      // A list that was loaded once, say, beside the thing itself
      const list = { ...ADA };
      const w = pretend();
      w.put({ ...ADA, name: "Cid" });
      const newer = w.its();
      type(w, "name", "Ada");
      w.its();
      w.its(list);
      act(w, newer);
      expect(sent(w)).toEqual(["Ada"]);
    },
  );

  it("sends a choice that was taken back a moment ago, before the page is drawn again", async () => {
    const w = pretend();
    w.its().choice("seats").onChoose?.(3);
    await call(w).ok();
    w.its().choice("seats").onChoose?.(4);
    const drawn = w.its();
    drawn.choice("seats").onChoose?.(3);
    await pass();
    drawn.choice("seats").onChoose?.(4);
    await quiet();
    expect(sent(w, "seats")).toEqual([3, 4]);
  });

  it("hears that a text is emptied, though the row of the page was empty before that was saved", async () => {
    const w = pretend();
    const note = w.its().long("note");
    note.onType?.("Two pegs");
    await pass(1000);
    await call(w).ok();
    // "Two pegs" stands on the screen until the page is drawn again
    note.onType?.("");
    await pass(1000);
    expect(sent(w, "note")).toEqual(["Two pegs", ""]);
  });

  it("holds a text that is what the server has, when somebody typed it over one that was taken back", () => {
    const w = pretend();
    const name = w.its().text("name");
    name.onType?.("Bea");
    w.its().text("name").onEscape?.();
    // "Bea" stands on the screen until the page is drawn again
    name.onType?.("Ada");
    w.put({ ...ADA, name: "Cid" });
    expect(w.its().text("name").value).toBe("Ada");
  });

  it("sends a refused text once more, though the page wasn't drawn since", async () => {
    const w = pretend();
    enter(w, "name", "Bea");
    const drawn = w.its();
    await call(w).no("CONFLICT");
    drawn.save?.();
    await quiet();
    expect(sent(w)).toEqual(["Bea", "Bea"]);
  });

  it("doesn't take my refused text for the server's, though I still have the inputs that showed it", async () => {
    const w = pretend();
    enter(w, "name", "Bea");
    const mine = w.its();
    await call(w).no("CONFLICT");
    // The row from before is there again, and nothing is kept of all this
    w.its().text("name").onEscape?.();
    await quiet();
    expect([w.row(), w.edits.size()]).toEqual([ADA, 0]);
    type(w, "name", "Bea");
    mine.text("name").onEnter?.();
    expect(sent(w)).toEqual(["Bea", "Bea"]);
  });

  it("knows nothing from a row that still shows what somebody else pressed", async () => {
    const w = pretend();
    w.its().toggle("isPacked").onToggle?.(true);
    const drawn = w.its();
    w.signIn("bo");
    // Bo sees it on, until the page is drawn again
    drawn.toggle("isPacked").onToggle?.(false);
    drawn.toggle("isPacked").onToggle?.(true);
    await call(w).no("CONFLICT");
    await quiet();
    expect(sent(w, "isPacked")).toEqual([true, false, true]);
  });

  describe("once another control of the page was refused, and the row from before is there again", () => {
    const shown = { ...ADA, name: "Zed", size: "m" };
    /** A page that has seen `shown` for a moment, while somebody typed in another field. */
    const page = (): World => {
      const w = pretend();
      type(w, "seats", "3");
      w.its(shown);
      return w;
    };

    it("sends the text that it had shown", () => {
      const w = page();
      enter(w, "name", "Zed", ADA);
      expect(sent(w)).toEqual(["Zed"]);
    });

    it("sends it when the page goes right after the last letter", () => {
      const w = page();
      type(w, "name", "Zed", ADA);
      w.leave();
      expect(sent(w)).toContain("Zed");
    });

    it("sends the choice that it had shown", () => {
      const w = page();
      w.its(ADA).choice("size").onChoose?.("m");
      expect(sent(w, "size")).toEqual(["m"]);
    });
  });

  it("leaves nothing behind for a field that nobody touched", async () => {
    const w = pretend();
    w.its();
    w.put({ ...ADA, name: "Cid" });
    type(w, "note", "x");
    w.its(ADA);
    w.its().long("note").onEscape?.();
    await quiet();
    expect([w.edits.size(), w.calls.length]).toEqual([0, 0]);
  });

  it("starts a new form from its blank row, also when that was saved before", async () => {
    const w = pretend({ saves: "new" });
    const blank = { id: "9", name: "" };
    type(w, "name", "Tent", blank);
    w.its(blank).save?.();
    await call(w).ok();
    expect(w.its(blank).text("name").value).toBe("");
    w.its(blank).save?.();
    expect(w.inputs()).toEqual([{ id: "9", name: "Tent" }, blank]);
  });
});

describe("another person", () => {
  it("sees nothing of what somebody typed, and nothing goes out as them", async () => {
    const w = pretend();
    type(w, "name", "X");
    w.its().toggle("isPacked").onToggle?.(true);
    w.drop();
    w.signIn("bo");
    expect([w.its().text("name").value, w.edits.size(), w.is()]).toEqual(["Ada", 0, null]);
    // The answer comes late, for a call that was ada's
    await call(w).no("VALIDATION", issue(["isPacked"], "Not yours"));
    expect([w.its().toggle("isPacked").wrong, w.edits.size(), w.calls.length]).toEqual([
      undefined,
      0,
      1,
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("isn't told that somebody else's changes are saved", async () => {
    const w = pretend();
    enter(w, "name", "X");
    await call(w).ok();
    await quiet();
    expect(w.is()).toBe("saved");
    const its = w.its();
    w.signIn("bo");
    expect([w.is(), w.its().is, w.heard.at(-1)]).toEqual([null, null, "null"]);
    expect(w.its()).not.toBe(its);
  });

  it("isn't told either of what was saved once the page had gone", async () => {
    const w = pretend();
    type(w, "name", "X");
    w.leave();
    await call(w).ok();
    w.signIn("bo");
    w.comeBack();
    expect([w.is(), w.its().is]).toEqual([null, null]);
  });

  it("sees nothing of what waits for a pause or a quiet moment, and no timer of it is left", async () => {
    const w = pretend();
    w.its().toggle("isPacked").onToggle?.(true);
    await call(w).ok();
    w.its().toggle("isPacked").onToggle?.(false);
    w.its().long("note").onType?.("Ada's");
    expect(w.showing()).toBe(1);
    w.signIn("bo");
    expect([w.row().isPacked, w.edits.size(), vi.getTimerCount()]).toEqual([true, 0, 0]);
    expect(w.showing()).toBe(0);
    await pass(1000);
    expect(w.calls).toHaveLength(1);
  });

  it("keeps their own words in a row that was somebody else's a moment ago", async () => {
    const w = pretend();
    const press = (isPacked: boolean) => {
      w.its().toggle("isPacked").onToggle?.(isPacked);
    };
    press(true);
    await call(w).ok();
    press(false);
    press(true);
    w.signIn("bo");
    type(w, "name", "Bo");
    await pass();
    expect(w.its().text("name").value).toBe("Bo");
  });

  it("is taken nowhere by an answer to somebody else", async () => {
    const onSaved = vi.fn();
    const refused = vi.fn();
    const w = pretend({ saves: "together", onSaved, refused });
    enter(w, "name", "Ben");
    w.signIn("bo");
    await call(w).ok();
    expect([onSaved.mock.calls.length, refused.mock.calls.length, w.is()]).toEqual([0, 0, null]);
  });

  it("finds nothing of a refusal that came after the page had gone", async () => {
    const w = pretend();
    const row = w.row();
    type(w, "name", "Ben", row);
    w.leave();
    await call(w).no("CONFLICT", undefined, "taken");
    // Nobody listens, so nobody hears of it
    w.signIn("bo");
    const { value, wrong } = w.its(row).text("name");
    expect([value, wrong, w.edits.size()]).toEqual(["Ada", undefined, 0]);
  });

  it("gets no sentence of a form that somebody else has sent", async () => {
    const w = pretend({ saves: "together" });
    enter(w, "name", "Ben");
    w.signIn("bo");
    await call(w).no("VALIDATION", issue(["name"], "Taken"));
    expect([w.edits.size(), w.its().text("name").wrong]).toEqual([0, undefined]);
  });
});

// A new token may be the same one's, or somebody else's. Nobody knows before the server has said hello to it.
describe("new credentials", () => {
  /** What a page that has a row of its own shows of it. */
  const shown = (w: World, row: EditedRow = ADA): readonly unknown[] => {
    const its = w.its(row);
    const seats = its.number("seats");
    return [
      its.text("name").value,
      [seats.value, seats.wrong],
      its.toggle("isPacked").on,
      [its.is, its.wrong, its.save === null, its.back === null],
      w.is(),
    ];
  };
  const untouched = ["Ada", ["2", undefined], false, [null, undefined, true, true], null];

  it("hide all of what somebody did until their hello says that they are still here", async () => {
    const w = pretend();
    w.its(ADA).toggle("isPacked").onToggle?.(true);
    await call(w).ok();
    w.its(ADA).number("seats").onType?.("x");
    w.its(ADA).number("seats").onLeave?.();
    type(w, "name", "Ada L", ADA);
    const before = shown(w);
    expect(before).not.toEqual(untouched);
    const its = w.its(ADA);
    w.setAuth();
    expect(shown(w)).toEqual(untouched);
    expect([w.its(ADA) === its, w.heard.at(-1), w.showing(), vi.getTimerCount()]).toEqual([
      false,
      "null",
      0,
      0,
    ]);
    w.connect();
    expect(shown(w)).toEqual(before);
    w.its(ADA).text("name").onEnter?.();
    expect(call(w).input).toEqual({ id: "1", name: "Ada L" });
  });

  it("hide that something is saved, too, and for whoever comes next it never was", async () => {
    const w = pretend();
    enter(w, "name", "Ben", ADA);
    await call(w).ok();
    await quiet();
    const its = w.its(ADA);
    w.setAuth();
    expect([w.is(), w.its(ADA).is, w.its(ADA) === its, w.heard.at(-1)]).toEqual([
      null,
      null,
      false,
      "null",
    ]);
    w.connect();
    expect([w.is(), w.its(ADA).is, w.heard.at(-1)]).toEqual(["saved", "saved", "saved"]);
    w.setAuth();
    w.signIn("bo");
    expect([w.is(), w.its(ADA).is]).toEqual([null, null]);
  });

  it("leave whoever comes next what they type before their hello, and nothing of the last one's", async () => {
    const w = pretend();
    w.drop();
    enter(w, "name", "Ada's");
    type(w, "note", "Ada's");
    w.setAuth();
    type(w, "name", "Bo's");
    expect([w.its().text("name").value, w.its().text("note").value]).toEqual(["Bo's", ""]);
    w.its().text("size").onType?.("m");
    w.its().text("size").onEnter?.();
    expect(w.is()).toBe("waiting");
    w.signIn("bo");
    expect(w.inputs()).toEqual([{ id: "1", size: "m" }]);
    expect([w.its().text("name").value, w.its().text("note").value]).toEqual(["Bo's", ""]);
    w.its().text("name").onEnter?.();
    expect(call(w).input).toEqual({ id: "1", name: "Bo's" });
    expect(w.edits.size()).toBe(1);
  });

  it("drop what somebody typed before any hello, when they are replaced once more", () => {
    const w = pretend();
    w.setAuth();
    type(w, "name", "Whose?");
    expect(w.its().text("name").value).toBe("Whose?");
    w.setAuth();
    expect([w.its().text("name").value, w.edits.size(), w.is()]).toEqual(["Ada", 0, null]);
    w.connect();
    expect([w.its().text("name").value, w.calls.length]).toEqual(["Ada", 0]);
  });

  it("leave the same one what they typed before and since, and all that they were done with goes", async () => {
    const w = pretend();
    w.drop();
    enter(w, "name", "Ada L");
    w.its().toggle("isPacked").onToggle?.(true);
    type(w, "size", "m");
    type(w, "note", "Mine");
    w.setAuth();
    type(w, "name", "Ada Lo");
    w.its().number("seats").onType?.("3");
    w.its().number("seats").onEnter?.();
    type(w, "note", "x");
    w.its().text("note").onEscape?.();
    w.connect();
    const its = w.its();
    expect(["name", "size", "note"].map((field) => its.text(field).value)).toEqual([
      "Ada Lo",
      "m",
      "Mine",
    ]);
    expect([its.toggle("isPacked").on, its.number("seats").value]).toEqual([true, "3"]);
    // Taken down as it stood when they were done with it
    expect(w.inputs()).toEqual([
      { id: "1", name: "Ada L" },
      { id: "1", isPacked: true },
      { id: "1", seats: 3 },
    ]);
    expect(vi.getTimerCount()).toBe(0);
    await call(w, 0).ok();
    expect(w.its().text("name").value).toBe("Ada Lo");
    w.its().text("name").onLeave?.();
    expect(call(w).input).toEqual({ id: "1", name: "Ada Lo" });
  });

  it("leave the same one one form of both, and Save sends all of it at once", async () => {
    const w = pretend({ saves: "together" });
    w.drop();
    type(w, "name", "Ben");
    w.its().number("seats").onType?.("3");
    w.its().save?.();
    type(w, "size", "m");
    w.setAuth();
    enter(w, "name", "Benno");
    expect(w.is()).toBe("waiting");
    w.connect();
    expect(w.inputs()).toEqual([{ id: "1", name: "Benno", seats: 3 }]);
    await call(w).ok();
    // Nobody had pressed Save for that one
    expect([w.its().text("size").value, w.its().save === null]).toEqual(["m", false]);
  });

  it("hold a form back that both together make wrong, and say so", () => {
    const w = pretend({
      saves: "together",
      check: { to: (to, { from }) => (String(to) < String(from) ? "Too early" : undefined) },
    });
    w.its().text("to");
    w.drop();
    enter(w, "to", "c");
    w.setAuth();
    enter(w, "from", "d");
    w.connect();
    expect([w.calls.length, w.its().text("to").wrong, w.is()]).toEqual([0, "Too early", null]);
    enter(w, "from", "b");
    expect(w.inputs()).toEqual([{ id: "1", to: "c", from: "b" }]);
  });

  it("take a word of the page's away that isn't so any more with what they have typed since", () => {
    const w = pretend({
      saves: "together",
      check: { to: (to, { from }) => (String(to) < String(from) ? "Too early" : undefined) },
    });
    type(w, "to", "0");
    w.its().text("to").onLeave?.();
    expect(w.its().text("to").wrong).toBe("Too early");
    w.setAuth();
    type(w, "from", "/");
    w.connect();
    expect(w.its().text("to").wrong).toBeUndefined();
  });

  it("leave a new form what it said meanwhile, and what became of its call", async () => {
    const blank = { id: "9", name: "", seats: 0 };
    const w = pretend({
      saves: "new",
      check: { place: (_, { seats }) => (seats === 5 ? "Choose a place" : undefined) },
    });
    const its = () => w.its(blank);
    type(w, "name", "Tent", blank);
    its().save?.();
    w.setAuth();
    await call(w).lost();
    expect([its().text("name").value, its().wrong]).toEqual(["", undefined]);
    w.connect();
    // It may be there, so it doesn't go again by itself
    expect([its().text("name").value, its().wrong, w.calls.length]).toEqual([
      "Tent",
      "No answer",
      1,
    ]);
    w.setAuth();
    its().number("seats").onType?.("5");
    its().save?.();
    expect(its().wrong).toBe("Choose a place");
    w.connect();
    expect([its().text("name").value, its().wrong]).toEqual(["Tent", "Choose a place"]);
    its().number("seats").onType?.("2");
    its().save?.();
    expect(call(w).input).toEqual({ id: "9", name: "Tent", seats: 2 });
  });

  it("let go what check had held back, once it's right with what they have typed since", () => {
    const w = pretend({
      check: { to: (to, { from }) => (String(to) < String(from) ? "Too early" : undefined) },
    });
    enter(w, "to", "0");
    expect(w.its().text("to").wrong).toBe("Too early");
    w.setAuth();
    type(w, "from", "/");
    w.connect();
    expect([w.its().text("to").wrong, w.inputs()]).toEqual([undefined, [{ id: "1", to: "0" }]]);
  });

  it.each(["connect", "signIn"] as const)(
    "end the calls of the last ones: they go again for the same one, and never for the next (%s)",
    async (comes) => {
      const w = pretend();
      enter(w, "name", "Ada's");
      w.setAuth();
      await call(w).lost();
      expect(shown(w)).toEqual(untouched);
      w[comes]("bo");
      expect(w.inputs().slice(1)).toEqual(comes === "connect" ? [{ id: "1", name: "Ada's" }] : []);
      expect(w.its(ADA).text("name").value).toBe(comes === "connect" ? "Ada's" : "Ada");
    },
  );

  it("show it all over the page again when it has to wait for a break after the hello", async () => {
    const w = pretend();
    w.its().toggle("isPacked").onToggle?.(true);
    w.its().toggle("isPacked").onToggle?.(false);
    expect([w.row().isPacked, w.showing()]).toEqual([false, 1]);
    w.setAuth();
    expect(w.showing()).toBe(0);
    await call(w).lost(true);
    w.rest(true);
    w.connect();
    expect([w.row().isPacked, w.showing(), w.calls.length]).toEqual([false, 1, 1]);
    w.rest(false);
    expect(call(w).input).toEqual({ id: "1", isPacked: false });
  });

  it("take nobody anywhere with an answer that comes before the hello", async () => {
    const onSaved = vi.fn();
    const w = pretend({ saves: "together", onSaved });
    enter(w, "name", "Ben", ADA);
    w.setAuth();
    await call(w).ok();
    expect([onSaved.mock.calls.length, w.is()]).toEqual([0, null]);
    w.connect();
    expect([onSaved.mock.calls.length, w.is(), w.edits.size()]).toEqual([0, "saved", 0]);
  });

  it("end no pause of whoever is typing when their hello comes, and wait for none of before", async () => {
    const w = pretend();
    w.its().long("note").onType?.("Two pegs");
    w.setAuth();
    expect(vi.getTimerCount()).toBe(0);
    w.its().long("note").onType?.("Two pegs are missing");
    await pass(900);
    w.connect();
    // What the pause before would have saved goes at once. It isn't what stands there by now
    expect(w.inputs()).toEqual([{ id: "1", note: "Two pegs" }]);
    await call(w).ok();
    await pass(100);
    await quiet();
    expect(call(w).input).toEqual({ id: "1", note: "Two pegs are missing" });
  });

  it("don't let the page's row say what the server has, when that was known better", async () => {
    const w = pretend();
    // A list that was loaded once: this page isn't drawn again
    enter(w, "name", "Ben", ADA);
    await call(w).ok();
    await quiet();
    w.setAuth();
    enter(w, "name", "Adam", ADA);
    enter(w, "name", "Ada", ADA);
    w.connect();
    await quiet();
    expect(w.inputs()).toEqual([
      { id: "1", name: "Ben" },
      { id: "1", name: "Ada" },
    ]);
  });

  it("are told to a page once, and a script that nobody tells anything finds it so, too", async () => {
    const w = pretend();
    type(w, "name", "Ada L");
    w.setAuth();
    w.connect();
    const { length } = w.heard;
    w.drop();
    w.connect();
    expect(w.heard).toHaveLength(length);

    const script = pretend();
    script.leave();
    enter(script, "name", "Ben", ADA);
    await call(script).ok();
    await quiet();
    expect([script.is(), script.listens()]).toEqual(["saved", 0]);
    script.setAuth();
    expect([script.is(), script.its(ADA).is]).toEqual([null, null]);
    script.connect();
    expect([script.is(), script.its(ADA).is]).toEqual(["saved", "saved"]);
  });

  it("cost no word when an app takes its page away until it knows who is here", async () => {
    const w = pretend();
    w.put({ ...ADA, id: "2" });
    enter(w, "name", "Bo", w.row("2"));
    await call(w).ok();
    type(w, "name", "Ada L");
    w.its().number("seats").onType?.("x");
    w.setAuth();
    w.leave();
    w.connect();
    expect(w.inputs().slice(1)).toEqual([{ id: "1", name: "Ada L" }]);
    w.comeBack();
    // That one was saved before this page came
    expect([w.its().number("seats").value, w.its(w.row("2")).is]).toEqual(["x", null]);
    await call(w).ok();

    // It comes back before the hello, isn't drawn after it, and goes again
    const twice = pretend();
    type(twice, "name", "Ada L");
    twice.setAuth();
    twice.leave();
    const leaveAgain = twice.comeBack();
    twice.its().number("seats").onType?.("3");
    twice.connect();
    leaveAgain();
    expect(twice.inputs()).toEqual([
      { id: "1", name: "Ada L" },
      { id: "1", seats: 3 },
    ]);

    const form = pretend({ saves: "together" });
    type(form, "name", "Ada L");
    form.setAuth();
    form.leave();
    expect(form.listens()).toBe(1);
    form.connect();
    form.comeBack();
    expect([form.its().text("name").value, form.calls.length]).toEqual(["Ada L", 0]);

    const gone = pretend();
    enter(gone, "name", "Ada L");
    await call(gone).ok();
    await quiet();
    gone.setAuth();
    gone.leave();
    expect([gone.listens(), gone.edits.size()]).toEqual([0, 0]);
  });

  it("leave nobody listening for the last ones, once somebody else is here and their page has gone", () => {
    const w = pretend();
    w.drop();
    enter(w, "name", "Ada's");
    w.setAuth();
    w.leave();
    expect([w.listens(), w.edits.size()]).toEqual([1, 1]);
    w.signIn("bo");
    expect([w.listens(), w.edits.size(), w.calls.length]).toEqual([0, 0, 0]);
  });

  it("keep nothing that the page hears of the server from those who wait for their hello", async () => {
    const w = pretend({
      check: { to: (to, { from }) => (String(to) < String(from) ? "Too early" : undefined) },
    });
    w.drop();
    enter(w, "from", "b");
    w.setAuth();
    // Somebody else has written there, and the page is drawn with it before anybody knows who is here
    const theirs = { ...ADA, from: "d" };
    w.put(theirs);
    w.heardOf.set("1", theirs);
    expect(w.its().text("from").value).toBe("d");
    w.connect();
    expect(w.its().text("from").value).toBe("b");
    await call(w).unsent();
    w.its().text("from").onEscape?.();
    expect(w.its().text("from").value).toBe("d");
    enter(w, "to", "c");
    expect([w.its().text("to").wrong, w.calls.length]).toEqual(["Too early", 1]);
  });
});

describe("a session that the server ends", () => {
  it.each(["each", "together"] as const)(
    "leaves all that they typed, and sends it once they are back (%s)",
    async (saves) => {
      const w = pretend({ saves });
      const isEach = saves === "each";
      type(w, "name", "Ada M");
      enter(w, "size", "m");
      await call(w).ok();
      await quiet();
      type(w, "note", "Two pegs");
      w.signOut();
      type(w, "name", "Ada Moss");
      const press = isEach ? w.its().text("name").onEnter : w.its().save;
      press?.();
      await quiet();
      expect(w.its().text("name").value).toBe("Ada Moss");
      expect([w.its().is, w.is(), w.calls.length]).toEqual(["waiting", "waiting", 1]);
      w.connect();
      expect(call(w).input).toEqual({
        id: "1",
        name: "Ada Moss",
        ...(!isEach && { note: "Two pegs" }),
      });
      expect([w.calls.length, w.its().text("note").value]).toEqual([2, "Two pegs"]);
    },
  );

  it("sends once more what was on its way", async () => {
    const w = pretend();
    enter(w, "name", "Ada M");
    w.signOut();
    await call(w).lost();
    expect([w.its(ADA).text("name").value, w.is(), w.calls.length]).toEqual([
      "Ada M",
      "waiting",
      1,
    ]);
    w.connect();
    expect(w.inputs()).toEqual([1, 2].map(() => ({ id: "1", name: "Ada M" })));
  });

  it("leaves nothing to the next one who signs in, whenever it was typed", async () => {
    const w = pretend();
    type(w, "name", "Before");
    enter(w, "seats", "3");
    w.drop();
    w.signOut();
    await call(w).lost();
    enter(w, "size", "After");
    w.signIn("bo");
    await quiet();
    expect([w.its().text("name").value, w.its().text("size").value]).toEqual(["Ada", "s"]);
    expect([w.its().back, w.is(), w.calls.length, w.edits.size()]).toEqual([null, null, 1, 0]);
  });

  it("lets them take it all back meanwhile", async () => {
    const w = pretend();
    w.signOut();
    enter(w, "name", "Ada M");
    w.its().back?.();
    expect([w.its().text("name").value, w.its().is]).toEqual(["Ada", null]);
    w.connect();
    await quiet();
    expect([w.calls.length, w.edits.size()]).toEqual([0, 0]);
  });

  it("drops nothing when the app shows its sign-in instead of the page", () => {
    const w = pretend({ saves: "together" });
    type(w, "name", "Ada M");
    w.signOut();
    w.leave();
    w.connect();
    expect(w.calls).toEqual([]);
    const leave = w.comeBack();
    expect(w.its().text("name").value).toBe("Ada M");
    // Whoever is signed in and goes doesn't want it
    leave();
    expect(w.edits.size()).toBe(0);
  });
});

describe("what a page leaves behind while nobody is signed in", () => {
  it.each(["signOut", "setAuth"] as const)(
    "is gone for good once somebody else comes (%s)",
    (goes) => {
      const w = pretend({ saves: "together" });
      type(w, "name", "Ada's");
      w[goes]();
      w.leave();
      expect(w.listens()).toBe(1);
      w.signIn("bo");
      expect([w.listens(), w.edits.size()]).toEqual([0, 0]);
      w.signIn("ada");
      expect(w.its().text("name").value).toBe("Ada");
    },
  );

  it.each(["signOut", "setAuth"] as const)(
    "is gone too when they are back, and somebody else comes before the page does (%s)",
    (goes) => {
      const w = pretend({ saves: "together" });
      type(w, "name", "Ada's");
      w[goes]();
      w.leave();
      w.connect();
      expect([w.listens(), w.edits.size()]).toEqual([1, 1]);
      w.signIn("bo");
      w.signIn("ada");
      expect([w.its().text("name").value, w.listens()]).toEqual(["Ada", 0]);
    },
  );
});

describe("what a page draws", () => {
  it("is empty and off without a row, and off for whoever may not change it", () => {
    const w = pretend();
    const none = w.edits.current().of(undefined);
    expect(none.text("name")).toEqual({ value: "", onType: null, wrong: undefined });
    expect(none.toggle("isPacked")).toEqual({ on: false, onToggle: null, wrong: undefined });
    expect(none.choice("size")).toEqual({ value: null, onChoose: null, wrong: undefined });
    expect([none.save, none.back, none.is, none.wrong]).toEqual([null, null, null, undefined]);
    // Whoever may not change it any more sees what the server has
    type(w, "name", "X");
    const no = w.edits.current().of(w.row(), { mayChange: false });
    expect(no.text("name")).toEqual({ value: "Ada", onType: null, wrong: undefined });
    expect(no.number("seats").value).toBe("2");
    expect([no.choice("size").value, no.choice("size").onChoose]).toEqual(["s", null]);
    expect([no.save, no.back, no.is]).toEqual([null, null, null]);
  });

  it("is the same object while nothing changes, and another one before the letter's function returns", () => {
    const w = pretend();
    const before = w.edits.current();
    w.its().text("name");
    expect(w.edits.current()).toBe(before);
    let heard: unknown;
    w.edits.subscribe((edits) => {
      heard = edits.of(w.row()).text("name").value;
    });
    type(w, "name", "X");
    expect(heard).toBe("X");
    const after = w.edits.current();
    expect(after).not.toBe(before);
    // The same letters again are no change
    type(w, "name", "X");
    expect(w.edits.current()).toBe(after);
  });

  it("costs one row for a letter, and not the whole list", () => {
    const w = pretend();
    const rows: EditedRow[] = Array.from({ length: 1000 }, (_, at) => ({
      ...ADA,
      id: `row ${at}`,
    }));
    const sizes = ["s", "m"];
    const draw = () => {
      const { of } = w.edits.current();
      return rows.map((row) => {
        const its = of(row);
        return [its, its.text("name"), its.choice("size", sizes), its.toggle("isPacked")];
      });
    };
    const [first, again] = [draw(), draw()];
    const same = (one: unknown[][], other: unknown[][]): number =>
      one.filter((its, at) => its.every((part, n) => part === other[at]?.[n])).length;
    expect(same(first, again)).toBe(1000);
    type(w, "name", "X", rows[500]);
    const typed = draw();
    expect(same(first, typed)).toBe(999);
    expect(typed[500]?.[0]).not.toBe(first[500]?.[0]);
    expect(same(typed, draw())).toBe(1000);
    // Another row object is another row
    rows[7] = { ...ADA, id: "row 7", name: "Bo" };
    expect(same(typed, draw())).toBe(999);
  });

  it("has other inputs when a line that breaks ends a pause, though there was nothing to save", () => {
    const w = pretend();
    w.its().long("note").onType?.("x");
    w.its().long("note").onType?.("");
    const its = w.its();
    expect(its.long("note").onEscape).toBeDefined();
    w.drop();
    expect(w.its()).not.toBe(its);
    expect(w.its().long("note").onEscape).toBeUndefined();
  });

  it("has the same functions while a row is the same, and other options make another choice", () => {
    const w = pretend();
    const its = w.its();
    type(w, "name", "X");
    const typed = w.its();
    expect(typed).not.toBe(its);
    expect(typed.save).toBe(typed.save);
    expect(typed.back).toBe(typed.back);
    expect(typed.choice("size", ["s"])).not.toBe(typed.choice("size", ["s"]));
    expect(typed.text("name")).not.toBe(typed.text("name", null));
    const off = w.edits.current().of(ADA, { mayChange: false });
    type(w, "name", "Xy");
    expect(w.edits.current().of(ADA, { mayChange: false })).toBe(off);
  });

  it("goes by what is so when an input is used, and not when it was drawn", () => {
    const w = pretend({ saves: "together" });
    const drawn = w.its();
    const { onType, onEnter } = drawn.text("name");
    expect(drawn.save).toBeNull();
    onType?.("X");
    // The key comes before the page is drawn again, and the box closes with what it was drawn with
    expect(drawn.save).not.toBeNull();
    onEnter?.();
    expect(w.inputs()).toEqual([{ id: "1", name: "X" }]);
  });

  it("goes on for the others when one listener throws, or leaves while it hears", () => {
    const thrown = vi.spyOn(globalThis, "queueMicrotask").mockImplementation(() => undefined);
    const w = pretend();
    const heard: string[] = [];
    w.edits.subscribe(() => {
      throw new Error("a page's own mistake");
    });
    w.edits.subscribe(() => {
      heard.push("first");
      leaveLast();
    });
    const leaveLast = w.edits.subscribe(() => heard.push("last"));
    type(w, "name", "X");
    expect(heard).toEqual(["first"]);
    expect(thrown).toHaveBeenCalledTimes(1);
  });
});
