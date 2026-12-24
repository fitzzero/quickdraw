/**
 * The index of a large board as Conveyor's clients load it: one positional
 * row of 14 values per card, with ids as random as real ones, since how well
 * a reply compresses depends on that. The same rows every time.
 */

const STATUSES = [
  "Planning",
  "Planning",
  "Open",
  "InProgress",
  "ReviewPR",
  "ReviewDev",
  "ReviewLive",
] as const;
const TYPES = ["task", "task", "task", "incident", "suggestion", "decision"] as const;
const FINGERPRINTS = ["01s6", "01p4", "02s6"] as const;
const DAY_MS = 86_400_000;
const END = Date.UTC(2026, 11, 24);
const START = END - 300 * DAY_MS;

/** Random picks that are the same in every run. */
function createRandom(seed: number) {
  let state = seed;
  let ids = 1_000;
  const next = (): number => {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return state / 4_294_967_296;
  };
  const pick = <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)] as T;
  const letters = (length: number): string =>
    Array.from({ length }, () => Math.floor(next() * 36).toString(36)).join("");
  /** An id shaped as a cuid made at `time`. */
  const id = (time: number): string => {
    const counter = (ids % 46_656).toString(36).padStart(3, "0");
    ids += 1;
    return `c${time.toString(36).padStart(8, "0")}${counter}${letters(1)}${pick(FINGERPRINTS)}${letters(8)}`;
  };
  return { next, pick, id, chance: (share: number): boolean => next() < share };
}

/** `total` cards, oldest first; the newest `unfinished` of them are still open. */
export function boardRows(total: number, unfinished: number): readonly unknown[] {
  const { next, pick, id, chance } = createRandom(42);
  const users = Array.from({ length: 15 }, () => id(1.75e12));
  const subprojects = Array.from({ length: 6 }, () => id(1.76e12));
  const parents: string[] = [];
  return Array.from({ length: total }, (_, index) => {
    const created = Math.floor(START + (END - START) * (index / total));
    const card = id(created);
    if (chance(0.1)) {
      parents.push(card);
    }
    const closed = index < total - unfinished;
    const status = closed
      ? pick(["Complete", "Complete", "Complete", "Cancelled"])
      : pick(STATUSES);
    const updated = Math.floor(created + next() * 20 * DAY_MS);
    return [
      card,
      status,
      pick(TYPES),
      chance(0.4) ? pick(subprojects) : null,
      chance(0.05),
      chance(0.5) && parents.length > 0 ? pick(parents.slice(-20)) : null,
      Math.floor(next() * 5000),
      new Date(updated).toISOString(),
      new Date(created).toISOString(),
      chance(0.8) ? pick(users) : null,
      chance(0.5) ? [pick(users)] : [],
      chance(0.01),
      chance(0.3) && parents.length > 0 ? pick(parents.slice(-10)) : null,
      status === "ReviewPR" ? 5000 + index : null,
    ];
  });
}
