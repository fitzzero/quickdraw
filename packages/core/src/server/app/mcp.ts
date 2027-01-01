// `startMcp`: an app's methods as tools for an agent, over stdin and stdout.
// The quickdraw template had it in two files (`mcp-bootstrap.ts` and
// `mcp-server.ts`).
//
// stdout carries the protocol, and one line of anybody else's breaks the
// session. So it's taken from everybody before the app is loaded, whose
// modules may write something while that happens. That's why `startMcp` takes
// a function, and not the app.

import type { Writable } from "node:stream";
import { guardLogger, type Logger } from "../observability/guardLogger";
import type { AnyService } from "../service";
import { definedBy, grantsSourceOf, type App } from "./app";
import { createServerLogger } from "./logger";
import { resolveSignIn } from "./managedSignIn";
import { agentOf, notForAgents } from "./mcpAgent";
import { endAll, exit, readEnvFiles, refuse, takeStdout } from "./ownProcess";
import { Refusal } from "./problems";
import { defaultAccessProblem, jwtSecretFromEnv, versionFromEnv } from "./settings";

/** What has to end with the process, by the name that the log has for it. */
type Open = Record<string, () => Promise<unknown>>;

/**
 * Serves an app's tools on `output`. Resolves with what the end needs, once an
 * agent may ask. `open` gets what it has opened, also when it fails after that.
 */
async function serve(app: unknown, output: Writable, ends: AbortSignal, open: Open) {
  const defined = definedBy(app, "startMcp");
  const { qd, definition } = defined;
  const { database, services, mcp } = definition;
  const logger: Logger = guardLogger(definition.logger ?? createServerLogger());
  readEnvFiles(definition.envFiles);
  // What the server asks beside these is about its pages, and none is connected to this process
  const problems = [defaultAccessProblem(), database.problem?.() ?? null].filter(
    (problem) => problem !== null,
  );
  if (problems.length > 0) {
    throw new Refusal(problems);
  }

  // An app without agents never loads it
  const { createMcpRegistry, createMcpStdioServer } = await import("../mcp");
  // The next line looks at its schema, which opens it
  open["the database"] = () => database.close();
  const signIn = resolveSignIn(defined, database, logger);
  const dispatcher = qd.createDispatcher({
    ...definition.server,
    services,
    db: database.db,
    logger,
    serviceAccessSource: grantsSourceOf(signIn),
  });
  const registry = createMcpRegistry({
    services,
    dispatcher,
    // It refuses a name that is none, so nothing is a tool only because somebody mistyped it here
    exclude: [...notForAgents(services), ...(mcp?.without ?? []), ...(mcp?.exclude ?? [])],
    principal: () => agentOf(signIn, mcp),
    customTools: mcp?.tools?.({
      dispatcher,
      database,
      ends,
      // Its handler gets what its schema makes of the arguments, whatever a list of tools says
      tool: (own) => own as never,
      get keys() {
        return { sessions: signIn.sessions, jwtSecret: jwtSecretFromEnv() };
      },
    }),
    logger,
  });
  const { closed } = createMcpStdioServer({
    registry,
    name: definition.name,
    version: versionFromEnv(definition.version) ?? "0.0.0",
    output,
    logger,
  });
  return { closed, logger };
}

/**
 * Serves an app's methods to an agent, as an MCP client starts it: `load`
 * gives the module that has the app. It ends the process once the session has
 * ended, and with 1 when a setting is wrong.
 *
 * The agent acts for the person whose id is in `MCP_USER_ID`, with their
 * grants and the kind `"agent"`: whatever is for people alone
 * (`kinds: ["user"]`) is closed to it. Without that setting it acts for
 * nobody, and only public methods answer.
 *
 * The services don't start here (`onStart`), and no page is connected to this
 * process: what an agent changes, a page sees when it next asks.
 *
 * @example
 * // mcp.ts
 * await startMcp(() => import("./app.js"));
 */
export async function startMcp<S extends readonly AnyService[], D>(
  load: () => Promise<{ readonly app: App<S, D> }>,
): Promise<void> {
  process.env.MCP_MODE = "true";
  process.env.LOG_LEVEL ??= "warn";
  const output = takeStdout();
  const session = new AbortController();
  // It has to hear of the end before the session does, which lets every call finish first
  process.stdin.once("end", () => {
    session.abort();
  });
  const open: Open = {};
  const { closed, logger } = await load()
    .then(({ app }) => serve(app, output, session.signal, open))
    .catch((error: unknown) => refuse(guardLogger(createServerLogger()), error, open));
  await closed;
  session.abort();
  const isClean = await endAll(logger, open);
  await exit(isClean ? 0 : 1, output);
}
