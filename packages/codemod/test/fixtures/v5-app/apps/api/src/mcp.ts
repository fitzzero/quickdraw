import { createMcpHttpRouter } from "@fitzzero/quickdraw-core/server/mcp";
import express from "express";
import { registry, transport } from "./tools.js";

export const app = express();

app.use(createMcpHttpRouter({ registry, name: "tasks", version: "1.0.0" }));
// MCP's own transport, which quickdraw's router didn't have
app.post("/mcp", async (req, res) => {
  await transport.handleRequest(req, res, req.body);
});
