// The development sign-ins, `devCredentials` and the mock provider, need `NODE_ENV`
// to say `development` or `test`: with any other value, or none, the server doesn't
// start or doesn't offer them.

import { posix } from "node:path";
import { isTestFile } from "../../project";
import type { UpgradeApp } from "../app";
import { callsOf, propertiesCalled } from "../code/quickdraw";
import type { Finding, UpgradeNote } from "../notes";

/** The variables that turn a development sign-in on: quickdraw's own, and the one its guide uses. */
const FLAGS = ["ENABLE_MOCK_OAUTH", "ENABLE_DEV_CREDENTIALS"];

const MOCKS = ["mock", "createMockOAuthProvider", "registerMockOAuthProvider"];

/** Env files that git doesn't have, which an app can still get its environment from. */
const IGNORED = [".env", ".env.local", ".env.development", ".env.development.local"];

/** Where the code signs somebody in for development. Tests run with `NODE_ENV=test`. */
function signIns(app: UpgradeApp): Finding[] {
  const places = [
    ...propertiesCalled(app, "devCredentials"),
    ...MOCKS.flatMap((name) => callsOf(app, name)),
  ];
  return places
    .map((node) => app.at(node, "no env file sets `NODE_ENV=development`"))
    .filter(({ file }) => !isTestFile(file));
}

function isEnvFile(file: string): boolean {
  const name = posix.basename(file);
  return /^\.env|^env\.|\.env$/u.test(name) && !/\.[cm]?[jt]sx?$/u.test(name);
}

interface EnvFile {
  readonly file: string;
  readonly lines: readonly string[];
}

function envFiles(app: UpgradeApp): EnvFile[] {
  const folders = app.files
    .filter((file) => posix.basename(file) === "package.json")
    .map((file) => posix.dirname(file));
  const ignored = folders.flatMap((folder) => IGNORED.map((name) => posix.join(folder, name)));
  return [...new Set([...app.files.filter(isEnvFile), ...ignored])].flatMap((file) => {
    const text = app.read(file);
    return text === undefined ? [] : [{ file, lines: text.split("\n") }];
  });
}

/** What a line like `export NAME="value"  # comment` sets `name` to. */
function valueIn(line: string, name: string): string | undefined {
  const [, value] =
    new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=\\s*["']?([^"'\\s#]*)`, "u").exec(line) ?? [];
  return value;
}

/** Whether an env file sets `NODE_ENV` to `value`. */
function sets({ lines }: EnvFile, value: string): boolean {
  return lines.some((line) => valueIn(line, "NODE_ENV") === value);
}

/**
 * Whether something of the app sets `NODE_ENV` for development: an env file, a `dev` script
 * or compose. An env file with `NODE_ENV=test` is for tests, and says nothing about that.
 */
function isSet(app: UpgradeApp, files: readonly EnvFile[]): boolean {
  if (files.some((file) => sets(file, "development"))) {
    return true;
  }
  const elsewhere =
    /"(?:[\w-]+:)*dev(?::[\w-]+)*"\s*:\s*"[^"]*NODE_ENV=development|NODE_ENV["']?\s*[:=]\s*["']?development/u;
  return app.files
    .filter((file) => /(?:^|\/)(?:package\.json|(?:docker-)?compose[^/]*\.ya?ml)$/u.test(file))
    .some((file) => elsewhere.test(app.read(file) ?? ""));
}

export const devSignInEnv: UpgradeNote = {
  id: "dev-sign-in-env",
  title: "Development sign-ins need `NODE_ENV=development`",
  todo: "Set it wherever development gets its environment: the env files, a `dev` script or the shell. Without it, `socketAuth` with `devCredentials` stops the start, and the mock provider offers nothing. In production, leave `NODE_ENV=production` as it is and both sign-ins off.",
  detect: (app) => {
    const code = signIns(app);
    const files = envFiles(app);
    if (code.length === 0 || isSet(app, files)) {
      return [];
    }
    const flags = files
      .filter((file) => !sets(file, "test"))
      .flatMap(({ file, lines }): Finding[] => {
        const line = lines.findIndex((it) =>
          FLAGS.some((flag) => /^(?:true|1|yes|on)$/iu.test(valueIn(it, flag) ?? "")),
        );
        const detail = "turns a development sign-in on, and the file sets no `NODE_ENV`";
        return line === -1 ? [] : [{ file, line: line + 1, detail }];
      });
    return flags.length > 0 ? flags : code;
  },
};
