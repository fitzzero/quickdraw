// Takes out of a module of contracts what no page reads (`../contract/facts.ts`): schemas, descriptions, and options that
// only a server uses. The numbers of a contract stay, such as a channel's `ratePerSecond`: the client reads none of them,
// but the page of an app can. It reads the module and never runs it. The functions of a contract stay where they are, with
// all that they use, and what this doesn't know stays too: in every doubt a page is larger, and never wrong.
//
// It takes plain JavaScript, so a build takes the types away first (`contracts.ts`).

import { parse, type AnyNode, type Expression, type Property } from "acorn";
import { isAsked, tells } from "../contract/page/words";

export const CORE = "@fitzzero/quickdraw-core";
export const PAGE = `${CORE}/page`;
const ZOD = /^zod(?:\/|$)/u;
/** What `./page` has in the place of quickdraw-core's own. */
const MAKERS: ReadonlySet<string> = new Set([
  "defineContract",
  "query",
  "mutation",
  "nullable",
  "listOf",
  "via",
  "crud",
  "admin",
  "search",
  "sharing",
  "push",
]);

/** What becomes of an option that no page reads. */
type Rule = "never" | "never, if it is a schema" | "never, unless a peer hosts it" | Rules;
interface Rules {
  readonly [option: string]: Rule;
}
const never = (...options: string[]): Rules =>
  Object.fromEntries(options.map((option) => [option, "never" as const]));
const METHOD: Rules = { ...never("describe", "input"), output: "never, if it is a schema" };

/** What no page reads, by the call it stands in. `*` is any name that the app gives. */
export const NOT_READ = {
  query: METHOD,
  mutation: METHOD,
  defineContract: {
    ...never("describe", "fields"),
    events: { "*": never("describe", "payload") },
    collections: { "*": never("describe", "access") },
    streams: {
      "*": {
        ...never("describe", "item"),
        access: "never, unless a peer hosts it",
      },
    },
    channels: {
      "*": {
        ...never("describe", "payload"),
        requires: "never, unless a peer hosts it",
      },
    },
  },
  "crud.contract": {
    entity: "never",
    "*": never("describe", "filter", "sort", "input", "item", "column", "within"),
  },
  "admin.contract": never("entity", "filter", "sort", "editable", "describe"),
  "sharing.contract": never("describe"),
  "search.contract": never("entity", "fields", "describe"),
  "push.contract": { ...never("describe"), admin: never("entity", "filter", "sort", "describe") },
} as const satisfies Rules;

/** What goes, from where to where, and what comes in its place. Of two at one place, the one that ends something is first. */
interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly order: 0 | 1 | 2;
}

type Names = ReadonlySet<string>;

const isNode = (value: unknown): value is AnyNode =>
  typeof value === "object" && value !== null && "type" in value && typeof value.type === "string";
const partsOf = (node: AnyNode): AnyNode[] => Object.values(node).flat().filter(isNode);
const has = (node: AnyNode, is: (one: AnyNode) => boolean): boolean =>
  is(node) || partsOf(node).some((one) => has(one, is));
const isFunction = ({ type }: AnyNode): boolean => type.includes("Function");
/** Where names can be declared that hide those of the module. */
const isScope = (node: AnyNode): boolean =>
  isFunction(node) || /^(?:Block|For|Switch|StaticBlock)/u.test(node.type);

/** The text of a name in an import or an export: `a`, or `"a b"`. */
const nameOf = (one: AnyNode): string =>
  one.type === "Identifier" ? one.name : one.type === "Literal" ? String(one.value) : "";
/** The name of an option, or undefined when only running it would tell: `...more`, and `[name]: 1`. */
const keyOf = (one: AnyNode): string | undefined =>
  one.type === "Property" && !one.computed ? nameOf(one.key) : undefined;

/** The names that a pattern such as `{ id, title: [first] }` gives. */
function namesIn(node: AnyNode | null | undefined): string[] {
  switch (node?.type) {
    case undefined:
      return [];
    case "Identifier":
      return [node.name];
    case "Property":
      return namesIn(node.value);
    case "AssignmentPattern":
      return namesIn(node.left);
    default:
      return partsOf(node as AnyNode).flatMap(namesIn);
  }
}

