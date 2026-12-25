// Finds the lines of `createServer({ callStats })` in a log, whatever the log
// system made of them, for the `quickdraw-stats` command.
//
// A log may be JSON lines, with text before or after them or none, or one
// JSON document of any length, on one line or many: what `gcloud logging
// read --format=json` and `aws logs filter-log-events` print. It may be cut
// off, or hold two of these and a stack trace. So nothing is assumed of the
// whole. Each `{` is tried as the start of an object, up to its closing
// brace. One that is none (a brace in a text, an object that was cut off, a
// document too long to be one entry) is passed over, and the next `{`, inside
// it or after it, is tried in its turn. So a damaged entry costs no other
// one, the wrapper around a long list falls away by itself, and no more is
// held than the longest object that counts as one.
//
// An object that was read is one entry of the log. The line is its own
// fields, or those of an object inside it (Cloud Logging's `jsonPayload`), or
// it is the JSON in a string inside it (pm2's `message`, Docker's `log`),
// which is read as a log of its own. Some systems keep the text and its
// parsed copy side by side: the same line in two members counts once. The
// elements of a list are entries of their own.
//
// Whatever names the statistics and gives no line is counted, so that a loss
// is never silent.

import { write as histogramText } from "../server/observability/histogram";
import { readStatsLine, STATS_CATEGORY, type ReadStats } from "../server/observability/statsLine";

/** The longest object read as one entry, in characters: the most Cloud Logging takes for one. */
export const LONGEST_ENTRY = 262_144;
/** How deep an entry's objects and lists may nest. */
const DEEPEST = 64;
/** How deep a log may sit in the strings of another. */
const DEEPEST_TEXT = 8;

/** {@link objectEnd}'s answers when it finds none: the text is no object, or it ended inside one. */
const NONE = -1;
const CUT = -2;

const SPACE = 0x20;
const QUOTE = 0x22;
const COMMA = 0x2c;
const COLON = 0x3a;
const LIST = 0x5b;
const BACKSLASH = 0x5c;
const LIST_END = 0x5d;
const OBJECT = 0x7b;
const OBJECT_END = 0x7d;

/** 1 for a character JSON has outside strings, brackets and spaces: of its numbers, `true`, `false` and `null`. */
const PLAIN = Uint8Array.from({ length: 128 }, (_, code) =>
  "0123456789+-.eE:,truefalsn".includes(String.fromCharCode(code)) ? 1 : 0,
);

/** The index of the quote that ends the string whose first quote is at `from`; it ends on its line. */
function stringEnd(text: string, from: number, until: number): number {
  for (let at = from + 1; at < until; at += 1) {
    const char = text.charCodeAt(at);
    if (char === QUOTE) {
      return at;
    }
    if (char < SPACE) {
      return NONE;
    }
    if (char === BACKSLASH) {
      at += 1;
    }
  }
  return CUT;
}

/** Whether JSON may open an object or a list in `inner`, the innermost one that is open, after `before`. */
function mayOpen(inner: number | undefined, before: number): boolean {
  return before === COLON || (inner === LIST && (before === LIST || before === COMMA));
}

/**
 * Where the object that starts at `from` ends: the index after its closing
 * brace. It checks only what tells early that there is none, a bracket or a
 * letter where JSON has none, so that a line that was cut off ends at the
 * next one, and the text after a stray brace is not held. `JSON.parse`
 * checks the rest.
 */
function objectEnd(text: string, from: number): number {
  const until = Math.min(text.length, from + LONGEST_ENTRY);
  const open: number[] = [];
  /** The last character outside strings that is no space. */
  let before = COLON;
  for (let at = from; at < until; at += 1) {
    const char = text.charCodeAt(at);
    if (char <= SPACE) {
      continue;
    }
    if (char === QUOTE) {
      const end = stringEnd(text, at, until);
      if (end === NONE) {
        return NONE;
      }
      at = end === CUT ? until : end;
    } else if (char === OBJECT || char === LIST) {
      if (!mayOpen(open.at(-1), before) || open.length === DEEPEST) {
        return NONE;
      }
      open.push(char);
    } else if (char === OBJECT_END || char === LIST_END) {
      if (open.pop() !== (char === OBJECT_END ? OBJECT : LIST)) {
        return NONE;
      }
      if (open.length === 0) {
        return at + 1;
      }
    } else if (PLAIN[char] !== 1) {
      return NONE;
    }
    before = char;
  }
  return until === text.length && text.length < from + LONGEST_ENTRY ? CUT : NONE;
}

/** What a part of a log holds. */
interface Found {
  readonly lines: readonly ReadStats[];
  /** How many times it names the statistics and gives no line. */
  readonly unreadable: number;
}

const NOTHING: Found = { lines: [], unreadable: 0 };

function isSame(a: ReadStats, b: ReadStats): boolean {
  return (
    a.kind === b.kind &&
    a.name === b.name &&
    a.count === b.count &&
    a.totalMs === b.totalMs &&
    histogramText(a.durations) === histogramText(b.durations)
  );
}

