// What an app says of its tools for an agent: `mcp` in `defineApp`'s argument.
// These are types alone, so nothing is loaded by it.

import type { SessionKeys } from "../auth";
import type { Dispatcher } from "../dispatcher";
import type { McpCustomTool, McpMethodRef, McpToolInputSchema } from "../mcp";
import type { AnyService } from "../service";
import type { MaybePromise, Principal } from "../types";

/** What the app's own tools have to work with. */
export interface McpRunning<S extends readonly AnyService[] = readonly AnyService[], D = unknown> {
  /** Calls the services, in this process. */
  readonly dispatcher: Dispatcher<S>;
  /**
   * Where sessions are, and their secret. Whoever reads it needs `JWT_SECRET`,
   * outside development and tests: it throws without.
   */
  readonly keys: SessionKeys;
  readonly database: D;
  /** Goes off when the agent's session ends: whoever still waits then waits for nobody. */
  readonly ends: AbortSignal;
  /**
   * Gives a tool back as it is, once its handler's `arguments` have the types
   * of its `inputSchema`. TypeScript finds them for one tool at a time, and
   * not in a list that a function returns.
   */
  readonly tool: <I extends McpToolInputSchema>(own: McpCustomTool<S, I>) => McpCustomTool<S>;
}

/**
 * Open until the app's principal is known. Said right away, TypeScript would
 * take the `kind: "agent"` of a function that is written inside `defineApp`
 * for any text, and refuse it.
 */
type LoadAgent<P extends Principal> = [P] extends [Principal]
  ? (userId: string) => MaybePromise<P | null>
  : never;

/** What an agent gets of an app: a tool for each method of each service, unless this says otherwise. */
export interface McpDefinition<
  P extends Principal = Principal,
  S extends readonly AnyService[] = readonly AnyService[],
  D = unknown,
> {
  /** Services that an agent gets no tools of. */
  readonly without?: readonly S[number]["name"][];
  /** Methods that an agent gets no tool for: `"chatService.deleteChat"`. */
  readonly exclude?: readonly McpMethodRef<S>[];
  /**
   * The app's own tools, listed after those of the services.
   *
   * @example
   * tools: ({ tool, database }) => [
   *   tool({
   *     name: "find_book",
   *     description: "Finds a book by its title.",
   *     inputSchema: z.object({ title: z.string() }),
   *     handler: ({ arguments: { title } }) => findBook(database.db, title),
   *   }),
   * ],
   */
  readonly tools?: (running: McpRunning<S, D>) => readonly McpCustomTool<S>[];
  /**
   * Who an agent is that acts for a person, or `null` to refuse it. It has
   * that person's grants, unless this gives it `serviceAccess`. Default: who
   * the sign-in's `loadPrincipal` says the person is, with the kind `"agent"`.
   */
  readonly loadPrincipal?: LoadAgent<P>;
}
