// A server that `editsOf`'s rules (`../editsRules.ts`) are tested against, with no connection and with the clock of the test
// (`vi.useFakeTimers()`): the test answers each call, breaks the line, signs somebody else in and lets somebody else write.

import { vi } from "vitest";
import { QuickdrawError, type ErrorCode } from "../../protocol/errors";
import { createEdits, type AnyRowEdits } from "../edits";
import type { EditedRow, EditsRules, Fate } from "../editsState";

/** The row that the server has. */
export const ADA: EditedRow = {
  id: "1",
  name: "Ada",
  isPacked: false,
  size: "s",
  seats: 2,
  note: "",
  tags: ["a"],
  from: "a",
  to: "b",
};

/** One call that the test answers, once. */
export interface Call {
  readonly input: EditedRow;
  /** There was a line when it was made, and no break that the server had asked for. */
  readonly isInTime: boolean;
  isAnswered(): boolean;
  /** The server has it, and says nothing yet. */
  write(): void;
  /** The server has it, and answers with the row, or with `answer`. */
  ok(answer?: unknown): Promise<void>;
  /** The server answers something, and has nothing new. */
  answer(answer: unknown): Promise<void>;
  no(code: ErrorCode, data?: unknown, message?: string): Promise<void>;
  /** It never left. */
  unsent(): Promise<void>;
  /** The line broke after it was sent. The server has it if `isWritten`. */
  lost(isWritten?: boolean): Promise<void>;
}

/** Somebody at the page, from their credentials on. Their hello says who they are. */
interface Visitor {
  name: string | undefined;
}

/** Lets promises run, and `ms` go by. */
export const pass = async (ms = 0): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
};

/**
 * A server with one kind of row, a line that can break, and a page. The page's row is what it heard from the server last, with
 * what is on its way laid over it: of a write whose answer got lost it hears with the next line.
 */
