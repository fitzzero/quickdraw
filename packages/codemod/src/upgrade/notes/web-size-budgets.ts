// The web app's plain `.ts` modules that are over the size budgets of quickdraw's lint
// config. They were lifted for all of `apps/web`, and are for its components only now.
// Counted as oxlint does: lines without the empty ones and those with nothing but a
// comment, and an import's module once.

import { type ImportDeclaration, Node, type SourceFile, ts } from "ts-morph";
import type { UpgradeApp } from "../app";
import { isOffAt, limitOf, type LintConfig, lintConfigs, matches } from "../code/lintConfig";
import { moduleOf } from "../code/names";
import { isAnyFunction } from "../code/values";
import type { Finding, UpgradeNote } from "../notes";

/** A rule, the name that a baseline has for it, and the most that quickdraw's config allows. */
interface Budget {
  readonly rule: string;
  readonly code: string;
  readonly limit: number;
}

const LINES: Budget = { rule: "max-lines", code: "eslint(max-lines)", limit: 500 };
const FUNCTION: Budget = {
  rule: "max-lines-per-function",
  code: "eslint(max-lines-per-function)",
  limit: 80,
};
const IMPORTS: Budget = {
  rule: "import/max-dependencies",
  code: "eslint-plugin-import(max-dependencies)",
  limit: 10,
};

/** Where quickdraw's config leaves the budgets off: components, and the tests as it knows them. */
const NOT_HELD = ["**/*.tsx", "**/__tests__/**", "**/*.test.ts", "**/*.test-d.ts"];

/** Whether the budgets hold for the file at `path` since they hold for a web app too. */
function isWebModule(path: string): boolean {
  return matches("**/apps/web/**", path) && !NOT_HELD.some((glob) => matches(glob, path));
}

/** The numbers of the lines that have code on them, from 1. */
function codeLines(file: SourceFile): Set<number> {
  const source = file.compilerNode;
  const texts = source.text.split(/\r\n|\r|\n/u);
  const lines = new Set<number>();
  const visit = (node: ts.Node): void => {
    if (ts.isJSDoc(node)) {
      return;
    }
    const children = node.getChildren(source);
    if (children.length > 0) {
      children.forEach(visit);
      return;
    }
    if (node.getEnd() === node.getStart(source)) {
      return;
    }
    const first = source.getLineAndCharacterOfPosition(node.getStart(source)).line;
    const last = source.getLineAndCharacterOfPosition(node.getEnd()).line;
    for (let line = first; line <= last; line += 1) {
      // A text over several lines can have empty ones.
      if ((texts[line] ?? "").trim() !== "") {
        lines.add(line + 1);
      }
    }
  };
  visit(source);
  return lines;
}

/** The first import of each module that the file imports something from. */
function importedModules(file: SourceFile): ImportDeclaration[] {
  const modules = new Map<string, ImportDeclaration>();
  for (const declaration of file.getImportDeclarations()) {
    const from = moduleOf(declaration);
    const isNew = from !== undefined && !modules.has(from);
    if (isNew && declaration.getImportClause() !== undefined) {
      modules.set(from, declaration);
    }
  }
  return [...modules.values()];
}

/** Whether a function is called right where it's written, which oxlint leaves out. */
function isCalledInPlace(fn: Node): boolean {
  const wrapped = fn.getParentWhile((parent) => Node.isParenthesizedExpression(parent)) ?? fn;
  const call = wrapped.getParent();
  return Node.isCallExpression(call) && call.getExpression() === wrapped;
}

/** What to call a function: its own name, or that of the variable or property that holds it. */
function functionName(fn: Node): string {
  const holder = Node.isArrowFunction(fn) || Node.isFunctionExpression(fn) ? fn.getParent() : fn;
  const name = Node.hasName(holder ?? fn) ? (holder as Node & { getName(): string }).getName() : "";
  return name === "" ? "a function" : `\`${name}\``;
}

/** What of a file is over what the config allows there. */
function overIn(app: UpgradeApp, lint: LintConfig, file: SourceFile, path: string): Finding[] {
  const kept = lint.baseline[path] ?? {};
  const most = ({ rule, code, limit }: Budget): number =>
    (code in kept ? undefined : limitOf(lint, { rule, limit }, path)) ?? Number.POSITIVE_INFINITY;
  const found: Finding[] = [];
  // `line` is where oxlint reports it, which is where a comment has to turn it off.
  const report = (node: Node, line: number, what: string, budget: Budget): void => {
    if (!isOffAt(file, budget.rule, line)) {
      found.push(app.at(node, `${what}, over ${String(most(budget))} (\`${budget.rule}\`)`));
    }
  };
  const modules = importedModules(file);
  const over = modules[most(IMPORTS)]?.getModuleSpecifier();
  if (over !== undefined) {
    const what = `imports ${String(modules.length)} modules`;
    report(over, over.getStartLineNumber(), what, IMPORTS);
  }
  // Nothing is over a budget of lines when the whole file isn't.
  if (file.getEndLineNumber() <= Math.min(most(LINES), most(FUNCTION))) {
    return found;
  }
  const lines = codeLines(file);
  if (lines.size > most(LINES)) {
    report(file, file.getEndLineNumber(), `has ${String(lines.size)} lines`, LINES);
  }
  file.forEachDescendant((node) => {
    // An overload has no body, and oxlint doesn't count it.
    const isWritten = Node.isBodied(node) || (Node.isBodyable(node) && node.hasBody());
    if (!isAnyFunction(node) || !isWritten || isCalledInPlace(node)) {
      return;
    }
    const [first, last] = [node.getStartLineNumber(), node.getEndLineNumber()];
    const own = [...lines].filter((line) => line >= first && line <= last).length;
    if (own > most(FUNCTION)) {
      report(node, first, `${functionName(node)} has ${String(own)} lines`, FUNCTION);
    }
  });
  return found;
}

export const webSizeBudgets: UpgradeNote = {
  id: "web-size-budgets",
  title: "Lint's size budgets hold for the web app's plain `.ts` modules",
  todo: "Keep them as they are with `bunx quickdraw-lint baseline`, which takes everything that lint reports now, and lint with `quickdraw-lint check` from then on. Or split them up.",
  detect: (app) => {
    const configs = lintConfigs(app);
    return app.sources.flatMap((file): Finding[] => {
      const { file: path } = app.at(file);
      // The one nearest above the file is the one that lints it.
      const [lint] = configs
        .filter(({ folder }) => path.startsWith(folder))
        .toSorted((a, b) => b.folder.length - a.folder.length);
      return lint !== undefined && isWebModule(path)
        ? overIn(app, lint, file, path.slice(lint.folder.length))
        : [];
    });
  },
};