/** All names that are declared inside of `scope`, also deep inside. */
function ownNames(scope: AnyNode): string[] {
  const names = "params" in scope ? scope.params.flatMap(namesIn) : [];
  has(scope, (node) => {
    if (node.type === "VariableDeclarator") {
      names.push(...namesIn(node.id));
    } else if (node.type === "CatchClause") {
      names.push(...namesIn(node.param));
    } else if (/^(?:Function|Class)/u.test(node.type) && "id" in node) {
      names.push(...namesIn(node.id as AnyNode | null));
    }
    if (isFunction(node) && "params" in node) {
      names.push(...node.params.flatMap(namesIn));
    }
    return false;
  });
  return names;
}

const CALL = "()";
interface Chain {
  /** The name it begins with, if it's one. */
  readonly root: string | undefined;
  /** What follows: `z.object({ … }).strict()` is `z`, and then `object`, a call, `strict`, a call. */
  readonly steps: readonly string[];
}

function chainOf(node: AnyNode): Chain {
  const steps: string[] = [];
  let at = node;
  for (;;) {
    if (at.type === "CallExpression") {
      // Without a value, `meta()` tells of a schema. With one it makes another
      const asks = at.arguments.length === 0 && at.callee.type === "MemberExpression";
      steps.unshift(CALL);
      at = at.callee;
      if (asks && at.type === "MemberExpression" && nameOf(at.property) === "meta") {
        steps.unshift("meta()");
        at = at.object;
      }
    } else if (at.type === "MemberExpression" && !at.computed) {
      steps.unshift(nameOf(at.property));
      at = at.object;
    } else {
      return { root: at.type === "Identifier" ? at.name : undefined, steps };
    }
  }
}

/** Whether `steps`, which begin at zod or at a schema, end at a schema: nobody asks one on the way. */
function makesSchema(steps: readonly string[], from: "zod" | "schema"): boolean {
  let at: "zod" | "schema" | "fields" = from;
  for (const step of steps) {
    if (at === "fields" && step === "hasOwnProperty") {
      return false;
    }
    if (step === CALL || at === "fields") {
      at = "schema";
    } else if (isAsked(step) || tells(step, at)) {
      return false;
    } else if (at === "schema" && step === "shape") {
      at = "fields";
    }
  }
  return steps.at(-1) === CALL;
}

/** Whether `node` is `task.brand()`, `task.shape.title.brand()` and the like: zod gives the same schema back. */
function isSame(node: AnyNode): boolean {
  let at = node;
  while (
    at.type === "CallExpression" &&
    at.callee.type === "MemberExpression" &&
    !at.callee.computed &&
    nameOf(at.callee.property) === "brand"
  ) {
    at = at.callee.object;
  }
  return at !== node && at.type !== "CallExpression";
}

/** The values that a statement of the module gives a name, or exports. */
function valuesOf(node: AnyNode): { readonly name?: string; readonly value: AnyNode }[] {
  if (node.type === "ExportDefaultDeclaration") {
    return [{ value: node.declaration }];
  }
  const made = node.type === "ExportNamedDeclaration" ? node.declaration : node;
  if (made?.type !== "VariableDeclaration") {
    return [];
  }
  return made.declarations.flatMap(({ id, init }) => {
    const name = made.kind === "const" && id.type === "Identifier" ? { name: id.name } : {};
    return init ? [{ ...name, value: init }] : [];
  });
}

/** What a module calls zod, and what it calls quickdraw-core's functions. */
interface Imports {
  readonly zod: Names;
  /** What it imports of zod that asks a schema, such as `parse` of `zod/mini`. */
  readonly asking: Names;
  readonly makers: ReadonlyMap<string, string>;
  readonly edits: readonly Edit[];
}

