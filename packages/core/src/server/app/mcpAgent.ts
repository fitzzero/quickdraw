// Whom an agent acts for, which `startMcp` asks at the first call, and which
// services are no agent's.

import { QuickdrawError } from "../../protocol/errors";
import { pushFactsOf } from "../kits/push/served";
import type { AnyService } from "../service";
import type { Principal } from "../types";
import type { AnyDefined } from "./app";
import type { SignIn } from "./signIn";

/** Who the agent is: it acts for the person of `MCP_USER_ID`, with their grants, or for nobody. */
export async function agentOf(
  signIn: SignIn,
  mcp: AnyDefined["definition"]["mcp"],
): Promise<Principal | null> {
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

/**
 * The names of the services whose methods no agent gets as tools: a push
 * belongs to a person's browser. The push service is left out as a whole, with
 * the methods that the app added to it, whatever its `kinds` say.
 */
export function notForAgents(services: readonly AnyService[]): string[] {
  return services.filter((service) => pushFactsOf(service) !== undefined).map(({ name }) => name);
}
