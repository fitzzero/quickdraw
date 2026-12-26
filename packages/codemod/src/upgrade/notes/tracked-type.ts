// Helpers that get the tracked client and are typed with Prisma's own, and an app's
// own `Tracked`. The tracked client has a type of its own since `trackPrisma` returns
// `Tracked<C>`, so a helper can ask for it, and lint judges writes by it.

import { Node, type ParameterDeclaration, SyntaxKind } from "ts-morph";
import type { UpgradeApp } from "../app";
import { declarationOf } from "../code/names";
import { coreName, filesWith } from "../code/quickdraw";
import { isTracked, isUntrackedType, serverDatabases, trackedTypes } from "../code/tracked";
import { plain, valueOf } from "../code/values";
import type { Finding, UpgradeNote } from "../notes";

/** What Prisma's client does without writing. */
const READS =
  /^(?:find\w+|count|aggregate|groupBy|\$queryRaw\w*|\$connect|\$disconnect|\$on|\$extends)$/u;

/** What a parameter's function or class is called by: a variable, a property of an object, or itself. */
function calledAs(parameter: ParameterDeclaration): Node | undefined {
  const owner = parameter.getParent();
  if (Node.isConstructorDeclaration(owner)) {
    return owner.getParent();
  }
  const holder = owner.getParent();
  return Node.isVariableDeclaration(holder) || Node.isPropertyAssignment(holder) ? holder : owner;
}

/** Whether the function only reads through the parameter, which leaves nothing to do. */
function onlyReads(parameter: ParameterDeclaration): boolean {
  const name = parameter.getName();
  const isMember = parameter.isParameterProperty();
  const owner = isMember ? parameter.getParent().getParentOrThrow() : parameter.getParent();
  const uses = isMember
    ? owner
        .getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)
        .filter((it) => it.getText() === `this.${name}`)
    : owner
        .getDescendantsOfKind(SyntaxKind.Identifier)
        .filter((it) => it.getText() === name && it !== parameter.getNameNode());
  return uses.every((use) => {
    // prisma.task.findMany, prisma.$queryRaw
    const model = use.getParentIfKind(SyntaxKind.PropertyAccessExpression);
    if (model === undefined || model.getExpression() !== use) {
      // The name of a property, `{ prisma: 1 }` or `it.prisma`, is no use of it.
      return model !== undefined;
    }
    const operation = model.getName().startsWith("$")
      ? model
      : model.getParentIfKind(SyntaxKind.PropertyAccessExpression);
    return operation !== undefined && READS.test(operation.getName());
  });
}

/** The first call that gives the parameter the tracked client. */
function trackedCall(app: UpgradeApp, parameter: ParameterDeclaration): Node | undefined {
  const target = calledAs(parameter);
  const name = target !== undefined && Node.hasName(target) ? target.getName() : undefined;
  const owner = parameter.getParent();
  if (name === undefined || !Node.isParametered(owner)) {
    return undefined;
  }
  const index = owner.getParameters().indexOf(parameter);
  return filesWith(app, name)
    .flatMap((file) => [
      ...file.getDescendantsOfKind(SyntaxKind.CallExpression),
      ...file.getDescendantsOfKind(SyntaxKind.NewExpression),
    ])
    .find((call) => {
      const callee = plain(call.getExpression());
      if (!isTracked(app, call.getArguments()[index])) {
        return false;
      }
      // bump(tx), or as a member of an object or a module: tasks.bump(tx)
      return Node.isIdentifier(callee)
        ? declarationOf(app, callee) === target
        : Node.isPropertyAccessExpression(callee) && valueOf(app, callee) === owner;
    });
}

function helpers(app: UpgradeApp): Finding[] {
  return filesWith(app, ...trackedTypes(app))
    .flatMap((file) => file.getDescendantsOfKind(SyntaxKind.Parameter))
    .filter((it) => isUntrackedType(app, it.getTypeNode()) && !onlyReads(it))
    .flatMap((parameter): Finding[] => {
      if (isTracked(app, parameter.getNameNode())) {
        return [app.at(parameter, `a kit gives \`${parameter.getName()}\` the tracked client`)];
      }
      const call = trackedCall(app, parameter);
      if (call === undefined) {
        return [];
      }
      const { file, line } = app.at(call);
      return [
        app.at(
          parameter,
          `\`${parameter.getName()}\` gets the tracked client at \`${file}:${String(line)}\``,
        ),
      ];
    });
}

/** The app's own types of quickdraw's names. An alias of quickdraw's is as good as its own. */
function ownTypes(app: UpgradeApp): Finding[] {
  return filesWith(app, "Tracked")
    .flatMap((file) => [
      ...file.getDescendantsOfKind(SyntaxKind.TypeAliasDeclaration),
      ...file.getDescendantsOfKind(SyntaxKind.InterfaceDeclaration),
    ])
    .filter((type) => ["Tracked", "TrackedTransaction"].includes(type.getName()))
    .filter(
      (type) =>
        !type
          .getDescendantsOfKind(SyntaxKind.TypeReference)
          .some((it) => /^Tracked/u.test(coreName(app, it.getTypeName()) ?? "")),
    )
    .map((type) => app.at(type, `the app's own \`${type.getName()}\`, which lint doesn't count`));
}

export const trackedType: UpgradeNote = {
  id: "tracked-type",
  title: "The tracked database client has a type of its own",
  todo: "Give each of these the type `Tracked<PrismaClient>`, or `TrackedTransaction<PrismaClient>` for a transaction's client, both from `@fitzzero/quickdraw-core/prisma`. Prisma's own type also lets the untracked client in, whose writes reach no subscriber, and what has that type can't go where `typeof db` is asked for any more.",
  detect: (app) => {
    const found = helpers(app);
    // Once the helpers ask for the tracked type, the client has to have it.
    const clients = found.length === 0 ? [] : serverDatabases(app).filter((it) => it.isUntyped);
    return [
      ...clients.map(({ declaration }) =>
        app.at(declaration, "the tracked client itself, declared with Prisma's type"),
      ),
      ...found,
      ...ownTypes(app),
    ];
  },
};