/** Reads the imports. Zod's place takes a stand-in, and whatever makes a contract is the page's. Undefined for `import * as`. */
function importsOf(body: readonly AnyNode[], code: string): Imports | undefined {
  const zod = new Set<string>();
  const asking = new Set<string>();
  const makers = new Map<string, string>();
  const edits: Edit[] = [];
  const put = ({ start, end }: AnyNode, text: string): void => {
    edits.push({ start, end, text, order: 2 });
  };
  const standIn = (name: string): string =>
    isAsked(name) || tells(name, "zod") ? "refuse" : "notHere";
  for (const node of body) {
    if (node.type !== "ImportDeclaration" && node.type !== "ExportNamedDeclaration") {
      continue;
    }
    const from = String(node.source?.value ?? "");
    const word = node.type === "ImportDeclaration" ? "import" : "export";
    // Each name as [what the other module calls it, what it's called here], or no first one for `* as z`
    const names = node.specifiers.map((one) => {
      const text = code.slice(one.start, one.end).replaceAll(/\s+/gu, " ");
      switch (one.type) {
        case "ImportSpecifier":
          return { there: nameOf(one.imported), here: one.local.name, text };
        case "ExportSpecifier":
          return { there: nameOf(one.local), here: nameOf(one.exported), text };
        default:
          return { there: undefined, here: one.local.name, text };
      }
    });
    if (ZOD.test(from)) {
      const list = names.map(({ there, here, text }) => {
        const is = there === undefined ? "notHere" : standIn(there);
        if (word === "import") {
          (is === "notHere" ? zod : asking).add(here);
        }
        const as = text.split(" as ").at(-1) ?? here;
        return `${is} as ${there === undefined ? here : as}`;
      });
      put(node, `${word} { ${list.join(", ")} } from "${PAGE}";`);
    } else if (from === CORE) {
      if (names.some(({ there }) => there === undefined)) {
        return undefined;
      }
      const isOurs = ({ there }: { readonly there: string | undefined }): boolean =>
        MAKERS.has(there ?? "");
      const line = (list: typeof names, at: string): string =>
        `${word} { ${list.map(({ text }) => text).join(", ")} } from "${at}";`;
      const [ours, others] = [names.filter(isOurs), names.filter((one) => !isOurs(one))];
      for (const { there, here } of word === "import" ? ours : []) {
        makers.set(here, there ?? "");
      }
      if (ours.length > 0) {
        put(node, line(ours, PAGE) + (others.length > 0 ? ` ${line(others, CORE)}` : ""));
      }
    }
  }
  return { zod, asking, makers, edits };
}

/** Which nodes are schemas, where the names in `hidden` are somebody else's. */
function finderOf(zod: Names, schemas: Names): (node: AnyNode, hidden: Names) => boolean {
  const [z] = zod;
  return (node, hidden) => {
    if (z === undefined || hidden.has(z)) {
      return false;
    }
    if (node.type === "Identifier") {
      return schemas.has(node.name) && !hidden.has(node.name);
    }
    const { root = "", steps } = chainOf(node);
    return (
      !hidden.has(root) &&
      ((zod.has(root) && makesSchema(steps, "zod")) ||
        (schemas.has(root) && makesSchema(steps, "schema")))
    );
  };
}

/** What a contract calls the things that a peer can host, and the option that says so. */
const HOSTED: ReadonlySet<string> = new Set(["channels", "streams", "serve"]);
const isServer = (one: AnyNode): boolean =>
  one.type === "Property" && one.value.type === "Literal" && one.value.value === "server";

/**
 * Whether a module may make a copy of a channel or a stream that a peer hosts, and ask it for its room. `serve` in a
 * channel that is written out whole makes no copy. All else that goes near one counts: only running it would tell.
 */
function mayHostCopy(body: readonly AnyNode[]): boolean {
  const isCopy = (node: AnyNode): boolean => {
    switch (node.type) {
      case "MemberExpression":
        return !node.computed && HOSTED.has(nameOf(node.property));
      case "ObjectPattern":
        return node.properties.some((one) => HOSTED.has(keyOf(one) ?? ""));
      case "ObjectExpression": {
        const keys = node.properties.map(keyOf);
        const isWhole =
          !keys.includes(undefined) && (keys.includes("payload") || keys.includes("item"));
        return !isWhole && node.properties.some((one) => keyOf(one) === "serve" && !isServer(one));
      }
      default:
        return false;
    }
  };
  /** A name in brackets, or for `Object.defineProperty`: `[key]: "host"`, `game["channels"]`. */
  const isWord = (node: AnyNode): boolean =>
    node.type === "Literal" && typeof node.value === "string" && HOSTED.has(node.value);
  const look = (node: AnyNode): boolean =>
    isCopy(node) ||
    isWord(node) ||
    (node.type === "Property" && !node.computed
      ? look(node.value)
      : partsOf(node).some((one) => look(one)));
  return body.some(look);
}

