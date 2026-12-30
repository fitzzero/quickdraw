// Who loses something by a write, as long as nobody knows whether it's stored
// (`../uow/lostWrites.ts`). The write itself says so, with the old and the new
// values the tracked client has read:
//
// | Write                                       | Who is named                         |
// |---------------------------------------------|--------------------------------------|
// | a membership row is deleted, or moves to    | the user it had before               |
// | another row or user                         |                                      |
// | the role of a membership row changes        | its user, unless the new role is     |
// |                                             | known to give at least as much       |
// | the columns of `owner` or `jsonAcl` change  | whoever the old ones give more       |
// | a row is deleted whose own id names its     | that user                            |
// | user (`owner("id")`)                        |                                      |
// | a membership row, with the row it's on      | nobody: nothing new can be written   |
// | deleted by the same writes                  | there for anybody to read            |
// | any other row is deleted, a column changes  | nobody, since nobody can say who. The |
// | that `inherit` or a `resolver` reads, or    | server looks for it all the same,    |
// | the old values aren't known (`ctx.touch`)   | and its flush checks everybody       |
// | a create, or a change that lowers nobody    | nobody, and it isn't looked for      |
//
// To name somebody too many costs them a second. To name somebody too few
// leaves them reading, so what isn't known counts as less.

import { modelKey } from "../storage";
import { keyInName } from "../uow/keys";
import { ANY_FIELD, type WriteRecord } from "../uow/types";
import type { Binding } from "./bindings";
import type { AccessCache } from "./cache";
import {
  apply,
  Changes,
  keyIn,
  rulesByModel,
  sets,
  type FindTaken,
  type Rule,
  type Taken,
} from "./changes";
import { meetsLevel } from "./levels";
import { anyOfPolicies } from "./policies/anyOf";
import type { AnyAccessPolicy, RowLevel } from "./policy";
import { roleLevel } from "./tools";

/** The users who lose something by a write, none when nobody can say who, or `undefined` when it takes nothing. */
type Losers = readonly string[] | undefined;

const NOBODY_KNOWS: readonly string[] = Object.freeze([]);

function rowKey(model: string, id: string): string {
  return `${modelKey(model)}\u0000${id}`;
}

/** The columns that a policy reads and whose old values don't say whom they gave what. */
function silentColumns(policy: AnyAccessPolicy): readonly string[] {
  return policy.names === undefined
    ? policy.reads.columns
    : (anyOfPolicies(policy) ?? []).flatMap(silentColumns);
}

/** Those who have less after than before. */
function lowered(
  before: ReadonlyMap<string, RowLevel>,
  after: ReadonlyMap<string, RowLevel>,
): string[] {
  return [...before]
    .filter(([user, level]) => level !== null && !meetsLevel(after.get(user), level))
    .map(([user]) => user);
}

/** By a write to a row whose own columns give access. */
function byColumns({ policy, columns }: Binding, write: WriteRecord): Losers {
  if (!sets(write, columns)) {
    return undefined;
  }
  const { before, after = {}, fields } = write;
  if (write.op === "delete" || before === undefined || policy.names === undefined) {
    return NOBODY_KNOWS;
  }
  const users = lowered(policy.names({ ...after, ...before }), policy.names(after));
  const silent = silentColumns(policy);
  const saysAll =
    write.op === "update" &&
    !fields.includes(ANY_FIELD) &&
    columns
      .filter((column) => fields.includes(column))
      .every((column) => Object.hasOwn(before, column) && !silent.includes(column));
  return users.length === 0 && saysAll ? undefined : users;
}

/** By a write to a row of a membership table. `gone` are the rows that the same writes delete. */
function byMembership(
  { binding, read, columns }: Extract<Rule, { readonly kind: "members" }>,
  write: WriteRecord,
  gone: ReadonlySet<string>,
): Losers {
  if (!sets(write, columns)) {
    return undefined;
  }
  const { before, after } = write;
  const pair = keyIn(read, before, after);
  if (pair === undefined || (write.op === "create" && before === undefined)) {
    return NOBODY_KNOWS;
  }
  const [user, entry] = pair;
  if (gone.has(rowKey(binding.model, entry))) {
    return undefined;
  }
  const now = write.op === "delete" ? undefined : keyIn(read, after, undefined);
  if (now === undefined || now[0] !== user || now[1] !== entry) {
    return [user];
  }
  if (!sets(write, [read.level])) {
    return undefined;
  }
  const old = roleLevel(read, before?.[read.level]);
  const keeps =
    Object.hasOwn(before ?? {}, read.level) &&
    (old === null || meetsLevel(roleLevel(read, after?.[read.level]), old));
  return keeps ? undefined : [user];
}

function losersBy(rule: Rule, write: WriteRecord, gone: ReadonlySet<string>): Losers {
  if (rule.kind === "rows") {
    return byColumns(rule.binding, write);
  }
  if (rule.kind === "members") {
    return byMembership(rule, write, gone);
  }
  // The row that memberships are on. One that is there still has them all.
  return write.op === "delete" || write.before !== undefined ? NOBODY_KNOWS : undefined;
}

/** True for a row that is new for sure: nobody had anything of it. */
function isNew({ op, before, mayHaveExisted }: WriteRecord): boolean {
  return op === "create" && before === undefined && mayHaveExisted !== true;
}

/**
 * What writes may have taken, by the policies in `bindings`. The levels that
 * `cache` keeps of those rows are dropped at once, or a page could be let in
 * from memory.
 */
export function createFindTaken(
  bindings: ReadonlyMap<string, Binding>,
  cache: AccessCache | undefined,
): FindTaken {
  const rules = rulesByModel(bindings);
  /** Whom a deleted row names by its id alone. The rules leave out a policy that reads no other column. */
  const ownersOf = ({ op, model, id }: WriteRecord): string[] =>
    op !== "delete" || keyInName(id) !== undefined
      ? []
      : [...bindings.values()]
          .filter((binding) => binding.model === modelKey(model))
          .flatMap(({ policy }) => [...(policy.names?.({ id }).keys() ?? [])]);

  return (writes): Taken => {
    const changes = new Changes();
    const users = new Set<string>();
    const gone = new Set(
      writes.filter(({ op }) => op === "delete").map(({ model, id }) => rowKey(model, id)),
    );
    const taking = writes.filter((write) => {
      if (isNew(write)) {
        return false;
      }
      const owners = ownersOf(write);
      let takes = owners.length > 0;
      const losers = [...owners];
      for (const rule of rules.get(modelKey(write.model)) ?? []) {
        const some = losersBy(rule, write, gone);
        if (some !== undefined) {
          takes = true;
          losers.push(...some);
          apply(rule, write, cache, changes);
        }
      }
      for (const user of losers) {
        users.add(user);
      }
      return takes;
    });
    return { writes: taking, changes: changes.all, users };
  };
}
