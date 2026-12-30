// The Express app of a server that `defineApp` builds, up to the sign-in's
// routes: how many proxies to believe, the headers that protect a page, who
// may ask from another address, JSON, and two addresses that say the server
// is there. And what comes behind the last route: the answer for errors.
//
// The headers are those of `helmet()`, and the answers to a page elsewhere
// those of `cors({ credentials: true })`. An app had both packages for these
// few lines. Core has them for its tests alone, which compare each header.

import { STATUS_CODES } from "node:http";
import express, {
  type ErrorRequestHandler,
  type Express,
  type Request,
  type RequestHandler,
} from "express";
import type { Logger } from "../../contract/logger";
import { describeError } from "../pipeline/metrics";
import type { TrustProxy } from "./settings";

/** What a browser is told with every answer: `helmet`'s twelve headers. */
const PROTECTING = Object.entries({
  "Content-Security-Policy": [
    "default-src 'self'",
    "base-uri 'self'",
    "font-src 'self' https: data:",
    "form-action 'self'",
    "frame-ancestors 'self'",
    "img-src 'self' data:",
    "object-src 'none'",
    "script-src 'self'",
    "script-src-attr 'none'",
    "style-src 'self' https: 'unsafe-inline'",
    "upgrade-insecure-requests",
  ].join(";"),
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Origin-Agent-Cluster": "?1",
  "Referrer-Policy": "no-referrer",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "X-DNS-Prefetch-Control": "off",
  "X-Download-Options": "noopen",
  "X-Frame-Options": "SAMEORIGIN",
  "X-Permitted-Cross-Domain-Policies": "none",
  "X-XSS-Protection": "0",
});

const protect: RequestHandler = (_req, res, next) => {
  for (const [name, value] of PROTECTING) {
    res.setHeader(name, value);
  }
  next();
};

/** Whether a page at `origin` may ask. A request without one comes from no page of another address. */
export type IsAllowed = (origin: string | undefined) => boolean;

/**
 * Answers the pages that may ask from another address, with cookies: their
 * address back, and what a browser wants to know before it asks. Any other
 * page gets no such header, and its browser keeps the answer from it.
 */
function answerElsewhere(isAllowed: IsAllowed): RequestHandler {
  return (req, res, next) => {
    const { origin } = req.headers;
    if (!isAllowed(origin)) {
      next();
      return;
    }
    if (origin !== undefined) {
      res.setHeader("Access-Control-Allow-Origin", origin);
    }
    res.vary("Origin");
    res.setHeader("Access-Control-Allow-Credentials", "true");
    if (req.method !== "OPTIONS") {
      next();
      return;
    }
    res.setHeader("Access-Control-Allow-Methods", "GET,HEAD,PUT,PATCH,POST,DELETE");
    res.vary("Access-Control-Request-Headers");
    const headers = req.headers["access-control-request-headers"];
    if (headers !== undefined && headers !== "") {
      res.setHeader("Access-Control-Allow-Headers", headers);
    }
    // Safari waits for a body otherwise
    res.setHeader("Content-Length", "0");
    res.status(204).end();
  };
}

const RAW_BODIES = new WeakMap<object, Buffer>();

/**
 * A request's JSON body as it came, byte by byte, or `undefined` when it had
 * none. For an address that another service calls and signs: the signature
 * is over these bytes, and `req.body` written out again has others.
 *
 * @example
 * express.post("/webhooks/payments", (req, res) => {
 *   const event = payments.verify(rawBodyOf(req), req.get("signature"));
 * });
 */
export function rawBodyOf(req: object): Buffer | undefined {
  return RAW_BODIES.get(req);
}

/** Options of {@link createExpress}. */
export interface ExpressOptions {
  /** Never `true`: then anybody could name an address of their own, and walk past every limit. */
  readonly trustProxy: TrustProxy;
  readonly isAllowed: IsAllowed;
  /** What `/api` says that runs here. */
  readonly version: string;
  /** The largest JSON body, in bytes. Default: 100 KB. */
  readonly maxBodyBytes?: number | undefined;
}

/** The app up to the sign-in's routes. `make` is Express itself, or its next version in a test. */
export function createExpress(
  { trustProxy, isAllowed, version, maxBodyBytes }: ExpressOptions,
  make: () => Express = express,
): Express {
  const app = make();
  app.disable("x-powered-by");
  app.set("trust proxy", trustProxy);
  app.use(protect);
  app.use(answerElsewhere(isAllowed));
  app.use(
    express.json({
      limit: maxBodyBytes ?? "100kb",
      // A call over HTTP may have a bare text or number for its input
      strict: false,
      verify: (req, _res, body) => {
        RAW_BODIES.set(req, body);
      },
    }),
  );
  app.get("/health", (_req, res) => {
    res.json({ status: "ok", timestamp: new Date().toISOString() });
  });
  app.get("/api", (_req, res) => {
    res.json({ message: "API is running", version });
  });
  return app;
}

/** The status from 400 up that an error carries, as those of `express.json` do, else 500. */
function statusOf(error: unknown): number {
  const { status, statusCode } = (error ?? {}) as {
    readonly status?: unknown;
    readonly statusCode?: unknown;
  };
  const said = status ?? statusCode;
  return typeof said === "number" && said >= 400 && said in STATUS_CODES ? said : 500;
}

/**
 * What stands behind the last route, in the place of Express's own, which
 * prints a stack trace for every refused body. One line in the log, and to
 * the outside the status's own words, never the error's.
 *
 * Below 500 it's the caller's mistake: `info`, without the error's text, which
 * can quote the body. From 500 up it's ours: `error`, with what is worth
 * knowing of it. The path is logged without its query, which can hold a
 * sign-in's code.
 */
export function errorHandler(logger: Logger): ErrorRequestHandler {
  // Express takes only a function of four parameters for one
  return (error: unknown, req: Request, res, _next) => {
    const status = statusOf(error);
    const request = { status, method: req.method, path: req.path };
    if (status >= 500) {
      logger.error("Request failed", { ...request, error: describeError(error) });
    } else {
      logger.info("Request refused", request);
    }
    // Too late for another status: a closed connection says that the answer isn't whole
    if (res.headersSent) {
      req.socket.destroy();
      return;
    }
    res.status(status).json({ error: STATUS_CODES[status] });
  };
}
