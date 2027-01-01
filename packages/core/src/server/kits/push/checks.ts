// What `push.service` is given, checked as the service is defined: a contract
// with the kit's methods, and the options. TypeScript has looked at them before.
// An app in JavaScript, or one that reads them from somewhere, hears of a mistake
// here, and not at the first notification.

import { adminSpecOf } from "../../../contract/kits/admin";
import { PUSH_METHODS, pushSpecOf, type PushMethodName } from "../../../contract/kits/push";
import { isWholeContract, NEEDS_WHOLE_CONTRACT } from "../../service";
import { PUSH_MODEL } from "./tables";
import type { PushServiceOptions } from "./types";

/** The options of a service, for whatever model and kinds of principal. */
export type GivenOptions = PushServiceOptions<string, string> & { readonly model: string };

const KNOWN: readonly (keyof PushServiceOptions)[] = [
  "model",
  "kinds",
  "transport",
  "hosts",
  "isUserOnline",
  "evenWhenOpen",
  "icon",
  "badge",
  "maxBodyLength",
  "testNotification",
  "displayName",
];

type Fail = (message: string) => never;
type UnknownRecord = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether `value` is a host as `isPushServiceUrl` takes it: `push.example.com`, or `*.example.com`. */
function isHost(value: unknown): boolean {
  const name = typeof value === "string" ? value.replace(/^\*\./u, "") : "";
  // Anything else than a name on its own, such as a path or a port, isn't in the host that comes out
  return URL.canParse(`https://${name}`) && new URL(`https://${name}`).hostname === name;
}

/** Which options have to be what, when they're given. */
const CHECKS: readonly (readonly [
  name: keyof PushServiceOptions,
  is: (value: unknown) => boolean,
  what: string,
])[] = [
  ["model", (value) => typeof value === "string" && value !== "", "the name of a model"],
  ["transport", (value) => typeof value === "function", "a function of (subscription, payload)"],
  [
    "hosts",
    (value) => Array.isArray(value) && value.every(isHost),
    'a list of hosts, such as "push.example.com" and "*.example.com"',
  ],
  ["isUserOnline", (value) => typeof value === "function", "a function of (userId)"],
  ["evenWhenOpen", (value) => typeof value === "boolean", "true or false"],
  ["icon", (value) => value === null || typeof value === "string", "an address, or null"],
  ["badge", (value) => value === null || typeof value === "string", "an address, or null"],
  [
    "maxBodyLength",
    (value) => Number.isSafeInteger(value) && (value as number) > 0,
    "a number of characters",
  ],
  ["testNotification", isRecord, "{ title?, body?, url?, tag?, icon?, badge? }"],
];

/** `options`, when there is nothing wrong with them, and their `model` in any case. */
export function checkPushOptions(options: unknown, fail: Fail): GivenOptions {
  if (options !== undefined && !isRecord(options)) {
    fail(`options must be { ${KNOWN.map((name) => `${name}?`).join(", ")} }`);
  }
  const given: UnknownRecord = options ?? {};
  const unknown = Object.keys(given).find((key) => !KNOWN.some((name) => name === key));
  if (unknown !== undefined) {
    fail(`options has an unknown key "${unknown}"; the options are ${KNOWN.join(", ")}`);
  }
  for (const [name, is, what] of CHECKS) {
    if (given[name] !== undefined && !is(given[name])) {
      fail(`${name} must be ${what}`);
    }
  }
  return { ...given, model: (given.model as string | undefined) ?? PUSH_MODEL };
}

/** What a contract has of the kit. */
export interface KitMethods {
  readonly names: readonly PushMethodName[];
  /** Whether it has an admin screen, whose methods the admin kit implements. */
  readonly hasAdmin: boolean;
}

/** Which methods of the kit `contract` has. Fails for one that `push.contract` didn't make. */
export function checkPushContract(contract: unknown, fail: Fail): KitMethods {
  if (!isWholeContract(contract)) {
    fail(NEEDS_WHOLE_CONTRACT);
  }
  // A page calls them by their names, so a method of the kit under another name is none
  const names = PUSH_METHODS.filter((name) => pushSpecOf(contract.methods[name]) === name);
  if (!names.includes("subscribePush") || !names.includes("unsubscribePush")) {
    fail(
      `${contract.name} has no methods of push.contract: spread ...push.contract() into its methods`,
    );
  }
  const hasAdmin = Object.values(contract.methods).some((def) => adminSpecOf(def) !== undefined);
  if (hasAdmin && contract.entity === undefined) {
    fail(
      `${contract.name} has an admin screen and no entity: give the contract entity: push.entity`,
    );
  }
  return { names, hasAdmin };
}
