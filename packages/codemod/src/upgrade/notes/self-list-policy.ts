// A list with `scopeAccess: "self"` on a service with an access policy: it has only the
// rows that its user may read, and opening it costs what the policy reads.

import { Node } from "ts-morph";
import type { UpgradeApp } from "../app";
import { coreName } from "../code/quickdraw";
import { contractName, definedIn, definitionOf, type Service, servicesOf } from "../code/services";
import { optionOf, setTo, textOf, valueOf } from "../code/values";
import type { UpgradeNote } from "../notes";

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

export const selfListPolicy: UpgradeNote = {
  id: "self-list-policy",
  title: "A user's own list has only the rows that they may read",
  todo: "Look whether everybody still sees all of their list: a row that the service's policy gives them no `Read` on is left out now. A budget for opening the list (`expectBudget`) can be a statement higher, for what the policy reads: accept that with `QD_ALLOW_BUDGET_GROWTH=1`.",
  detect: (app) =>
    servicesOf(app)
      .filter(({ call }) => definitionOf(app, call, "access").state !== "missing")
      .flatMap((service) => {
        const { call, named, contract } = service;
        const name = contract === undefined ? named?.getText() : contractName(app, contract);
        return definedIn(app, call, "collections")
          .members.filter(
            ({ value }) => textOf(app, setTo(optionOf(app, value, "scopeAccess"))) === "self",
          )
          .filter((list) => !isByOwner(app, service, list.name))
          .map((list) => app.at(list.node, `\`${list.name}\` of \`${name ?? ""}\``));
      }),
};
