// startTraces: off without the endpoint, refuses a wrong setting, sends a
// call's span to the endpoint, and warns once when nothing takes the traces.
// That it loads its packages only then, and says which ones are missing, is
// in start.test.ts, on real processes.

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureLogger } from "../__tests__/fixtures";
import { startTraces } from "./traces";

let backend: Server | undefined;

beforeEach(() => {
  for (const name of ["OTEL_TRACES_SAMPLER_ARG", "OTEL_SERVICE_NAME"]) {
    vi.stubEnv(name, undefined);
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
  backend?.close();
  backend = undefined;
});

/** A backend that answers every export with `status`; what it was sent, and to which path. */
async function startBackend(status: number): Promise<{ path: string; body: string }[]> {
  const sent: { path: string; body: string }[] = [];
  const server = createServer((req, res) => {
    const pieces: Buffer[] = [];
    req.on("data", (piece: Buffer) => pieces.push(piece));
    req.on("end", () => {
      sent.push({ path: req.url ?? "", body: Buffer.concat(pieces).toString("latin1") });
      res.writeHead(status).end();
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  backend = server;
  const { port } = server.address() as AddressInfo;
  vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", `http://127.0.0.1:${port}`);
  return sent;
}

/** Starts the traces, runs one call inside a span and stops, which sends it. */
async function traceOnce(logger = captureLogger()) {
  const traces = await startTraces({ name: "acme-books", version: "1.4.0", logger });
  if ("problems" in traces) {
    throw new Error(traces.problems.join("; "));
  }
  const call = {
    service: "chatService",
    name: "get",
    requestId: "1",
    transport: "socket",
  } as const;
  await traces.tracing?.run({ kind: "call", ...call }, () => Promise.resolve());
  await traces.stop();
  return logger;
}

const start = () => startTraces({ name: "acme-books", logger: captureLogger() });

describe("startTraces", () => {
  it("traces nothing without the endpoint, whatever the ratio", async () => {
    vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", "");
    vi.stubEnv("OTEL_TRACES_SAMPLER_ARG", "abc");
    expect(await start()).toMatchObject({ tracing: undefined });
  });

  it.each(["abc", "1.5", "-1"])("refuses the ratio %s", async (ratio) => {
    vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", "http://localhost:4318");
    vi.stubEnv("OTEL_TRACES_SAMPLER_ARG", ratio);
    expect(await start()).toEqual({
      problems: [`OTEL_TRACES_SAMPLER_ARG must be a number from 0 to 1, not "${ratio}"`],
    });
  });

  it("refuses an endpoint without http://, which the exporter would replace with localhost, and a wrong ratio beside it", async () => {
    vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", "traces.example.com:4318");
    vi.stubEnv("OTEL_TRACES_SAMPLER_ARG", "10%");
    expect(await start()).toEqual({
      problems: [
        "OTEL_EXPORTER_OTLP_ENDPOINT must be an http:// or https:// URL",
        'OTEL_TRACES_SAMPLER_ARG must be a number from 0 to 1, not "10%"',
      ],
    });
  });

  it("sends a span to the endpoint when it stops, under the app's name", async () => {
    const sent = await startBackend(200);
    await traceOnce();
    expect(sent.map(({ path }) => path)).toEqual(["/v1/traces"]);
    for (const text of ["acme-books", "1.4.0", "chatService.get"]) {
      expect(sent[0]?.body).toContain(text);
    }
    vi.stubEnv("OTEL_SERVICE_NAME", "another-name");
    await traceOnce();
    expect(sent[1]?.body).toContain("another-name");
    expect(sent[1]?.body).not.toContain("acme-books");
  });

  it("sends nothing at a ratio of 0", async () => {
    const sent = await startBackend(200);
    vi.stubEnv("OTEL_TRACES_SAMPLER_ARG", "0");
    await traceOnce();
    expect(sent).toEqual([]);
  });

  it("warns, and stops all the same, when the backend refuses the traces", async () => {
    await startBackend(400);
    const logger = await traceOnce();
    expect(logger.at("warn").map(({ message }) => message)).toEqual([
      "Traces are not reaching OTEL_EXPORTER_OTLP_ENDPOINT, and are dropped",
    ]);
  });
});
