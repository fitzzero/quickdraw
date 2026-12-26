// A list with `scopeAccess: "self"` on a service with an access policy: it has only the
// rows that its user may read, and opening it costs what the policy reads.

import { Node } from "ts-morph";
import type { UpgradeApp } from "../app";
import { coreName } from "../code/quickdraw";
import {
  aboutPolicy,
  definedIn,
  definitionOf,
  type Member,
  type Service,
  serviceName,
  servicesOf,
} from "../code/services";
import { onEveryPath, optionIn, setTo, textOf, valueOf } from "../code/values";
import type { Finding, UpgradeNote } from "../notes";

/**
 * Whether the policy is `owner(column)` for the column that the list is by: then all of
 * its rows are its user's own, and the policy reads nothing to know that.
 */
function isByOwner(app: UpgradeApp, { call }: Service, declared: Member | undefined): boolean {
  const policy = valueOf(app, setTo(definitionOf(app, call, "access")));
  const column = declared && textOf(app, setTo(optionIn(app, declared, "scope")));
  return (
    Node.isCallExpression(policy) &&
    coreName(app, policy.getExpression()) === "owner" &&
    column !== undefined &&
    textOf(app, policy.getArguments()[0]) === column
  );
}

function findingsOf(app: UpgradeApp, service: Service): Finding[] {
  const { call, contract } = service;
  const policy = aboutPolicy(app, service);
  if (policy === undefined) {
    return [];
  }
  const of = `of \`${serviceName(app, service)}\``;
  const { members, hidden } = definedIn(app, call, "collections");
  const declared = contract && definedIn(app, contract, "collections");
  const isOwn = (name: string): boolean =>
    isByOwner(
      app,
      service,
      declared?.members.find((it) => it.name === name),
    );
  const lists = members
    .filter(({ name }) => !isOwn(name))
    .flatMap((member) => {
      const self = optionIn(app, member, "scopeAccess").state;
      // Each list has either an `anchor` or this.
      const anchor = onEveryPath(optionIn(app, member, "anchor"));
      if (self === "missing" || anchor.state === "there") {
        return [];
      }
      const unseen = 'the code doesn\'t show whether it has `scopeAccess: "self"`';
      const list = `\`${member.name}\` ${of}`;
      return [app.at(member.node, self === "hidden" ? `${list}: ${unseen}` : `${list}${policy}`)];
    });
  // The contract can show that none is left which could be out of sight.
  const isAll =
    declared?.hidden.length === 0 &&
    declared.members.every(({ name }) => isOwn(name) || members.some((it) => it.name === name));
  const unseen = `the code doesn't show which lists ${of} are here: look for one with \`scopeAccess: "self"\``;
  return [...lists, ...(isAll ? [] : hidden.map((node) => app.at(node, unseen)))];
}

export const selfListPolicy: UpgradeNote = {
  id: "self-list-policy",
  title: "A user's own list has only the rows that they may read",
  todo: "Look whether everybody still sees all of their list: a row that the service's policy gives them no `Read` on is left out now. A budget for opening the list (`expectBudget`) can be a statement higher, for what the policy reads: accept that with `QD_ALLOW_BUDGET_GROWTH=1`.",
  detect: (app) => servicesOf(app).flatMap((service) => findingsOf(app, service)),
};
