// `quickdraw-lint baseline`: runs oxlint with the app's own config and
// records the fingerprint of every violation it reports (the rule, the file
// and a hash of the violating line's trimmed text), the quickdraw rules' and
// oxlint's own alike, in `.quickdraw-lint-baseline.json` (format in
// `../plugin/baseline.mjs`). The quickdraw rules, given that file through
// their `baseline` option or `settings.quickdraw.baseline`, then report only
// violations it does not record; `quickdraw-lint check` (./check.mjs) does
// the same for every other rule. Run it again when `no-unused-baseline`
// warns, so the file shrinks.
//
// oxlint runs with QUICKDRAW_LINT_BASELINE=ignore, so the baseline being
// replaced hides nothing from the new one. oxlint has already dropped the
// reports disable directives cover, and the rules skip them the same way. A
// file oxlint cannot parse is never recorded: no baseline holds a syntax
// error.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  BASELINE_ENV,
  BASELINE_FILE,
  BASELINE_VERSION,
  baselineKey,
  fingerprint,
  sourceLines,
} from "../plugin/baseline.mjs";

export const USAGE = `Usage: quickdraw-lint baseline [options] [paths...]

Runs oxlint over the paths (default: the current directory) and records a
fingerprint for each violation of every rule, oxlint's own included (rule,
file, and a hash of the line's text). The quickdraw rules given the file
(the "baseline" option, or settings.quickdraw.baseline) then report only
violations it does not record, and so does every rule under
quickdraw-lint check.

Options:
  -c, --config <file>   oxlint config to use (default: oxlint's own lookup)
  -o, --output <file>   baseline file to write (default: ${BASELINE_FILE})
      --plugin <name>   the name the quickdraw plugin is loaded under (default: quickdraw)
      --type-aware      run oxlint's type-aware rules too (needs oxlint-tsgolint)
      --type-check      report TypeScript's own errors too
      --tsconfig <file> the tsconfig oxlint reads (default: oxlint's own lookup)
  -h, --help            show this help

Record with the options the app lints with: a baseline written without
--type-aware holds none of the type-aware rules' violations.
`;

/**
 * The oxlint script installed for `cwd`, found the way Node finds the
 * package (oxlint's export map does not expose its package.json).
 */
export function findOxlint(cwd) {
  const require = createRequire(path.join(cwd, "package.json"));
  for (const directory of require.resolve.paths("oxlint") ?? []) {
    const manifest = path.join(directory, "oxlint", "package.json");
    if (fs.existsSync(manifest)) {
      const { bin } = JSON.parse(fs.readFileSync(manifest, "utf8"));
      return path.join(path.dirname(manifest), typeof bin === "string" ? bin : bin.oxlint);
    }
  }
  throw new Error("oxlint is not installed here: add it as a dev dependency first");
}

/**
 * Runs oxlint over `paths` and returns its JSON report; every baseline is
 * ignored unless `ignoreBaselines` is false. `args` are more of oxlint's
 * arguments, passed before the paths.
 */
export function runOxlint({
  cwd,
  config,
  paths = [],
  args: extra = [],
  oxlint = findOxlint(cwd),
  ignoreBaselines = true,
}) {
  const args = [
    oxlint,
    "--format",
    "json",
    ...(config === undefined ? [] : ["--config", config]),
    ...extra,
    ...paths,
  ];
  const env = { ...process.env };
  if (ignoreBaselines) {
    env[BASELINE_ENV] = "ignore";
  } else {
    delete env[BASELINE_ENV];
  }
  const result = spawnSync(process.execPath, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 1024 ** 3,
    env,
  });
  if (result.error !== undefined) {
    throw result.error;
  }
  try {
    return JSON.parse(result.stdout);
  } catch (error) {
    throw new Error(
      `oxlint did not produce a JSON report (exit code ${result.status}):\n${result.stderr || result.stdout}`,
      { cause: error },
    );
  }
}

