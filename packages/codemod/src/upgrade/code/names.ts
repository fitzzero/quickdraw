// What a name in the app's code refers to: the declaration that binds it where it
// stands and, through imports, the one in another file. It's read from the syntax
// alone, with no type checker and no node_modules, because an app that is about to
// be upgraded may not compile and may have nothing installed.

import { isBuiltin } from "node:module";
import { posix } from "node:path";
import {
  type ExportDeclaration,
  type ImportDeclaration,
  Node,
  type SourceFile,
  SyntaxKind,
  ts,
} from "ts-morph";
import type { UpgradeApp } from "../app";

const CORE = "@fitzzero/quickdraw-core";

/** Whether `module` is quickdraw's core or one of its entries (`.../server`). */
export function isCore(module: string): boolean {
  return module === CORE || module.startsWith(`${CORE}/`);
}

/**
 * The module that an import or an export names, `undefined` when it names none. An app
 * can have an import that nobody finished, and ts-morph's own way to ask throws on that.
 */
export function moduleOf(declaration: ExportDeclaration | ImportDeclaration): string | undefined {
  const { moduleSpecifier } = declaration.compilerNode;
  return moduleSpecifier !== undefined && ts.isStringLiteral(moduleSpecifier)
    ? moduleSpecifier.text
    : undefined;
}

/** The module in `await import("...")`. */
function awaitedModule(node: Node | undefined): string | undefined {
  return /^await import\(\s*["']([^"']+)["']\s*\)$/u.exec(node?.getText() ?? "")?.[1];
}

/**
 * The module that `binding` has as a whole: `import * as core from "..."`,
 * `export * as core from "..."`, or `const core = await import("...")`.
 */
export function wholeModule(binding: Node | undefined): string | undefined {
  if (Node.isNamespaceExport(binding)) {
    return moduleOf(binding.getFirstAncestorByKindOrThrow(SyntaxKind.ExportDeclaration));
  }
  if (Node.isNamespaceImport(binding)) {
    return moduleOf(binding.getFirstAncestorByKindOrThrow(SyntaxKind.ImportDeclaration));
  }
  return Node.isVariableDeclaration(binding) ? awaitedModule(binding.getInitializer()) : undefined;
}

/** The first answer that `ask` gives for one of `items`. */
export function firstOf<T, R>(items: Iterable<T>, ask: (item: T) => R | undefined): R | undefined {
  for (const item of items) {
    const answer = ask(item);
    if (answer !== undefined) {
      return answer;
    }
  }
  return undefined;
}

/** `declaration`, when its name is `name`, or the part of its pattern that binds it. */
function boundBy(declaration: Node, names: Node, name: string): Node | undefined {
  if (Node.isIdentifier(names)) {
    return names.getText() === name ? declaration : undefined;
  }
  return Node.isObjectBindingPattern(names) || Node.isArrayBindingPattern(names)
    ? firstOf(names.getElements(), (element) =>
        Node.isBindingElement(element) ? boundBy(element, element.getNameNode(), name) : undefined,
      )
    : undefined;
}

/** What `statement` binds as `name`: a declaration, or an import. */
function declaredBy(statement: Node, name: string): Node | undefined {
  if (Node.isVariableStatement(statement) || Node.isVariableDeclarationList(statement)) {
    return firstOf(statement.getDeclarations(), (it) => boundBy(it, it.getNameNode(), name));
  }
  if (Node.isImportDeclaration(statement)) {
    if (statement.getDefaultImport()?.getText() === name) {
      return statement.getImportClause();
    }
    const namespace = statement.getNamespaceImport();
    return namespace?.getText() === name
      ? namespace.getParent()
      : statement
          .getNamedImports()
          .find((it) => (it.getAliasNode() ?? it.getNameNode()).getText() === name);
  }
  const named =
    Node.isFunctionDeclaration(statement) ||
    Node.isClassDeclaration(statement) ||
    Node.isEnumDeclaration(statement) ||
    Node.isTypeAliasDeclaration(statement) ||
    Node.isInterfaceDeclaration(statement);
  return named && statement.getName() === name ? statement : undefined;
}

