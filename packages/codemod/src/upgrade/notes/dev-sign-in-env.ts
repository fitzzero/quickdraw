// The development sign-ins, `devCredentials` and the mock provider, need `NODE_ENV`
// to say `development` or `test`: with any other value, or none, the server doesn't
// start or doesn't offer them. With `production` that was so before too.

import { posix } from "node:path";
import { isTestFile } from "../../project";
import type { UpgradeApp } from "../app";
import { packageFolder } from "../code/names";
import { callsOf, isOutside, unseen } from "../code/quickdraw";
import { assignmentsTo, propertiesCalled } from "../code/settings";
import { optionOf } from "../code/values";
import type { Finding, UpgradeNote } from "../notes";

/** The variables that turn a development sign-in on: quickdraw's own, and the one its guide uses. */
const FLAGS = ["ENABLE_MOCK_OAUTH", "ENABLE_DEV_CREDENTIALS"];

const MOCKS = ["mock", "createMockOAuthProvider", "registerMockOAuthProvider"];

/**
 * The env files that a server in development reads together when they're in one folder.
 * git mostly doesn't have them, so they're looked for beside each package.json.
 */
const TOGETHER = [".env", ".env.local", ".env.development", ".env.development.local"];

/** Where the code signs somebody in for development. Tests run with `NODE_ENV=test`. */
function signIns(app: UpgradeApp): Finding[] {
  const places = [
    ...propertiesCalled(app, "devCredentials"),
    ...assignmentsTo(app, "devCredentials").map(({ node }) => node),
    ...MOCKS.flatMap((name) => callsOf(app, name)),
  ].map((node) => app.at(node));
  const hidden = callsOf(app, "socketAuth")
    .filter((call) => isOutside(app, optionOf(app, call.getArguments()[0], "devCredentials")))
    .map((call) => app.at(call, unseen("devCredentials")));
  return [...places, ...hidden].filter(({ file }) => !isTestFile(file));
}

/** What an env file says about the development sign-ins. */
interface EnvFile {
  readonly file: string;
  /** The line that turns one on, from 1, and 0 when none does. */
  readonly flag: number;
  /** What it sets `NODE_ENV` to. */
  readonly nodeEnv: string | undefined;
}

function isEnvFile(file: string): boolean {
  const name = posix.basename(file);
  return /^\.env|^env\.|\.env$/u.test(name) && !/\.[cm]?[jt]sx?$/u.test(name);
}

/** Whether an env file is for tests: it says nothing about development. */
function isForTests(file: string): boolean {
  return posix.basename(file).split(".").includes("test");
}

