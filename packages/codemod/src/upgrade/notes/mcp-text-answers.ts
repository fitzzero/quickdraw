// Code of the app that parses the text of an MCP tool's answer: a string isn't JSON there now.

import { Node, SyntaxKind } from "ts-morph";
import type { UpgradeApp } from "../app";
import { declarationOf } from "../code/names";
import { callsOf, filesWith } from "../code/quickdraw";
import type { UpgradeNote } from "../notes";

/** What `node` is written as, or what its variable was set to. */
function writtenAs(app: UpgradeApp, node: Node): string {
  const holder = Node.isIdentifier(node) ? declarationOf(app, node) : undefined;
  const set = Node.isVariableDeclaration(holder) ? holder.getInitializer() : undefined;
  return (set ?? node).getText();
}

/** `block.text`, `text`, and not `response.text()`, which is a whole body. */
const TEXT = /\btext\b(?!\s*\()/iu;

const SERVES = ["createMcpRegistry", "createMcpHttpRouter", "createMcpStdioServer", "toToolResult"];

function servesMcp(app: UpgradeApp): boolean {
  return SERVES.some((name) => callsOf(app, name).length > 0);
}

export const mcpTextAnswers: UpgradeNote = {
  id: "mcp-text-answers",
  title: "An MCP tool's string goes out as it is, not as JSON",
  todo: "If the tool answers with a string, take the text as it is: `JSON.parse` throws on it now, or makes something else of a text such as `42`. A filter that unpacked such strings can go. For a tool that answers with anything else, and for an error, there is nothing to do.",
  detect: (app) =>
    servesMcp(app)
      ? filesWith(app, "JSON.parse")
          // The code that reads an answer names MCP or its call, and the `content` it takes the text from.
          .filter((file) => /mcp|tools\/call|callTool|toToolResult/iu.test(file.getFullText()))
          .filter((file) => /\bcontent\b/u.test(file.getFullText()))
          .flatMap((file) => file.getDescendantsOfKind(SyntaxKind.CallExpression))
          .filter((call) => call.getExpression().getText() === "JSON.parse")
          .filter((call) => {
            const [given] = call.getArguments();
            return given !== undefined && TEXT.test(writtenAs(app, given));
          })
          .map((call) =>
            app.at(
              call,
              "parses a text; the code can't show whether the tool answers with a string",
            ),
          )
      : [],
};
