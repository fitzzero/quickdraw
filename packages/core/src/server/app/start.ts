// An app's server in this process: what the quickdraw template's
// `apps/api/src/index.ts` did, in its order. The files with settings come
// first, since everything after them reads the settings. It says everything
// that is wrong with them at once, opens the port only once the services have
// started, and ends in the order in which nothing gets lost: the server and
// its services, the last traces, the database.

import { guardLogger } from "../observability/guardLogger";
import { signInOver, type AnyDefined } from "./app";
import { buildApp } from "./build";
import { createServerLogger } from "./logger";
import { endAll, exit, listen, readEnvFiles, refuse, toldToStop } from "./ownProcess";
import { appProblems, Refusal } from "./problems";
import { portFromEnv, versionFromEnv } from "./settings";
import type { GivenSignIn } from "./signIn";
import { sweepSessions } from "./sweepSessions";
import { startTraces } from "./traces";

/** Starts an app in this process: `App.start`. */
export async function startApp(defined: AnyDefined): Promise<void> {
  const { definition } = defined;
  const { name, database } = definition;
  const logger = guardLogger(definition.logger ?? createServerLogger());
  // Heard from the start: a process that is told to stop as it starts does so once it can
  const told = toldToStop(logger);
  // Whoever only hears what is wrong with the settings has opened nothing
  let isDatabaseOpen = false;
  try {
    readEnvFiles(definition.envFiles);
    const version = versionFromEnv(definition.version);
    const traces = await startTraces({ name, version, logger });
    let own: GivenSignIn | undefined;
    const signIn = (): GivenSignIn => (own ??= signInOver(definition, database));
    const problems = appProblems(definition, signIn, "problems" in traces ? traces.problems : []);
    if ("problems" in traces || problems.length > 0) {
      throw new Refusal(problems);
    }

    const { tracing } = traces;
    isDatabaseOpen = true;
    const app = await buildApp(defined, { database, signIn: signIn(), logger, tracing });
    try {
      const port = await listen(app.server.httpServer, portFromEnv());
      logger.info(`API running at http://${process.env.SERVER_IP ?? "localhost"}:${port}`);
    } catch (error) {
      // The services have started, and what they opened wants its end
      await app.close();
      throw error;
    }
    const endSweep = sweepSessions(app.keys.sessions, logger);

    void told.then(async () => {
      const swept = endSweep();
      const isClean = await endAll(logger, {
        "the server": app.close,
        "the traces": traces.stop,
        "the sessions": () => swept,
        "the database": () => database.close(),
      });
      await exit(isClean ? 0 : 1);
    });
  } catch (error) {
    await refuse(
      logger,
      error,
      isDatabaseOpen ? { "the database": () => database.close() } : undefined,
    );
  }
}
