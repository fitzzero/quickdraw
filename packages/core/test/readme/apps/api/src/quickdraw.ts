import { initQuickdraw, type Principal } from "@fitzzero/quickdraw-core/server";
import type { db } from "@project/db";
import type { contracts } from "@project/shared";

/** Who calls: a signed-in user, or an agent acting for one. */
export interface AppPrincipal extends Principal {
  readonly kind: "user" | "agent";
}

/** The app's types, stated once: every service, handler and caller is typed from them. */
export interface AppTypes {
  readonly db: typeof db;
  readonly principal: AppPrincipal;
  /** What the MCP bridge's context hook gives an agent's calls, as `ctx.mcp`. */
  readonly mcp: { readonly scopes: readonly string[] };
  readonly contracts: typeof contracts;
}

export const qd = initQuickdraw<AppTypes>();
