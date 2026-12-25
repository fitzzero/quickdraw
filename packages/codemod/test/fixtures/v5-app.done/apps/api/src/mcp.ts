import { createMcpHttpRouter } from "@fitzzero/quickdraw-core/server/mcp";
import express from "express";
import { registry } from "./tools.js";

export const app = express();

app.use(createMcpHttpRouter({ registry, name: "tasks", version: "1.0.0", allowedOrigins: [] }));