function sortedObject(entries) {
  return Object.fromEntries([...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** `map.get(key)`, set to `create()` first when missing. */
function entry(map, key, create) {
  if (!map.has(key)) {
    map.set(key, create());
  }
  return map.get(key);
}

/**
 * The fingerprints of the diagnostics in an oxlint JSON report, per file
 * (relative to `directory`, with forward slashes) and rule (`baselineKey`:
 * a rule of the quickdraw plugin, loaded as `plugin`, by its name; any other
 * by its code), each with how many times it occurs. A diagnostic's line
 * comes from the report; the rules number lines the same way (see
 * `sourceLines`).
 */
export function collectFingerprints(report, { cwd, directory, plugin = "quickdraw" }) {
  const files = new Map();
  const sources = new Map();
  for (const diagnostic of report.diagnostics ?? []) {
    const { code, filename } = diagnostic;
    const rule = baselineKey(code, plugin);
    if (rule === null) {
      continue;
    }
    const absolute = path.resolve(cwd, filename);
    const lines = entry(sources, absolute, () => sourceLines(fs.readFileSync(absolute, "utf8")));
    const print = fingerprint(lines.text(diagnostic.labels?.[0]?.span?.line ?? 1));
    const file = path.relative(directory, absolute).split(path.sep).join("/");
    const rules = entry(files, file, () => new Map());
    const prints = entry(rules, rule, () => new Map());
    prints.set(print, (prints.get(print) ?? 0) + 1);
  }
  return sortedObject(
    [...files].map(([file, rules]) => [
      file,
      sortedObject([...rules].map(([rule, prints]) => [rule, sortedObject(prints)])),
    ]),
  );
}

/**
 * Runs oxlint and writes the baseline file. Returns the file's path and how
 * many violations in how many files it records. `args` are more of oxlint's
 * arguments (`--type-aware`, say), passed before the paths.
 */
export function writeBaseline({
  cwd = process.cwd(),
  config,
  output = BASELINE_FILE,
  paths = [],
  args = [],
  plugin,
  oxlint,
}) {
  const file = path.resolve(cwd, output);
  const report = runOxlint({ cwd, config, paths, args, oxlint });
  const files = collectFingerprints(report, { cwd, directory: path.dirname(file), plugin });
  fs.writeFileSync(file, `${JSON.stringify({ version: BASELINE_VERSION, files }, null, 2)}\n`);
  const violations = Object.values(files)
    .flatMap((rules) => Object.values(rules))
    .flatMap((prints) => Object.values(prints))
    .reduce((sum, count) => sum + count, 0);
  return { file, violations, files: Object.keys(files).length };
}

/** The command's options that go to oxlint as given. */
function oxlintArgs(values) {
  return [
    ...(values["type-aware"] === true ? ["--type-aware"] : []),
    ...(values["type-check"] === true ? ["--type-check"] : []),
    ...(values.tsconfig === undefined ? [] : ["--tsconfig", values.tsconfig]),
  ];
}

/** The `baseline` command: returns the process exit code. */
export function main(
  args,
  { cwd = process.cwd(), stdout = process.stdout, stderr = process.stderr, oxlint } = {},
) {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: {
        config: { type: "string", short: "c" },
        output: { type: "string", short: "o" },
        plugin: { type: "string" },
        "type-aware": { type: "boolean" },
        "type-check": { type: "boolean" },
        tsconfig: { type: "string" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (error) {
    stderr.write(`quickdraw-lint baseline: ${error.message}\n\n${USAGE}`);
    return 2;
  }
  if (parsed.values.help === true) {
    stdout.write(USAGE);
    return 0;
  }
  try {
    const result = writeBaseline({
      cwd,
      config: parsed.values.config,
      output: parsed.values.output,
      paths: parsed.positionals,
      args: oxlintArgs(parsed.values),
      plugin: parsed.values.plugin,
      oxlint,
    });
    stdout.write(
      `Wrote ${result.violations} violation(s) in ${result.files} file(s) to ${path.relative(cwd, result.file) || result.file}\n`,
    );
    return 0;
  } catch (error) {
    stderr.write(`quickdraw-lint baseline: ${error.message}\n`);
    return 1;
  }
}
