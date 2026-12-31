// Whom an agent acts for: `startMcp` asks at the first call.

import { QuickdrawError } from "../../protocol/errors";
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
