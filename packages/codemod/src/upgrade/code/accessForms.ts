// Which row an access form checks. This is the rule of quickdraw's
// `server/access/rowless.ts`, without the forms that check none and were refused in 5.0.0
// too: `"public"`, `"authenticated"` and `{ service }`.

import { Node } from "ts-morph";
import type { UpgradeApp } from "../app";
import { firstOf } from "./names";
import { coreName } from "./quickdraw";
import { contractOf, type Service } from "./services";
import {
  isFunction,
  optionIn,
  resultOf,
  type Setting,
  setTo,
  shownAs,
  textOf,
  withOneValue,
} from "./values";

const UNCLEAR = "may check another row: a part of it is built somewhere else";

/** What `{ scope, of, id }` checks, `undefined` for the row that `id` names. */
function scoped(app: UpgradeApp, form: Setting, service: Service): string | undefined {
  const [of, id] = [
    withOneValue(optionIn(app, form, "of")),
    withOneValue(optionIn(app, form, "id")),
  ];
  if (of.state === "hidden" || id.state === "hidden") {
    return UNCLEAR;
  }
  const other = setTo(of);
  const contract = contractOf(app, other);
  // A contract that the code doesn't show is still the service's own by its name.
  const isOwn =
    contract === undefined
      ? other !== undefined && other.getText() === service.named?.getText()
      : contract === service.contract;
  return isOwn && textOf(app, setTo(id)) === "id"
    ? undefined
    : `checks a row of \`${other?.getText() ?? "another contract"}\``;
}

/** What `{ entry, id }` checks, `undefined` for the row that `id` names. */
function keyed(app: UpgradeApp, form: Setting): string | undefined {
  const key = withOneValue(optionIn(app, form, "id"));
  if (key.state === "hidden") {
    return UNCLEAR;
  }
  const name = textOf(app, setTo(key));
  // A function names the row in code, which quickdraw takes as it is.
  if (key.state === "missing" || name === "id" || isFunction(resultOf(app, key.value))) {
    return undefined;
  }
  return name === undefined
    ? `may check another row: the code doesn't show what \`${key.value?.getText() ?? ""}\` is`
    : `checks the row that \`${name}\` names`;
}

/** What `form`, an access form of `service`, checks when it isn't the row that `id` names. */
export function checksOther(
  app: UpgradeApp,
  form: Setting,
  service: Service,
  depth = 6,
): string | undefined {
  const made = shownAs(app, form);
  const { value } = made;
  if (Node.isConditionalExpression(value) && depth > 0) {
    return firstOf([value.getWhenTrue(), value.getWhenFalse()], (it) =>
      checksOther(app, { value: it, from: made.from }, service, depth - 1),
    );
  }
  if (Node.isStringLiteral(value)) {
    return undefined;
  }
  if (Node.isCallExpression(value) && coreName(app, value.getExpression()) === "custom") {
    return "is `custom(...)`, which checks no row";
  }
  if (!Node.isObjectLiteralExpression(value)) {
    return `is \`${form.value?.getText().split("\n")[0] ?? ""}\`, which the code doesn't show here`;
  }
  const [scope, entry] = [optionIn(app, form, "scope"), optionIn(app, form, "entry")];
  if (scope.state === "there") {
    return scoped(app, form, service);
  }
  if (entry.state === "there") {
    return keyed(app, form);
  }
  return scope.state === "hidden" || entry.state === "hidden"
    ? "is built somewhere else: look which row it checks"
    : undefined;
}
