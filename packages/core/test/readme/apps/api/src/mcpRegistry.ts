// The README's MCP bridge examples: a registry that is put together by hand.

import { z } from "zod";
import { jwtSecret, sessions, verifySession } from "./auth";
import { verifyAgentToken } from "./auth/agents";
import type { AppPrincipal } from "./quickdraw";
import { app, server } from "./server";
import { projectService } from "./services/project";
import { taskService } from "./services/task";

// #region mcp
import { createPublicApiLimiter } from "@fitzzero/quickdraw-core/server/express";
import {
  createMcpHttpRouter,
  createMcpRegistry,
  createMcpStdioServer,
} from "@fitzzero/quickdraw-core/server/mcp";

const summarizeInput = z.object({ projectId: z.string() });

const registry = createMcpRegistry({
  services: [projectService, taskService],
  dispatcher: server.dispatcher,
  // an agent acting for the user of a session token, checked on every call; no token is anonymous
  principal: (request) =>
    verifySession(request.transport === "http" ? request.token : process.env.AGENT_TOKEN),
  // handlers read it as ctx.mcp
  context: () => ({ scopes: ["tasks"] }),
  // or include: [...]; name: (service, method) => ...
  exclude: ["projectService.invite"],
  customTools: [
    {
      name: "summarize",
      description: "Counts the tasks of a project.",
      // validated before the handler runs, and types `arguments`
      inputSchema: summarizeInput,
      // access: "authenticated" is the default; "public" lets anonymous callers in
      handler: async ({ arguments: { projectId }, caller }) =>
        `${String(await caller.taskService.countOnBoard({ projectId }))} tasks`,
    },
  ],
});

// POST /mcp is MCP's Streamable HTTP transport, for a client such as Claude Code:
//   claude mcp add --transport http my-app https://host/mcp --header "Authorization: Bearer $TOKEN"
// and GET /mcp/tools, POST /mcp/invoke are 4.1's routes. None has a rate limit of its own, so limit
// them per address (never by the bearer token, which nothing has checked yet)
app.use("/mcp", createPublicApiLimiter({ max: 600 }));
app.use(createMcpHttpRouter({ registry, name: "my-app", version: "1.0.0" }));
// in an MCP client's process
createMcpStdioServer({ registry, name: "my-app", version: "1.0.0" });
// #endregion

// #region bind
// agents bound to one project: an agent's token names it as a verified claim
const projectAgents = createMcpRegistry({
  services: [taskService],
  dispatcher: server.dispatcher,
  // agent tokens only: anyone else is anonymous, and every tool here refuses them
  principal: (request) =>
    verifyAgentToken(request.transport === "http" ? request.token : process.env.AGENT_TOKEN),
  // filled from the claim on every call, and left out of every tool's arguments
  bind: { projectId: ({ principal }) => principal.claims?.projectId },
  include: ["taskService.create", "taskService.countOnBoard"],
  // the tools' public names: create_task and count_tasks
  name: (_service, method) => (method === "create" ? "create_task" : "count_tasks"),
});

// beside the first registry, at a path of its own: /agents, /agents/tools and /agents/invoke
app.use(createMcpHttpRouter({ registry: projectAgents, path: "/agents" }));
// #endregion

// #region signed-in
import { requireSession, sessionOf } from "@fitzzero/quickdraw-core/server/auth";
import { toToolResult } from "@fitzzero/quickdraw-core/server/mcp";

// the app's own MCP route: its sessions sign the caller in, as an agent of their user
const signedIn = requireSession(
  { sessions, jwtSecret },
  { loadPrincipal: (userId): AppPrincipal => ({ userId, kind: "agent" }) },
);

app.post("/assistant/:service/:method", signedIn, (req, res) => {
  void (async () => {
    const result = await registry.callMethod(req.params.service, req.params.method, req.body, {
      // no bearer token: the call's queries share its user's lane
      request: {
        transport: "http",
        sessionId: crypto.randomUUID(),
        token: null,
        headers: req.headers,
        req,
      },
      // the registry's principal hook is not asked; the user's grants load as qd.caller's do
      principal: sessionOf<AppPrincipal>(req).principal,
    });
    res.json(toToolResult(result));
  })();
});
// #endregion
