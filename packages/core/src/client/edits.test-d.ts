// Type tests for `editsOf` (RFC 0003 section 11.4): which fields a method takes, which of them one can type in, press or choose,
// and which can be `null`, all come from the contract. So a line for an input that could never be saved is a compile error.
// `bun run typecheck` checks this file, and vitest's typecheck mode reports each block as a test; nothing here runs.

import { describe, expectTypeOf, test } from "vitest";
import { z } from "zod";
import { crud, defineContract, mutation, query } from "../index";
import type { QuickdrawError } from "../protocol/errors";
import {
  editsOf,
  type ChangesOf,
  type ChoiceInput,
  type Edits,
  type EditsIn,
  type LiveEdits,
  type LiveStore,
  type OptionOf,
  type RowEdits,
  type Stands,
  type TextInput,
  type ToggleInput,
} from "./core";

declare const live: LiveStore;

const thing = z.object({
  id: z.string(),
  name: z.string(),
  note: z.string().nullable(),
  seats: z.number(),
  weight: z.number().nullable(),
  isPacked: z.boolean(),
  size: z.enum(["s", "m", "l"]),
  tags: z.array(z.enum(["cold", "heavy"])),
  madeAt: z.string(),
});
const changes = thing.omit({ id: true, madeAt: true });
const taken = z.object({ error: z.literal("taken") });

const contract = defineContract("thingService", {
  entity: thing,
  methods: {
    get: query({ input: z.object({ id: z.string() }), output: "entity" }),
    update: mutation({ input: changes.partial().extend({ id: z.string() }), output: "entity" }),
    edit: mutation({
      input: z.object({ id: z.string(), data: changes.partial() }),
      output: z.union([thing, taken]),
    }),
    create: mutation({ input: thing.omit({ madeAt: true }), output: "entity" }),
  },
});
type Thing = z.infer<typeof thing>;
declare const row: Thing;

const mine = editsOf(live, { contract, method: "update" });
const its = mine.current().of(row);
const SIZES = [
  { id: "s", says: "Small" },
  { id: "m", says: "Medium" },
] as const;

describe("the inputs of a row", () => {
  test("have the shape that a drawn input takes", () => {
    expectTypeOf(its.text("name")).toEqualTypeOf<TextInput>();
    expectTypeOf(its.number("seats")).toEqualTypeOf<TextInput>();
    expectTypeOf(its.toggle("isPacked")).toEqualTypeOf<ToggleInput>();
    expectTypeOf(its.choice("size")).toEqualTypeOf<ChoiceInput<"s" | "m" | "l">>();
    expectTypeOf(its.choice("size", SIZES).options).toEqualTypeOf<typeof SIZES | undefined>();
    expectTypeOf(its.save).toEqualTypeOf<(() => void) | null>();
    expectTypeOf(its.back).toEqualTypeOf<(() => void) | null>();
    expectTypeOf(its.wrong).toEqualTypeOf<string | undefined>();
    expectTypeOf(its.is).toEqualTypeOf<Stands>();
    // A slider sets a number without typing, and a choice of several is a list.
    expectTypeOf(its.choice("seats")).toEqualTypeOf<ChoiceInput<number>>();
    expectTypeOf(its.choice("tags", ["cold"]).value).toEqualTypeOf<("cold" | "heavy")[] | null>();
  });

  test("are of the fields that the method takes, each as what it is", () => {
    // @ts-expect-error a switch is no text
    its.text("isPacked");
    // @ts-expect-error a number is typed in a field of its own
    its.text("seats");
    // @ts-expect-error a text is no number
    its.number("name");
    // @ts-expect-error a text is no switch
    its.toggle("name");
    // @ts-expect-error one of three sizes is no free text
    its.text("size");
    // @ts-expect-error a list is no text
    its.text("tags");
    // @ts-expect-error the row has it, and the method doesn't take it
    its.text("madeAt");
    // @ts-expect-error a misspelled field
    its.text("nmae");
    // @ts-expect-error which row it is, nobody changes
    its.text("id");
    // @ts-expect-error a choice is of the method's fields as well
    its.choice("madeAt");
  });

  test("offer only what the contract knows", () => {
    its.choice("size", ["s", { id: "l", says: "Large" }]);
    its.choice("size", undefined);
    its.choice("tags", [{ id: "heavy", says: "Two people carry it" }]);
    // @ts-expect-error an option that the contract doesn't know
    its.choice("size", ["xl"]);
    // @ts-expect-error the same with words for it
    its.choice("size", [{ id: "xl", says: "Very large" }]);
    // @ts-expect-error words for nothing
    its.choice("size", [{ says: "Small" }]);
    // @ts-expect-error one of several, and not the list of them
    its.choice("tags", [["cold"]]);
    expectTypeOf<OptionOf<"s">>().toEqualTypeOf<
      "s" | { readonly id: "s"; readonly says: string }
    >();
  });

  test("ask for null where the method takes it, and nowhere else", () => {
    expectTypeOf(its.text("note", null)).toEqualTypeOf<TextInput>();
    its.long("note", null);
    its.number("weight", null);
    // @ts-expect-error what an emptied note is, the app has to say
    its.text("note");
    // @ts-expect-error the same in many lines
    its.long("note");
    // @ts-expect-error the same for a number
    its.number("weight");
    // @ts-expect-error a name is never null
    its.text("name", null);
    // @ts-expect-error nor is the number of seats
    its.number("seats", null);
    // Of a choice, `null` says that nothing is chosen, so it's no option.
    expectTypeOf(its.choice("weight")).toEqualTypeOf<ChoiceInput<number>>();
  });
});

