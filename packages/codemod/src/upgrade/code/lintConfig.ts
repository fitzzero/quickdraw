// What an app says to oxlint about a rule in one file: in its config, on top of the one
// of quickdraw's that it extends, and in the file's own comments. In a config the last
// override that matches the file and names the rule wins, then the config's own
// `rules`, then quickdraw's.

import { posix } from "node:path";
import { type SourceFile, ts } from "ts-morph";
import type { UpgradeApp } from "../app";

interface Rules {
  readonly rules?: Readonly<Record<string, unknown>>;
}

interface Oxlint extends Rules {
  readonly overrides?: readonly (Rules & { readonly files?: readonly string[] })[];
  readonly ignorePatterns?: readonly string[];
  readonly settings?: { readonly quickdraw?: { readonly baseline?: string } };
}

/** What `quickdraw-lint baseline` writes: the violations an app keeps for now, by file and rule. */
type Baseline = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

/** An oxlint config of the app that extends quickdraw's. */
export interface LintConfig {
  /** Its folder from the app's root, with a slash at its end; "" for the root. */
  readonly folder: string;
  readonly config: Oxlint;
  /** The files that its baseline has something for, by their paths from the config's folder. */
  readonly baseline: Baseline;
}

/** JSON with comments and trailing commas, `undefined` when it can't be read. */
function parse(file: string, text: string | undefined): unknown {
  const { config } = ts.parseConfigFileTextToJson(file, text ?? "") as { config?: unknown };
  return typeof config === "object" && config !== null ? config : undefined;
}

/** The oxlint configs that extend one of quickdraw's. */
export function lintConfigs(app: UpgradeApp): LintConfig[] {
  return app.files
    .filter((file) => /\.jsonc?$/u.test(file))
    .flatMap((file) => {
      const text = app.read(file);
      const extendsIt = /@fitzzero\/quickdraw-lint\/oxlint\.\w+\.jsonc/u.test(text ?? "");
      const config = extendsIt ? (parse(file, text) as Oxlint | undefined) : undefined;
      if (config === undefined) {
        return [];
      }
      const folder = file.slice(0, -posix.basename(file).length);
      const name = config.settings?.quickdraw?.baseline ?? ".quickdraw-lint-baseline.json";
      const path = posix.join(folder, name);
      const baseline = parse(path, app.read(path)) as { files?: Baseline } | undefined;
      return [{ folder, config, baseline: baseline?.files ?? {} }];
    });
}

/** Whether one of oxlint's globs matches `path`. One without a slash matches in any folder. */
export function matches(glob: string, path: string): boolean {
  const pattern = glob.includes("/") ? glob.replace(/^\.?\//u, "") : `**/${glob}`;
  return posix.matchesGlob(path, pattern) || posix.matchesGlob(path, `${pattern}/**`);
}

/** The setting of a rule, named with or without its plugin: `max-lines`, `eslint/max-lines`. */
function settingIn({ rules }: Rules, rule: string): unknown {
  return rules?.[rule] ?? rules?.[`eslint/${rule}`];
}

/**
 * The most that `rule` allows in the file at `path`, when quickdraw's config decides
 * that it holds there. `undefined` when the app has it off, or an override of its own.
 */
export function limitOf(
  { config }: LintConfig,
  { rule, limit }: { readonly rule: string; readonly limit: number },
  path: string,
): number | undefined {
  const isOwn = (config.overrides ?? []).some(
    (override) =>
      settingIn(override, rule) !== undefined &&
      (override.files ?? []).some((glob) => matches(glob, path)),
  );
  if (isOwn || (config.ignorePatterns ?? []).some((glob) => matches(glob, path))) {
    return undefined;
  }
  const setting = settingIn(config, rule);
  const [severity, options] = Array.isArray(setting) ? (setting as unknown[]) : [setting];
  if (severity === "off" || severity === "allow" || severity === 0) {
    return undefined;
  }
  const max =
    typeof options === "number" ? options : (options as { max?: unknown } | undefined)?.max;
  return typeof max === "number" ? max : limit;
}

/** What a comment starts with that turns a rule off or on: `// oxlint-disable-next-line`. */
const DIRECTIVE = /\/([*/])\s*(?:oxlint|eslint)-(disable|enable)(-next-line|-line)?(?![\w-])/gu;

/** A rule's name without its plugin, which a comment can write in several ways or leave out. */
function shortName(rule: string): string {
  return rule.trim().split("/").at(-1) ?? "";
}

/** Whether a comment in `file` turns `rule` off at `line`. */
export function isOffAt(file: SourceFile, rule: string, line: number): boolean {
  const text = file.getFullText();
  let isOff = false;
  for (const match of text.matchAll(DIRECTIVE)) {
    const [start, kind, action, only] = match;
    const from = match.index + start.length;
    const end = text.indexOf(kind === "*" ? "*/" : "\n", from);
    // Its rules, up to the reason: `max-lines, import/max-dependencies -- why`.
    const [list = ""] = text.slice(from, end === -1 ? undefined : end).split("--");
    const names = list.split(",").map(shortName);
    if (list.trim() !== "" && !names.includes(shortName(rule))) {
      continue;
    }
    const at = file.getLineAndColumnAtPos(end === -1 ? text.length : end).line;
    if (only === undefined) {
      isOff = at <= line ? action === "disable" : isOff;
    } else if (line === (only === "-line" ? at : at + 1)) {
      return true;
    }
  }
  return isOff;
}
