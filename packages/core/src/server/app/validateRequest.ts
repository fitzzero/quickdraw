// Checks what a request to a route of the app's own brings along. The
// services need none of it: the dispatcher checks a method's input by its
// contract. It takes any schema that a contract takes.

import type { InferOutput, StandardSchemaV1 } from "../../contract/standardSchema";
import { validateNow } from "../../contract/validateNow";
import { toWireIssues } from "../pipeline/validation";

/** Where a request carries what is checked, for the refusal to name. */
type RequestSource = "body" | "query" | "params" | "headers";

/** What a refusal goes out by: Express's response, or anything with its `status` and `json`. */
interface JsonResponse {
  status(code: number): { json(body: unknown): unknown };
}

/**
 * The messages for each field, by its name: `{ name: ["Too short"] }`. The
 * names can be the caller's own, `constructor` among them, so nothing is
 * looked up in a plain object.
 */
function byField(issues: ReturnType<typeof toWireIssues>): Record<string, string[]> {
  const fields = new Map<string, string[]>();
  for (const { path, message } of issues) {
    const [field] = path;
    if (field !== undefined) {
      const name = String(field);
      const messages = fields.get(name) ?? [];
      messages.push(message);
      fields.set(name, messages);
    }
  }
  return Object.fromEntries(fields);
}

/**
 * Checks what a request brings along against `schema`: what the schema makes
 * of it, or `undefined` once it was refused with 400 and what is wrong with
 * each field, `{ error, details: { name: ["Too short"] } }`.
 *
 * @example
 * const body = validateRequest(schema, req.body, res);
 * if (body === undefined) return;
 */
export function validateRequest<S extends StandardSchemaV1>(
  schema: S,
  source: unknown,
  res: JsonResponse,
  location: RequestSource = "body",
): InferOutput<S> | undefined {
  const checked = validateNow(schema, source);
  if (checked === "async") {
    throw new TypeError(
      "validateRequest: the schema answers with a promise (an async refinement), which it can't wait for",
    );
  }
  if (checked.issues !== undefined) {
    res.status(400).json({
      error: `Invalid request ${location}`,
      details: byField(toWireIssues(checked.issues)),
    });
    return undefined;
  }
  return checked.value as InferOutput<S>;
}