describe("the row", () => {
  test("can be another part of the same thing, or not there yet", () => {
    const edits = mine.current();
    expectTypeOf(edits.of(undefined)).toEqualTypeOf(its);
    edits.of({ id: "1" });
    edits.of({ id: "1", name: "Tent" }, { mayChange: false });
    // @ts-expect-error without an id nobody knows which one it is
    edits.of({ name: "Tent" });
    // @ts-expect-error a misspelled option
    edits.of(row, { mayEdit: false });
  });
});

describe("what editsOf takes", () => {
  test("is a mutation of the contract", () => {
    // @ts-expect-error a query changes nothing
    editsOf(live, { contract, method: "get" });
    // @ts-expect-error a misspelled method
    editsOf(live, { contract, method: "udpate" });
    // @ts-expect-error a way to save that there isn't
    editsOf(live, { contract, method: "update", saves: "all" });
  });

  test("finds the changes in key, when they don't stand beside id", () => {
    const inside = editsOf(live, { contract, method: "edit", key: "data" }).current().of(row);
    expectTypeOf(inside.text("name")).toEqualTypeOf<TextInput>();
    inside.number("weight", null);
    // @ts-expect-error the data itself is no field
    inside.text("data");
    // @ts-expect-error without key, the method's own fields are meant
    editsOf(live, { contract, method: "edit" }).current().of(row).text("name");
    // @ts-expect-error a key that the input doesn't have
    editsOf(live, { contract, method: "edit", key: "changes" });
    expectTypeOf<ChangesOf<typeof contract, "edit", "data">>().toEqualTypeOf<
      Partial<Omit<Thing, "id" | "madeAt">>
    >();
  });

  test("has the update of the read/write kit, whose changes stand beside id", () => {
    const kit = defineContract("noteService", {
      entity: thing,
      methods: {
        ...crud.contract({
          entity: thing,
          update: { input: changes.pick({ name: true, note: true }).partial() },
        }),
      },
    });
    const kits = editsOf(live, { contract: kit, method: "update" }).current().of(row);
    kits.text("name");
    kits.long("note", null);
    // @ts-expect-error the app's schema for the kit's update doesn't have it
    kits.number("seats");
  });

  test("gives its functions what they are about", () => {
    editsOf(live, {
      contract,
      method: "edit",
      key: "data",
      saves: "together",
      check: {
        seats: (value, all) => {
          expectTypeOf(value).toEqualTypeOf<number | null | undefined>();
          expectTypeOf(all.name).toEqualTypeOf<string | undefined>();
          return Number.isNaN(value) ? "That's no number" : undefined;
        },
      },
      why: (error) => {
        expectTypeOf(error).toEqualTypeOf<QuickdrawError>();
        return error.message;
      },
      refused: (answer) => {
        expectTypeOf(answer).toEqualTypeOf<Thing | { error: "taken" }>();
        return "error" in answer ? "Somebody has it already" : undefined;
      },
      onSaved: (answer) => {
        expectTypeOf(answer).toEqualTypeOf<Thing | { error: "taken" }>();
      },
    });
    // A new row may have nothing but its id yet, though the method needs the rest
    editsOf(live, {
      contract,
      method: "create",
      saves: "new",
      check: {
        name: (name) => {
          expectTypeOf(name).toEqualTypeOf<string | null | undefined>();
          return name?.trim() ? undefined : "Give it a name";
        },
      },
    });
    editsOf(live, {
      contract,
      method: "update",
      // @ts-expect-error a word against a field that the method doesn't take
      check: { madeAt: () => "Too late" },
    });
  });
});

describe("what a page keeps", () => {
  test("is typed by the edits that it comes from", () => {
    type Mine = Omit<z.infer<typeof changes>, never>;
    expectTypeOf<EditsIn<typeof mine>>().toEqualTypeOf<Edits<Partial<Mine>>>();
    expectTypeOf(mine).toEqualTypeOf<LiveEdits<Partial<Mine>>>();
    expectTypeOf<ReturnType<EditsIn<typeof mine>["of"]>>().toEqualTypeOf<RowEdits<Partial<Mine>>>();
    // `useSyncExternalStore(mine.subscribe, mine.current)` works, since a listener may take nothing.
    expectTypeOf(mine.subscribe).toBeCallableWith(() => undefined);
    expectTypeOf(mine.subscribe(() => undefined)).toEqualTypeOf<() => void>();
  });
});
