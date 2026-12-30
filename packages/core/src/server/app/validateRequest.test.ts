// validateRequest: what a route of the app's own gets of a request, and the
// refusal, with any schema that a contract takes.

import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";
import { z as z3 } from "zod3";
import type { StandardSchemaV1 } from "../../contract/standardSchema";
import { validateRequest } from "./validateRequest";

/** A response that records the status and the body it was sent. */
function recordingResponse() {
  const sent: { status?: number; body?: unknown } = {};
  const res: Parameters<typeof validateRequest>[2] = {
    status(code) {
      sent.status = code;
      return {
        json(body) {
          sent.body = body;
        },
      };
    },
  };
  return { res, sent };
}

describe.each([
  ["zod 4", z.object({ name: z.string().min(1), count: z.number().int() })],
  // The type says zod 4's, which has the same words for what is used here
  ["zod 3", z3.object({ name: z3.string().min(1), count: z3.number().int() }) as never],
] as [string, z.ZodType<{ name: string; count: number }>][])(
  "validateRequest with %s",
  (_, schema) => {
    it("answers what the schema makes of it and sends nothing", () => {
      const { res, sent } = recordingResponse();
      const body = validateRequest(schema, { name: "a", count: 2, extra: true }, res);
      expect(body).toEqual({ name: "a", count: 2 });
      expect(sent).toEqual({});
      expectTypeOf(body).toEqualTypeOf<{ name: string; count: number } | undefined>();
    });

    it("answers 400 with each field's errors, naming where it was, and undefined", () => {
      const { res, sent } = recordingResponse();
      expect(validateRequest(schema, { name: "", count: 1.5 }, res, "query")).toBeUndefined();
      expect(sent).toEqual({
        status: 400,
        body: {
          error: "Invalid request query",
          details: { name: [expect.any(String)], count: [expect.any(String)] },
        },
      });
    });

    it("refuses what is no object at all", () => {
      const { res, sent } = recordingResponse();
      expect(validateRequest(schema, undefined, res)).toBeUndefined();
      expect(sent).toEqual({ status: 400, body: { error: "Invalid request body", details: {} } });
    });
  },
);

describe("validateRequest", () => {
  it("puts what is wrong deep inside a field under the field's name", () => {
    const { res, sent } = recordingResponse();
    const schema = z.object({ keys: z.object({ auth: z.string(), p256dh: z.string() }) });
    expect(validateRequest(schema, { keys: {} }, res)).toBeUndefined();
    expect(sent.body).toMatchObject({
      details: { keys: [expect.any(String), expect.any(String)] },
    });
  });

  it("refuses a field that has the name of what every object has", () => {
    const { res, sent } = recordingResponse();
    const source: unknown = JSON.parse('{"constructor":"x","toString":"x","own":"x"}');
    expect(validateRequest(z.record(z.string(), z.number()), source, res)).toBeUndefined();
    expect(sent.status).toBe(400);
    expect(Object.entries((sent.body as { details: object }).details)).toEqual([
      ["constructor", [expect.any(String)]],
      ["toString", [expect.any(String)]],
      ["own", [expect.any(String)]],
    ]);
  });

  it("takes a schema of another library, and refuses one that answers later", () => {
    const own = (answer: "now" | "later"): StandardSchemaV1<unknown, string> => ({
      "~standard": {
        version: 1,
        vendor: "test",
        validate: (value) =>
          answer === "now" ? { value: String(value) } : Promise.resolve({ value: "x" }),
      },
    });
    const { res } = recordingResponse();
    expect(validateRequest(own("now"), 12, res)).toBe("12");
    expect(() => validateRequest(own("later"), 12, res)).toThrow(/answers with a promise/);
  });
});
