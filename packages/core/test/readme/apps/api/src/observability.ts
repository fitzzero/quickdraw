// The README's observability example.

import { db } from "@project/db";
import { qd } from "./quickdraw";
import { app } from "./server";
import { projectService } from "./services/project";
import { taskService } from "./services/task";

const services = [projectService, taskService];

// #region otel
import { metrics, trace } from "@opentelemetry/api";
import {
  otelOnCall,
  otelOnCollectionRead,
  otelOnFlush,
  otelTracing,
} from "@fitzzero/quickdraw-core/server/otel";

const meter = metrics.getMeter("api");
const tracer = trace.getTracer("api");

export const server = qd.createServer({
  app,
  services,
  db,
  // logs each method's p50 and p95 once a minute
  callStats: true,
  // warns when the event loop's p99 delay passes 200 ms
  stallWatchdog: true,
  // runs each call inside a span, with its queries in it
  tracing: otelTracing({ tracer }),
  onCall: otelOnCall({ meter }),
  // qd:col:sub and qd:col:items are not calls: they have their own hook
  onCollectionRead: otelOnCollectionRead({ meter }),
  // the live updates a call's writes send leave after its reply
  onFlush: otelOnFlush({ meter }),
});
// #endregion