/** The edits inside of what a module runs. `commas` are those behind the last option or item of something. */
function editsOf(
  body: readonly AnyNode[],
  { zod, makers }: Imports,
  schemas: Names,
  commas: readonly number[],
): Edit[] {
  const edits: Edit[] = [];
  const [z = ""] = zod;
  const isSchema = finderOf(zod, schemas);
  const mayCopy = mayHostCopy(body);
  /** Inside a function or a block, a name can be its own, such as the row of a view. */
  let inside = false;
  let hidden: Names = new Set();

  /** Takes the options out of `node` that `rules` name, and looks into the others. */
  const prune = (node: AnyNode, rules: Rules): void => {
    if (node.type !== "ObjectExpression") {
      return visit(node);
    }
    const all = node.properties;
    // What `...more` or `[name]: 1` gives can't be told from here
    const isKnown = all.every((one) => keyOf(one) !== undefined);
    const canHost =
      mayCopy || !isKnown || all.some((one) => keyOf(one) === "serve" && !isServer(one));
    const goes = (rule: Rule | undefined, one: Property): boolean =>
      rule === "never" ||
      // Without it, `...more` could say something else
      (rule === "never, if it is a schema" && isKnown && isSchema(one.value, hidden)) ||
      (rule === "never, unless a peer hosts it" && !canHost);
    all.forEach((one, n) => {
      const key = keyOf(one);
      if (key === undefined || one.type !== "Property") {
        return visit(one);
      }
      const rule = Object.hasOwn(rules, key) ? rules[key] : rules["*"];
      if (typeof rule === "object") {
        return prune(one.value, rule);
      }
      if (!goes(rule, one)) {
        return visit(one);
      }
      const comma = commas.find((at) => at >= one.end && at < node.end);
      return edits.push({
        start: one.start,
        // An option before this one keeps its comma, and two in a row are no JavaScript
        end: all[n + 1]?.start ?? (comma === undefined ? one.end : comma + 1),
        text: "",
        order: 2,
      });
    });
  };

  const visit = (node: AnyNode): void => {
    if (isScope(node) && !(inside && !isFunction(node))) {
      const before = { inside, hidden };
      inside = true;
      hidden = new Set([...hidden, ...ownNames(node)]);
      partsOf(node).forEach(visit);
      ({ inside, hidden } = before);
      return;
    }
    if (node.type === "CallExpression") {
      if (isSchema(node, hidden) && !isSame(node)) {
        edits.push({ start: node.start, end: node.end, text: `${z}()`, order: 2 });
        return;
      }
      const { root = "", steps } = chainOf(node);
      const call = [makers.get(root), ...steps.filter((step) => step !== CALL)].join(".");
      if (makers.has(root) && !hidden.has(root) && Object.hasOwn(NOT_READ, call)) {
        const last = node.arguments.at(-1);
        for (const one of node.arguments as Expression[]) {
          if (one === last) {
            prune(one, NOT_READ[call as keyof typeof NOT_READ]);
          } else {
            visit(one);
          }
        }
        return;
      }
    }
    partsOf(node).forEach(visit);
  };
  body.filter((node) => !("source" in node && node.source)).forEach(visit);
  return edits;
}

/** Whether `node` uses one of `names`: as a value, and not as the name of an option or of a member. */
function uses(node: AnyNode, names: Names): boolean {
  if (node.type === "Identifier") {
    return names.has(node.name);
  }
  if (node.type === "MemberExpression" && !node.computed) {
    return uses(node.object, names);
  }
  if (node.type === "Property" && !node.computed) {
    return uses(node.value, names);
  }
  return partsOf(node).some((one) => uses(one, names));
}