/** What `scope` itself binds as `name`: its parameters, or the statements right in it. */
function declaredIn(scope: Node, name: string): Node | undefined {
  if (Node.isParametered(scope)) {
    return firstOf(scope.getParameters(), (it) => boundBy(it, it.getNameNode(), name));
  }
  if (
    Node.isSourceFile(scope) ||
    Node.isBlock(scope) ||
    Node.isModuleBlock(scope) ||
    Node.isCaseClause(scope) ||
    Node.isDefaultClause(scope)
  ) {
    return firstOf(scope.getStatements(), (it) => declaredBy(it, name));
  }
  if (Node.isForStatement(scope) || Node.isForOfStatement(scope) || Node.isForInStatement(scope)) {
    const initializer = scope.getInitializer();
    return initializer === undefined ? undefined : declaredBy(initializer, name);
  }
  return undefined;
}

/** The declaration or import that binds the identifier `name` where it stands. */
export function bindingOf(name: Node): Node | undefined {
  for (let scope = name.getParent(); scope !== undefined; scope = scope.getParent()) {
    const found = declaredIn(scope, name.getText());
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}

/** The module and the name that an import, or an export from another module, takes. */
export function importedBy(
  declaration: Node | undefined,
): { readonly module: string; readonly name: string } | undefined {
  if (Node.isImportSpecifier(declaration)) {
    const from = moduleOf(declaration.getImportDeclaration());
    return from === undefined ? undefined : { module: from, name: declaration.getName() };
  }
  if (Node.isImportClause(declaration)) {
    const from = moduleOf(declaration.getFirstAncestorByKindOrThrow(SyntaxKind.ImportDeclaration));
    return from === undefined ? undefined : { module: from, name: "default" };
  }
  if (Node.isExportSpecifier(declaration)) {
    const from = moduleOf(declaration.getExportDeclaration());
    return from === undefined ? undefined : { module: from, name: declaration.getName() };
  }
  // const { setupRedisAdapter } = await import("...")
  if (Node.isBindingElement(declaration)) {
    const from = wholeModule(declaration.getParent().getParent());
    const name = declaration.getPropertyNameNode()?.getText() ?? declaration.getName();
    return from === undefined ? undefined : { module: from, name };
  }
  return undefined;
}

/** The app's sources by their paths, its packages by their names, and what they depend on. */
interface Files {
  readonly byPath: ReadonlyMap<string, SourceFile>;
  /** The name and the folder of each package, with a slash at the end of the folder. */
  readonly packages: readonly { readonly name: string; readonly folder: string }[];
  /** The folders of all packages, the innermost ones first. */
  readonly folders: readonly string[];
  readonly dependencies: ReadonlySet<string>;
}

const known = new WeakMap<UpgradeApp, Files>();

/** What a note reads of a package.json: nothing when it's broken. */
interface Manifest {
  readonly name?: unknown;
  readonly dependencies?: unknown;
  readonly devDependencies?: unknown;
  readonly peerDependencies?: unknown;
  readonly optionalDependencies?: unknown;
}

function manifestIn(text: string): Manifest {
  try {
    return (JSON.parse(text) ?? {}) as Manifest;
  } catch {
    return {};
  }
}

function dependenciesOf(manifest: Manifest): string[] {
  const { dependencies, devDependencies, peerDependencies, optionalDependencies } = manifest;
  return [dependencies, devDependencies, peerDependencies, optionalDependencies].flatMap((it) =>
    typeof it === "object" && it !== null ? Object.keys(it) : [],
  );
}

function filesOf(app: UpgradeApp): Files {
  const found = known.get(app);
  if (found !== undefined) {
    return found;
  }
  const manifests = app.files
    .filter((file) => posix.basename(file) === "package.json")
    .map((file) => ({
      folder: file.slice(0, -"package.json".length),
      manifest: manifestIn(app.read(file) ?? ""),
    }));
  const files: Files = {
    byPath: new Map(app.sources.map((file) => [app.at(file).file, file])),
    packages: manifests.flatMap(({ folder, manifest: { name } }) =>
      typeof name === "string" ? [{ name, folder }] : [],
    ),
    folders: manifests.map(({ folder }) => folder).toSorted((a, b) => b.length - a.length),
    dependencies: new Set(manifests.flatMap(({ manifest }) => dependenciesOf(manifest))),
  };
  known.set(app, files);
  return files;
}

/** The folder of the package that `file` belongs to, with a slash at its end; "" for the root's. */
export function packageFolder(app: UpgradeApp, file: string): string {
  return filesOf(app).folders.find((folder) => file.startsWith(folder)) ?? "";
}

const EXTENSIONS = [".ts", ".tsx", ".mts", ".cts"];

/** The source file at `path`, written with or without its extension, or for a folder its index. */
function fileAt({ byPath }: Files, path: string): SourceFile | undefined {
  const base = path.replace(/\.[cm]?[jt]sx?$/u, "");
  const paths = [path, ...EXTENSIONS.flatMap((it) => [`${base}${it}`, `${path}${it}`])];
  return firstOf([...paths, ...EXTENSIONS.map((it) => posix.join(path, `index${it}`))], (it) =>
    byPath.get(it),
  );
}

/** The files that `module`, imported in `from`, can mean: none for a package that isn't the app's. */
function moduleFiles(app: UpgradeApp, from: SourceFile, module: string): SourceFile[] {
  const files = filesOf(app);
  const importer = app.at(from).file;
  const at = (...paths: string[]): SourceFile[] => {
    const file = firstOf(paths, (path) => fileAt(files, posix.normalize(path)));
    return file === undefined ? [] : [file];
  };
  if (module.startsWith(".")) {
    return at(posix.join(posix.dirname(importer), module));
  }
  // What `paths` in a tsconfig.json is mostly used for.
  if (/^[@~#]\//u.test(module)) {
    const folder = packageFolder(app, importer);
    return at(`${folder}src/${module.slice(2)}`, `${folder}${module.slice(2)}`);
  }
  const workspace = files.packages.find(
    ({ name }) => module === name || module.startsWith(`${name}/`),
  );
  if (workspace === undefined) {
    return [];
  }
  const inside = module.slice(workspace.name.length + 1);
  const entry =
    inside === ""
      ? at(`${workspace.folder}src/index`, `${workspace.folder}index`)
      : at(`${workspace.folder}src/${inside}`, `${workspace.folder}${inside}`);
  // Its package.json can name any file as the entry, and most often one that a build
  // writes. So a name that the usual entry doesn't have is looked for in all of them.
  const rest = [...files.byPath].filter(([path]) => path.startsWith(workspace.folder));
  return [...entry, ...rest.map(([, file]) => file).filter((file) => !entry.includes(file))];
}

/**
 * Whether `module`, as `from` names it, is another package: Node's own, or a dependency that
 * has no sources here. A name that is neither is a path of the app's that this can't follow.
 */
export function isPackage(app: UpgradeApp, from: SourceFile, module: string): boolean {
  const name = module.split("/", module.startsWith("@") ? 2 : 1).join("/");
  return (
    isBuiltin(module) ||
    (filesOf(app).dependencies.has(name) && moduleFiles(app, from, module).length === 0)
  );
}

/** The module that `statement` hands on whole, `export * from "..."`, if it does. */
function wholeIn(statement: ExportDeclaration): string[] {
  const isWhole = statement.isNamespaceExport() && statement.getNamespaceExport() === undefined;
  const from = moduleOf(statement);
  return isWhole && from !== undefined ? [from] : [];
}

/** What `file` exports as `name`; an export that leaves the app is the answer itself. */
function exportedBy(
  app: UpgradeApp,
  file: SourceFile,
  name: string,
  seen: Set<SourceFile>,
): Node | undefined {
  if (seen.has(file)) {
    return undefined;
  }
  seen.add(file);
  const everything: string[] = [];
  for (const statement of file.getStatements()) {
    if (Node.isExportDeclaration(statement)) {
      const from = moduleOf(statement);
      const named = statement
        .getNamedExports()
        .find((it) => (it.getAliasNode() ?? it.getNameNode()).getText() === name);
      if (named !== undefined) {
        const binding = from === undefined ? declaredIn(file, named.getName()) : named;
        return binding === undefined ? undefined : followed(app, binding, seen);
      }
      if (statement.getNamespaceExport()?.getName() === name) {
        return statement.getNamespaceExport();
      }
      everything.push(...wholeIn(statement));
    } else if (Node.isExportAssignment(statement)) {
      if (name === "default") {
        return statement.getExpression();
      }
    } else if (Node.isModifierable(statement) && statement.hasModifier("export")) {
      const isDefault = statement.hasModifier("default");
      const found = isDefault ? undefined : declaredBy(statement, name);
      if (found !== undefined || (isDefault && name === "default")) {
        return found ?? statement;
      }
    }
  }
  return firstOf(everything, (module) => exportedFrom(app, file, module, name, seen));
}

/** What `module`, as `from` names it, exports as `name`. */
export function exportedFrom(
  app: UpgradeApp,
  from: SourceFile,
  module: string,
  name: string,
  seen: Set<SourceFile> = new Set(),
): Node | undefined {
  return firstOf(moduleFiles(app, from, module), (file) => exportedBy(app, file, name, seen));
}

/** The files of the app that `module`, as `from` names it, can be, with those that they hand on whole. */
export function modulesIn(
  app: UpgradeApp,
  from: SourceFile,
  module: string,
  seen: Set<SourceFile> = new Set(),
): SourceFile[] {
  for (const file of moduleFiles(app, from, module).filter((it) => !seen.has(it))) {
    seen.add(file);
    file
      .getExportDeclarations()
      .flatMap(wholeIn)
      .forEach((it) => modulesIn(app, file, it, seen));
  }
  return [...seen];
}

/**
 * The modules that `module`, as `from` names it, hands on whole: those of each
 * `export * from "..."`, through the app's other files. What a barrel has from a package
 * stands nowhere in the app, so a name that isn't found there can be from any of these.
 */
function handedOn(
  app: UpgradeApp,
  from: SourceFile,
  module: string,
  seen: Set<SourceFile> = new Set(),
): string[] {
  return moduleFiles(app, from, module)
    .filter((file) => !seen.has(file) && file.getFullText().includes("export *"))
    .flatMap((file) => {
      seen.add(file);
      return file
        .getExportDeclarations()
        .flatMap(wholeIn)
        .flatMap((it) => [it, ...handedOn(app, file, it, seen)]);
    });
}

/** Something that a module exports, and that the app has from there. */
export interface Source {
  readonly module: string;
  readonly name: string;
}

/** Where an import can have its name from: the module that it names, and those that this hands on whole. */
export function sourcesOf(app: UpgradeApp, declaration: Node | undefined): Source[] {
  const source = importedBy(declaration);
  return declaration === undefined || source === undefined
    ? []
    : membersFrom(app, declaration.getSourceFile(), source.module, source.name);
}

/** The same for the member `name` of `module`, which `from` has as a whole. */
export function membersFrom(
  app: UpgradeApp,
  from: SourceFile,
  module: string,
  name: string,
): Source[] {
  return [module, ...handedOn(app, from, module)].map((it) => ({ module: it, name }));
}

/** Where an import leads: the declaration in the app, or the import itself when it leaves the app. */
export function followed(
  app: UpgradeApp,
  declaration: Node,
  seen: Set<SourceFile> = new Set(),
): Node {
  const source = importedBy(declaration);
  return source === undefined
    ? declaration
    : (exportedFrom(app, declaration.getSourceFile(), source.module, source.name, seen) ??
        declaration);
}

/**
 * The declaration that the identifier `name` refers to, in its file or in another one
 * of the app. For what comes from another package it's the import (`importedBy`).
 */
export function declarationOf(app: UpgradeApp, name: Node): Node | undefined {
  const binding = bindingOf(name);
  return binding === undefined ? undefined : followed(app, binding);
}
