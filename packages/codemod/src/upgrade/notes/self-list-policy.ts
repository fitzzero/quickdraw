// A list with `scopeAccess: "self"` on a service with an access policy: it has only the
// rows that its user may read, and opening it costs what the policy reads.

import { Node } from "ts-morph";
import type { UpgradeApp } from "../app";
import { coreName } from "../code/quickdraw";
import { contractName, definedIn, definitionOf, type Service, servicesOf } from "../code/services";
import { optionOf, setTo, textOf, valueOf } from "../code/values";
import type { Finding, UpgradeNote } from "../notes";

/**
 * Whether the policy is `owner(column)` for the column that the list is by: then all of
 * its rows are its user's own, and the policy reads nothing to know that.
 */
function isByOwner(app: UpgradeApp, { call, contract }: Service, list: string): boolean {
  const policy = valueOf(app, setTo(definitionOf(app, call, "access")));
  if (contract === undefined || !Node.isCallExpression(policy)) {
    return false;
  }
  const declared = definedIn(app, contract, "collections").members.find(
    ({ name }) => name === list,
  );
  const column = textOf(app, setTo(optionOf(app, declared?.value, "scope")));
  return (
    coreName(app, policy.getExpression()) === "owner" &&
    column !== undefined &&
    textOf(app, policy.getArguments()[0]) === column
  );
}

function findingsOf(app: UpgradeApp, service: Service): Finding[] {
  const { call, named, contract } = service;
  const name = contract === undefined ? named?.getText() : contractName(app, contract);
  const of = `of \`${name ?? ""}\``;
  const { members, hidden } = definedIn(app, call, "collections");
  const lists = members
    .filter((list) => !isByOwner(app, service, list.name))
    .flatMap((list) => {
      const self = optionOf(app, list.value, "scopeAccess").state;
      // `"self"` is its only value, and a list has either that or an `anchor`.
      if (self === "missing" || optionOf(app, list.value, "anchor").state === "there") {
        return [];
      }
      const doubt = ': the code doesn\'t show whether it has `scopeAccess: "self"`';
      return [app.at(list.node, `\`${list.name}\` ${of}${self === "hidden" ? doubt : ""}`)];
    });
  // The contract can show that no list is left which could be out of sight.
  const declared = contract && definedIn(app, contract, "collections");
  const isAll =
    declared?.hidden.length === 0 &&
    declared.members.every(
      (list) => isByOwner(app, service, list.name) || members.some((it) => it.name === list.name),
    );
  const unseen = `the code doesn't show which lists ${of} are here: look for one with \`scopeAccess: "self"\``;
  return [...lists, ...(isAll ? [] : hidden.map((node) => app.at(node, unseen)))];
}

export const selfListPolicy: UpgradeNote = {
  id: "self-list-policy",
  title: "A user's own list has only the rows that they may read",
  todo: "Look whether everybody still sees all of their list: a row that the service's policy gives them no `Read` on is left out now. A budget for opening the list (`expectBudget`) can be a statement higher, for what the policy reads: accept that with `QD_ALLOW_BUDGET_GROWTH=1`.",
  detect: (app) =>
    servicesOf(app)
      .filter(({ call }) => definitionOf(app, call, "access").state !== "missing")
      .flatMap((service) => findingsOf(app, service)),
};