/** The lines in a JSON object, which is one entry of the log. */
function inObject(fields: Readonly<Record<string, unknown>>, depth: number): Found {
  const own = fields.category === STATS_CATEGORY ? readStatsLine(fields) : undefined;
  if (own !== undefined) {
    return { lines: [own], unreadable: 0 };
  }
  const lines: ReadStats[] = [];
  let unreadable = 0;
  let without = 0;
  for (const member of Object.values(fields)) {
    const found = inValue(member, depth);
    if (found.lines.length === 0) {
      without = Math.max(without, found.unreadable);
      continue;
    }
    lines.push(...found.lines.filter((line) => !lines.some((other) => isSame(line, other))));
    unreadable += found.unreadable;
  }
  // A member that names them and has none is another copy of the ones found, or of the one lost.
  return { lines, unreadable: lines.length > 0 ? unreadable : without };
}

/** The lines in a JSON value; a string is read as a log, `depth` strings deep. */
function inValue(value: unknown, depth: number): Found {
  if (typeof value === "string") {
    return value.includes(STATS_CATEGORY) ? inText(value, depth + 1) : NOTHING;
  }
  if (typeof value !== "object" || value === null) {
    return NOTHING;
  }
  if (Array.isArray(value)) {
    const found = value.map((element) => inValue(element, depth));
    return {
      lines: found.flatMap(({ lines }) => lines),
      unreadable: found.reduce((sum, { unreadable }) => sum + unreadable, 0),
    };
  }
  return inObject(value as Readonly<Record<string, unknown>>, depth);
}

function inText(text: string, depth: number): Found {
  if (depth > DEEPEST_TEXT) {
    return { lines: [], unreadable: 1 };
  }
  const lines: ReadStats[] = [];
  const reader = createReader((line) => lines.push(line), depth);
  reader.write(text);
  reader.end();
  return { lines, unreadable: reader.unreadable };
}

/** What an object of the log holds; `undefined` when the text is none, so that what it holds is looked at piece by piece. */
function inObjectText(text: string, depth: number): Found | undefined {
  if (!text.includes(STATS_CATEGORY)) {
    return NOTHING;
  }
  try {
    return inValue(JSON.parse(text), depth);
  } catch {
    return undefined;
  }
}

/** The statistics' category as JSON writes it: outside the objects that could be read, a line that was damaged. */
const DAMAGED = /"category"\s*:\s*"quickdraw\.stats"/g;

/** Reads a log piece by piece. */
export interface LogReader {
  /** Takes the next piece of the log, cut anywhere. */
  write(piece: string): void;
  /** Reads what is left, once the log is over. */
  end(): void;
  /** How many entries named the statistics and could not be read. */
  readonly unreadable: number;
  /** How much of the log is held until more of it is there, in characters: at most an entry's. */
  readonly held: number;
}

function createReader(take: (line: ReadStats) => void, depth: number): LogReader {
  let rest = "";
  let unreadable = 0;
  /** Of the entry whose text is being passed over: it names the statistics, and that was counted. */
  let named = false;
  let counted = false;
  /** Whether an object was read just before the text that comes next. */
  let isAfterObject = false;

  const endEntry = (): void => {
    unreadable += named && !counted ? 1 : 0;
    named = false;
    counted = false;
  };

  /**
   * Goes over text outside the objects that were read. An entry ends with its
   * line, or where the next object follows at once, after a list's comma.
   */
  const pass = (text: string): void => {
    if (isAfterObject && !/[^\s,]/.test(text)) {
      endEntry();
    }
    isAfterObject = false;
    if (!text.includes(STATS_CATEGORY)) {
      if (text.includes("\n")) {
        endEntry();
      }
      return;
    }
    for (const [index, line] of text.split("\n").entries()) {
      if (index > 0) {
        endEntry();
      }
      const damaged = line.match(DAMAGED)?.length ?? 0;
      unreadable += damaged;
      counted ||= damaged > 0;
      named ||= line.includes(STATS_CATEGORY);
    }
  };

  /** Reads `rest` as far as it goes, and keeps what more of the log may complete. */
  const read = (isLast: boolean): void => {
    let at = 0;
    for (let open = rest.indexOf("{"); open >= 0; open = rest.indexOf("{", at)) {
      pass(rest.slice(at, open));
      const end = objectEnd(rest, open);
      if (end === CUT && !isLast) {
        rest = rest.slice(open);
        return;
      }
      const found = end > open ? inObjectText(rest.slice(open, end), depth) : undefined;
      if (found === undefined) {
        at = open + 1;
        continue;
      }
      at = end;
      for (const line of found.lines) {
        take(line);
      }
      unreadable += found.unreadable;
      counted ||= found.lines.length + found.unreadable > 0;
      isAfterObject = true;
    }
    const isOver = isLast || rest.length - at > LONGEST_ENTRY;
    const passed = isOver ? rest.length : Math.max(at, rest.lastIndexOf("\n") + 1);
    if (passed > at) {
      pass(rest.slice(at, passed));
    }
    rest = rest.slice(passed);
  };

  return {
    write(piece) {
      rest += piece;
      read(false);
    },
    end() {
      read(true);
      endEntry();
    },
    get unreadable() {
      return unreadable;
    },
    get held() {
      return rest.length;
    },
  };
}

/** Hands `take` every line of statistics in a log, as it is written. */
export function createLogReader(take: (line: ReadStats) => void): LogReader {
  return createReader(take, 0);
}
