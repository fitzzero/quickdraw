import type { CallRecord } from "@fitzzero/quickdraw-core/server";
import { expect, it } from "vitest";
import { lineOf } from "../src/records.js";

const record: CallRecord = {
  service: "messageService",
  method: "post",
  kind: "mutation",
  transport: "socket",
  requestId: "r1",
  outcome: "ok",
  durationMs: 12,
  queueMs: 0,
  stages: { input: 0, access: 2, version: 0, handler: 10, output: 0 },
  bytes: 20,
  shared: false,
  sqlStatements: 3,
};

it("shows a call on one line", () => {
  expect(lineOf(record)).toBe("messageService.post 12 ms");
});
