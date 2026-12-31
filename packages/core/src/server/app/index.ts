// An app's server in one file: @fitzzero/quickdraw-core/server/app. The one
// entry that imports Express itself, so nothing else in core imports it.

export { defineApp } from "./defineApp";
export { startMcp } from "./mcp";
export type { App, AppDatabase, BuildOptions, BuiltApp, Running } from "./app";
export type { AppDefinition } from "./definition";
export type { McpDefinition, McpRunning } from "./mcpDefinition";
export type { AppServerOptions } from "./serverOptions";
export type { SignIn } from "./signIn";
export { createServerLogger } from "./logger";

// For routes of the app's own
export { rawBodyOf } from "./express";
export { validateRequest } from "./validateRequest";

// For a profile that somebody fills in by themselves
export { safeImageUrl } from "../../utils/safeImageUrl";

// The settings, for whoever reads one of them outside its server
export { allowedOriginsFromEnv, apiUrl, isDevelopmentEnv, jwtSecretFromEnv } from "./settings";
export { defaultServiceAccess } from "../auth/grants";
