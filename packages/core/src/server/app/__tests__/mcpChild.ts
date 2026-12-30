// The entry that the tests of `startMcp` run (`node --import tsx
// mcpChild.ts`), as an MCP client runs an app's `mcp.ts`.

import { startMcp } from "../index";

await startMcp(() => import("./shelfApp"));
