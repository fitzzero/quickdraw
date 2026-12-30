// How the line to the database is set up: what an app hands to `openDatabase`,
// or the four variables, or the defaults, in that order.

/** Options of `openDatabase`. Each one goes before its variable. */
export interface DatabaseOptions {
  /** Default: `DATABASE_URL`, read when it first opens. */
  readonly url?: string;
  /**
   * How long one query may take, in milliseconds, from 1,000 to 3,600,000.
   * Default: `DB_QUERY_TIMEOUT_MS`, or 20,000.
   */
  readonly limitMs?: number;
  /** The most connections. Default: `DB_POOL_MAX`, or 20. */
  readonly max?: number;
  /** How many stay open without work. Default: `DB_POOL_MIN`, or 5, and never more than `max`. */
  readonly min?: number;
  /** How long a request waits for a connection, in milliseconds. Default: 10,000. */
  readonly connectMs?: number;
}

/** What a pool is made with. */
export interface PoolSettings {
  readonly limitMs: number;
  readonly max: number;
  readonly min: number;
  readonly connectMs: number;
}

/**
 * One query's limit. A caller hears TIMEOUT after 30 s, whatever happens here, so 20 s leave a
 * request time to say what became of it.
 */
const LIMIT_MS = 20_000;
const CONNECT_MS = 10_000;
const [MAX, MIN] = [20, 5];
/** pg would take 0, and what is no number, for no limit at all. So nothing gets there unread. */
const HOUR_MS = 3_600_000;

/** One setting: where it is said, and what it may be. */
interface Setting {
  readonly option: keyof PoolSettings;
  readonly variable?: string;
  readonly from: number;
  readonly to?: number;
  readonly otherwise: number;
}

/** What a setting is, and the name it was said by. */
interface Read {
  readonly name: string;
  readonly value: number;
}

/** Reads one setting: the option, else the variable, else the default. A sentence says what is wrong with it. */
function read(
  { option, variable = "", from, to, otherwise }: Setting,
  options: DatabaseOptions,
  env: NodeJS.ProcessEnv,
): Read | string {
  const own = options[option];
  const name = own === undefined ? variable : option;
  const text = own === undefined ? (env[variable] ?? "") : String(own);
  if (text === "") {
    return { name, value: otherwise };
  }
  const value = Number(text);
  if (/^\d+$/.test(text) && value >= from && value <= (to ?? Number.MAX_SAFE_INTEGER)) {
    return { name, value };
  }
  const range =
    to === undefined
      ? `of connections, ${String(from)} or more`
      : `of milliseconds from ${String(from)} to ${String(to)}`;
  return `${name} has to be a whole number ${range}, not "${text}"`;
}

/** The settings, or the sentence that says what is wrong with them. */
export function readSettings(
  options: DatabaseOptions,
  env: NodeJS.ProcessEnv,
): PoolSettings | string {
  const limit = read(
    {
      option: "limitMs",
      variable: "DB_QUERY_TIMEOUT_MS",
      from: 1_000,
      to: HOUR_MS,
      otherwise: LIMIT_MS,
    },
    options,
    env,
  );
  if (typeof limit === "string") {
    return limit;
  }
  const wait = read(
    { option: "connectMs", from: 1, to: HOUR_MS, otherwise: CONNECT_MS },
    options,
    env,
  );
  if (typeof wait === "string") {
    return wait;
  }
  const most = read(
    { option: "max", variable: "DB_POOL_MAX", from: 1, otherwise: MAX },
    options,
    env,
  );
  if (typeof most === "string") {
    return most;
  }
  const least = read(
    { option: "min", variable: "DB_POOL_MIN", from: 0, otherwise: Math.min(MIN, most.value) },
    options,
    env,
  );
  if (typeof least === "string") {
    return least;
  }
  if (least.value > most.value) {
    return `${least.name} can't be more than ${most.name}, which is ${String(most.value)}, and it is ${String(least.value)}`;
  }
  return { limitMs: limit.value, connectMs: wait.value, max: most.value, min: least.value };
}