export function pretend(rules: Partial<EditsRules> = {}) {
  const stored = new Map<string, EditedRow>([["1", ADA]]);
  const heardOf = new Map(stored);
  const layers: { readonly id: string; readonly fields: object }[] = [];
  const calls: Call[] = [];
  const fates = new WeakMap<QuickdrawError, Fate>();
  const moved = new Set<() => void>();
  let hello: object | undefined = {};
  let visitor: Visitor = { name: "ada" };
  /** Whom a hello has named last. */
  let user = "ada";
  let isResting = false;
  /** The server has ended their session, and nobody has signed in since. */
  let isOut = false;
  const change = (to: () => void): void => {
    to();
    for (const hear of [...moved]) {
      hear();
    }
  };
  const show = (id: string, fields: object): (() => void) => {
    const layer = { id, fields };
    layers.push(layer);
    return () => {
      const at = layers.indexOf(layer);
      layers.splice(at, at < 0 ? 0 : 1);
    };
  };
  const changesIn = ({ id: _id, data, ...flat }: EditedRow): object =>
    typeof data === "object" && data !== null ? data : flat;
  const send = async (input: EditedRow): Promise<unknown> => {
    const hide = rules.saves === "new" ? () => undefined : show(input.id, changesIn(input));
    const write = (): void => {
      stored.set(input.id, { ...stored.get(input.id), ...changesIn(input), id: input.id });
    };
    return await new Promise((resolve, reject) => {
      let isAnswered = false;
      const end = async (settle: () => void): Promise<void> => {
        if (isAnswered) {
          throw new Error("this call has its answer already");
        }
        isAnswered = true;
        hide();
        settle();
        await pass();
      };
      const fail = async (error: QuickdrawError, fate: Fate): Promise<void> => {
        fates.set(error, fate);
        await end(() => {
          reject(error);
        });
      };
      calls.push({
        input,
        isInTime: hello !== undefined && !isResting,
        isAnswered: () => isAnswered,
        write,
        ok: async (answer) => {
          write();
          heardOf.set(input.id, stored.get(input.id) ?? input);
          await end(() => {
            resolve(answer ?? stored.get(input.id));
          });
        },
        answer: async (answer) => {
          await end(() => {
            resolve(answer);
          });
        },
        no: async (code, data, message = code) => {
          const fate = code === "TIMEOUT" ? "unknown" : "refused";
          await fail(new QuickdrawError(code, message, data), fate);
        },
        unsent: async () => {
          await fail(new QuickdrawError("INTERNAL", "Not sent"), "unsent");
        },
        lost: async (isWritten = false) => {
          if (isWritten) {
            write();
          }
          await fail(new QuickdrawError("INTERNAL", "No answer"), "unknown");
        },
      });
    });
  };
  /** What the rules show and haven't taken off again. */
  const showing = new Set<() => void>();
  const edits = createEdits(
    {
      send,
      show: (id, fields) => {
        const hide = show(id, fields);
        showing.add(hide);
        return () => {
          showing.delete(hide);
          hide();
        };
      },
      line: () => hello,
      isResting: () => isResting,
      isSignedOut: () => isOut,
      sign: () => visitor,
      isTheirs: (signed) => {
        const { name } = signed as Visitor;
        const isOpen = visitor.name === undefined && name !== undefined;
        return signed === visitor || (isOpen ? undefined : name !== undefined && name === user);
      },
      fateOf: (error) => fates.get(error) ?? "refused",
      listen(hear) {
        moved.add(hear);
        return () => {
          moved.delete(hear);
        };
      },
    },
    { saves: "each", ...rules },
  );
  /** Somebody changes row `id` elsewhere. The page hears of it now, or with the next line. */
  const put = (row: EditedRow): void => {
    stored.set(row.id, row);
    if (hello !== undefined) {
      heardOf.set(row.id, row);
    }
  };
  /** Row `id` as the page has it. */
  const row = (id = "1"): EditedRow => {
    const its = heardOf.get(id) ?? { id };
    const over = layers.filter((layer) => layer.id === id).map(({ fields }) => fields);
    return over.length === 0 ? its : Object.assign({}, its, ...over);
  };
  const heard: string[] = [];
  const listener = ({ is }: { readonly is: unknown }): void => {
    heard.push(String(is));
  };
  return {
    stored,
    /** The rows as the page heard of them last, without what is on its way. */
    heardOf,
    calls,
    edits,
    put,
    row,
    heard,
    /** Ends the page's only listener: the page goes. */
    leave: edits.subscribe(listener),
    /** The page comes back. */
    comeBack: () => edits.subscribe(listener),
    its: (of: EditedRow | undefined = row()): AnyRowEdits => edits.current().of(of),
    is: () => edits.current().is,
    inputs: () => calls.map(({ input }) => input),
    drop: () => {
      change(() => {
        hello = undefined;
      });
    },
    /** New credentials: nobody knows whose they are before `connect`, the same one's hello, or `signIn`, somebody else's. */
    setAuth: () => {
      change(() => {
        visitor = { name: undefined };
        hello = undefined;
        isOut = false;
      });
    },
    /** The server ends their session, or a hello names nobody after that: there's no line for them, and nobody else is here. */
    signOut: () => {
      change(() => {
        hello = undefined;
        isOut = true;
      });
    },
    /** A new line, with a hello of its own. The rows come after it. */
    connect: () => {
      change(() => {
        visitor.name ??= user;
        hello = {};
        isOut = false;
      });
      for (const its of stored.values()) {
        heardOf.set(its.id, its);
      }
    },
    /** Somebody else signs in on a line of their own. The page reads the rows for them, and nothing lies over those. */
    signIn: (next: string) => {
      change(() => {
        user = next;
        visitor = visitor.name === undefined ? visitor : { name: undefined };
        visitor.name = next;
        hello = {};
        isOut = false;
        layers.length = 0;
      });
      for (const its of stored.values()) {
        heardOf.set(its.id, its);
      }
    },
    /** The server asks for a break, or that is over. The connection may say so a moment later (`isTold`). */
    rest: (is: boolean, isTold = true) => {
      isResting = is;
      if (isTold) {
        change(() => undefined);
      }
    },
    hasLine: () => hello !== undefined,
    listens: () => moved.size,
    showing: () => showing.size,
    /** How many changes lie over the page's rows, or over one field of them. */
    layers: (field?: string) =>
      layers.filter(({ fields }) => field === undefined || field in fields).length,
  };
}

export type World = ReturnType<typeof pretend>;
