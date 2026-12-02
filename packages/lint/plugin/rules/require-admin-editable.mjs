// The admin kit's writes take only the fields its contract half names in
// `editable` (finding R1.4 of the 5.0.0 review). Without that list
// `adminCreate` and `adminUpdate` write every field the kit shows but `id`
// and the timestamps, owner, foreign-key and verification columns included,
// and `adminMeta` reports each of them `editable: true`, so a generic admin
// screen offers them as form fields. That holds even when `expose` leaves
// both writes out: `adminMeta` still marks the fields editable, and adding
// `"adminUpdate"` to `expose` later opens them all without a word. Every
// `admin.contract({ ... })` therefore names its list: `editable: [...]`, or
// `editable: []` when an admin edits nothing.
//
// Found by shape: `<admin>.contract(...)` where `<admin>` is `admin`
// imported from `@fitzzero/quickdraw-core` or `@fitzzero/quickdraw-core/server`
// under any local name, or a core namespace import's `admin`. Only an object
// literal that spreads nothing is checked: a spread (shared options) or
// options built elsewhere may hold the list. Which fields the list names is
// not checked, and neither is `admin.handlers`, whose own `editable` must
// name the same fields as the contract's. Test files are not checked.

import { getProperty, hasSpread, memberName, unwrap } from "../lib/ast.mjs";
import { FILE_OPTIONS, TEST_FILES, inScope } from "../lib/files.mjs";

/** The modules that export the admin kit. */
const MODULES = new Set(["@fitzzero/quickdraw-core", "@fitzzero/quickdraw-core/server"]);
const KIT = "admin";

function importedName(specifier) {
  return specifier.imported.type === "Identifier"
    ? specifier.imported.name
    : specifier.imported.value;
}

/** Records the local names of the admin kit, and of the modules' namespaces. */
function collectImport(node, kits, namespaces) {
  if (!MODULES.has(node.source.value)) {
    return;
  }
  for (const specifier of node.specifiers) {
    if (specifier.type === "ImportSpecifier" && importedName(specifier) === KIT) {
      kits.add(specifier.local.name);
    } else if (specifier.type === "ImportNamespaceSpecifier") {
      namespaces.add(specifier.local.name);
    }
  }
}

/** Whether `node` is the admin kit: an imported name, or a namespace's `admin`. */
function isAdminKit(node, kits, namespaces) {
  const value = unwrap(node);
  if (value.type === "Identifier") {
    return kits.has(value.name);
  }
  if (value.type !== "MemberExpression" || memberName(value) !== KIT) {
    return false;
  }
  const object = unwrap(value.object);
  return object.type === "Identifier" && namespaces.has(object.name);
}

/** Whether `callee` is `<admin>.contract`. */
function isAdminContract(callee, kits, namespaces) {
  return (
    callee.type === "MemberExpression" &&
    memberName(callee) === "contract" &&
    isAdminKit(callee.object, kits, namespaces)
  );
}

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: "problem",
    docs: {
      description:
        "Require an explicit `editable` list on `admin.contract({ ... })`, so the admin kit's writes do not take every field of the entity.",
    },
    messages: {
      missingEditable:
        "`admin.contract` without `editable` lets `adminCreate` and `adminUpdate` write every scalar field of the entity (owner and foreign-key columns included) and marks them editable in `adminMeta`. Pass `editable: [...]` naming the fields an admin may change, or `editable: []` when none are editable.",
    },
    schema: [
      {
        type: "object",
        properties: { ...FILE_OPTIONS },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    if (!inScope(context, context.options[0] ?? {}, { ignore: TEST_FILES })) {
      return {};
    }
    const kits = new Set();
    const namespaces = new Set();
    return {
      ImportDeclaration: (node) => collectImport(node, kits, namespaces),
      CallExpression(node) {
        const callee = unwrap(node.callee);
        if (!isAdminContract(callee, kits, namespaces)) {
          return;
        }
        const options = unwrap(node.arguments[0]);
        if (
          options?.type === "ObjectExpression" &&
          !hasSpread(options) &&
          getProperty(options, "editable") === undefined
        ) {
          context.report({ node: callee, messageId: "missingEditable" });
        }
      },
    };
  },
};
