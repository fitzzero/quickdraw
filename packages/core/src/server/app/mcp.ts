// `startMcp`: an app's methods as tools for an agent, over stdin and stdout.
// The quickdraw template had it in two files (`mcp-bootstrap.ts` and
// `mcp-server.ts`).
//
// stdout carries the protocol, and one line of anybody else's breaks the
// session. So it's taken from everybody before the app is loaded, whose
// modules may write something while that happens. That's why `startMcp` takes
// a function, and not the app.

import type { Writable } from "node:stream";
import { QuickdrawError } from "../../protocol/errors";
import { guardLogger, type Logger } from "../observability/guardLogger";
import type { AnyService } from "../service";
import type { Principal } from "../types";
import { definedBy, grantsSourceOf, signInOver, type AnyDefined, type App } from "./app";
import { createServerLogger } from "./logger";
import { endAll, exit, readEnvFiles, refuse, takeStdout } from "./ownProcess";
import { Refusal } from "./problems";
import { defaultAccessProblem, jwtSecretFromEnv, versionFromEnv } from "./settings";

type AnyDefinition = AnyDefined["definition"];
type AnySignIn = ReturnType<typeof signInOver>;

/** Who the agent is: it acts for the person of `MCP_USER_ID`, with their grants, or for nobody. */
async function agentOf(signIn: AnySignIn, mcp: AnyDefinition["mcp"]): Promise<Principal | null> {
  const userId = process.env.MCP_USER_ID ?? "";
  if (userId === "") {
    return null;
  }
  const byDefault = async (): Promise<Principal | null> => {
    const { loadPrincipal } = signIn;
    const person = loadPrincipal === undefined ? { userId } : await loadPrincipal(userId);
    return person && { ...person, kind: "agent" };
  };
  const agent = await (mcp?.loadPrincipal === undefined ? byDefault() : mcp.loadPrincipal(userId));
  if (agent === null) {
    throw new QuickdrawError("UNAUTHENTICATED", "MCP_USER_ID names nobody who may sign in");
  }
  return { ...agent, serviceAccess: agent.serviceAccess ?? (await signIn.grants(userId)) };
}

/** Serves an app's tools on `output`. Resolves with what the end needs, once an agent may ask. */
async function serve(app: unknown, output: Writable, ends: AbortSignal) {
  const { qd, definition } = definedBy(app, "startMcp");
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
  const signIn = signInOver(definition, database);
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
    exclude: [...(mcp?.without ?? []), ...(mcp?.exclude ?? [])],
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
  return { closed, database, logger };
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
  const { closed, database, logger } = await load()
    .then(({ app }) => serve(app, output, session.signal))
    .catch((error: unknown) => refuse(guardLogger(createServerLogger()), error));
  await closed;
  session.abort();
  const isClean = await endAll(logger, { "the database": () => database.close() });
  await exit(isClean ? 0 : 1, output);
}
