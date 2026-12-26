// `createMcpHttpRouter` without `allowedOrigins`: it refuses what a web page sends.

import { callsOf, withoutOption } from "../code/quickdraw";
import type { UpgradeNote } from "../notes";

export const mcpOrigins: UpgradeNote = {
  id: "mcp-origins",
  title: "The MCP routes refuse web pages that aren't listed",
  todo: "If a web page calls these routes, list its origin in `allowedOrigins`: without that it gets 403. MCP clients and scripts send no `Origin`, so for them there is nothing to do.",
  detect: (app) =>
    withoutOption(
      app,
      callsOf(app, "createMcpHttpRouter"),
      0,
      "allowedOrigins",
      () => "no `allowedOrigins`; the code can't show whether a web page calls it",
    ),
};