/** What a line like `export NAME="value"  # comment` sets `name` to. */
function valueIn(line: string, name: string): string | undefined {
  const value = String.raw`["']?(?:\$\{\w+:?-)?([^"'\s#}]*)`;
  return new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=\\s*${value}`, "u").exec(line)?.[1];
}

function envFiles(app: UpgradeApp): EnvFile[] {
  const folders = app.files
    .filter((file) => posix.basename(file) === "package.json")
    .map((file) => posix.dirname(file));
  const ignored = folders.flatMap((folder) => TOGETHER.map((name) => posix.join(folder, name)));
  const isOn = (line: string): boolean =>
    FLAGS.some((flag) => /^(?:true|1|yes|on)$/iu.test(valueIn(line, flag) ?? ""));
  return [...new Set([...app.files.filter(isEnvFile), ...ignored])].flatMap((file) => {
    const lines = app.read(file)?.split("\n") ?? [];
    const nodeEnv = lines.flatMap((line) => valueIn(line, "NODE_ENV") ?? []).at(-1);
    return lines.length === 0 ? [] : [{ file, flag: lines.findIndex(isOn) + 1, nodeEnv }];
  });
}

/** The scripts of a package.json, by their names: none when it's broken. */
function scriptsIn(manifest: string): [string, unknown][] {
  try {
    const { scripts } = (JSON.parse(manifest) ?? {}) as { readonly scripts?: unknown };
    return typeof scripts === "object" && scripts !== null ? Object.entries(scripts) : [];
  } catch {
    return [];
  }
}

/** Whether a script that starts a server for development sets `NODE_ENV`: `dev`, `dev:api`, `watch`. */
function setsInScript(manifest: string): boolean {
  const starts = ["dev", "local", "serve", "start", "watch"];
  return scriptsIn(manifest).some(
    ([name, script]) =>
      name.split(/[:_-]/u).some((part) => starts.includes(part)) &&
      typeof script === "string" &&
      /NODE_ENV=["']?development/u.test(script),
  );
}

/** The files that set `NODE_ENV=development`: env files, a `dev` script and compose. */
function settersOf(app: UpgradeApp, envs: readonly EnvFile[]): string[] {
  const compose = /NODE_ENV["']?\s*[:=]\s*["']?(?:\$\{\w+:?-)?development/u;
  const having = (name: RegExp, sets: (text: string) => boolean): string[] =>
    app.files.filter((file) => name.test(file) && sets(app.read(file) ?? ""));
  return [
    ...envs.filter(({ nodeEnv }) => nodeEnv === "development").map(({ file }) => file),
    ...having(/(?:^|\/)package\.json$/u, setsInScript),
    ...having(/(?:^|\/)(?:docker-)?compose[^/]*\.ya?ml$/u, (text) => compose.test(text)),
  ];
}

/**
 * Whether the server that `file` belongs to surely has what `setter` sets. One env file
 * says nothing about another, unless a server reads both, and what stands in a package
 * says nothing about the server of another package.
 */
function reaches(app: UpgradeApp, setter: string, file: string): boolean {
  if (isEnvFile(setter) && isEnvFile(file)) {
    return (
      posix.dirname(setter) === posix.dirname(file) &&
      [setter, file].every((it) => TOGETHER.includes(posix.basename(it)))
    );
  }
  const [one, other] = [packageFolder(app, setter), packageFolder(app, file)];
  return one.startsWith(other) || other.startsWith(one);
}

/** What is left to do in an env file that turns a sign-in on. */
function inEnvFile(app: UpgradeApp, env: EnvFile, setters: readonly string[]): Finding[] {
  const { file, flag, nodeEnv } = env;
  const isTest = isForTests(file);
  const isSet = !isTest && setters.some((it) => reaches(app, it, file));
  if (nodeEnv === "development" || (nodeEnv === undefined && isSet)) {
    return [];
  }
  const [other] = setters;
  const elsewhere = isTest
    ? ": a test runner sets it itself, and a server that is started for tests needs it here"
    : other === undefined
      ? ""
      : `: look whether the server gets it from \`${other}\``;
  const sets = nodeEnv === undefined ? `no \`NODE_ENV\`${elsewhere}` : `\`NODE_ENV=${nodeEnv}\``;
  return [
    { file, line: flag, detail: `turns a development sign-in on, and the file sets ${sets}` },
  ];
}

/** What is left to do for a sign-in in the code, when no env file for development turns it on. */
function inCode(app: UpgradeApp, place: Finding, setters: readonly string[]): Finding[] {
  if (setters.some((it) => reaches(app, it, place.file))) {
    return [];
  }
  const [other] = setters;
  const detail =
    other === undefined
      ? "no env file sets `NODE_ENV=development`"
      : `only \`${other}\` sets \`NODE_ENV=development\`: look whether the server gets it from there`;
  return [{ detail, ...place }];
}

export const devSignInEnv: UpgradeNote = {
  id: "dev-sign-in-env",
  title: "Development sign-ins need `NODE_ENV=development`",
  todo: "Set it wherever development gets its environment: the env files, a `dev` script or the shell. Without it, `socketAuth` with `devCredentials` stops the start, and the mock provider offers nothing. In production, leave `NODE_ENV=production` as it is and both sign-ins off.",
  detect: (app) => {
    const code = signIns(app);
    if (code.length === 0) {
      return [];
    }
    const envs = envFiles(app);
    const setters = settersOf(app, envs);
    const on = envs.filter(
      ({ flag, nodeEnv }) => flag > 0 && !["test", "production"].includes(nodeEnv ?? ""),
    );
    const isShown = on.some(({ file }) => !isForTests(file));
    return [
      ...on.flatMap((env) => inEnvFile(app, env, setters)),
      ...(isShown ? [] : code.flatMap((place) => inCode(app, place, setters))),
    ];
  },
};