/** What a call or a chain of them begins with, if it's a name: `levels` for `levels.options[0].trim()`. */
function rootOf(node: AnyNode): string | undefined {
  switch (node.type) {
    case "Identifier":
      return node.name;
    case "CallExpression":
    case "NewExpression":
      return rootOf(node.callee);
    case "TaggedTemplateExpression":
      return rootOf(node.tag);
    case "MemberExpression":
      return rootOf(node.object);
    case "ChainExpression":
      return rootOf(node.expression);
    default:
      return undefined;
  }
}
/** What only makes another object, though it isn't ours. */
const ONLY_MAKES = /^Object\.(?:freeze|fromEntries|keys|values|entries)\.\(\)$/u;

/**
 * Whether making a value could do something else, too: it calls a function of the app's own, which may add to a list, or
 * it sets something. What `edits` take out isn't called, and what stands in a function isn't called yet.
 */
function doesMore(value: AnyNode, ours: Names, edits: readonly Edit[]): boolean {
  if (
    isFunction(value) ||
    edits.some(({ start, end }) => start <= value.start && value.end <= end)
  ) {
    return false;
  }
  if (/^(?:Call|New|TaggedTemplate)Expression$/u.test(value.type)) {
    const { root = "", steps } = chainOf(value);
    if (!ours.has(rootOf(value) ?? "") && !ONLY_MAKES.test([root, ...steps].join("."))) {
      return true;
    }
  }
  return (
    /^(?:Assignment|Update)Expression$/u.test(value.type) ||
    partsOf(value).some((one) => doesMore(one, ours, edits))
  );
}

/**
 * What no page uses isn't made there: each value of the module that has to do with a schema or a contract is made inside a
 * function that a bundler may drop. It only drops a value when it's told that making it does nothing else, so one that may
 * do more stays as it is (`doesMore`).
 */
function wrapped(body: readonly AnyNode[], ours: Names, edits: readonly Edit[]): Edit[] {
  return body.flatMap(valuesOf).flatMap(({ value }): Edit[] => {
    const isLeft =
      /^(?:Function|Class|Arrow)/u.test(value.type) ||
      !uses(value, ours) ||
      has(value, (one) => one.type === "AwaitExpression") ||
      doesMore(value, ours, edits);
    const { start, end } = value;
    return isLeft
      ? []
      : [
          { start, end: start, text: "/* @__PURE__ */ (() => (", order: 1 },
          { start: end, end, text: "))()", order: 0 },
        ];
  });
}

/**
 * `code`, a module of contracts, without what no page reads. Every line stays where it was, so a debugger still finds it.
 * Undefined for a module that takes all of quickdraw-core under one name (`import * as`): that one stays whole. Throws what
 * the parser throws for text that it can't read.
 */
export function cut(code: string): string | undefined {
  const commas: number[] = [];
  const body: readonly AnyNode[] = parse(code, {
    ecmaVersion: "latest",
    sourceType: "module",
    onTrailingComma: (at) => commas.push(at),
  }).body;
  const imports = importsOf(body, code);
  if (imports === undefined) {
    return undefined;
  }
  const { zod, asking, makers } = imports;
  const schemas = new Set<string>();
  // Each one can be made out of those before it
  const isSchema = finderOf(zod, schemas);
  for (const { name, value } of body.flatMap(valuesOf)) {
    if (name !== undefined && isSchema(value, new Set())) {
      schemas.add(name);
    }
  }
  const inside = editsOf(body, imports, schemas, commas);
  const edits = [
    ...imports.edits,
    ...inside,
    ...wrapped(body, new Set([...zod, ...asking, ...schemas, ...makers.keys()]), inside),
  ].sort((a, b) => a.start - b.start || a.order - b.order);
  let out = "";
  let at = 0;
  for (const { start, end, text } of edits) {
    out += code.slice(at, start) + text + code.slice(start, end).replaceAll(/[^\n]/gu, "");
    at = end;
  }
  return out + code.slice(at);
}
