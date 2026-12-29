// Measuring collection reads (`qd:col:sub` and `qd:col:items`) for the
// dispatcher's `onCollectionReadStart` and `onCollectionRead`. They are not
// calls, so `onCall` never sees them: a read is recorded from its frame's
// arrival, through its wait for a slot in the socket's lane of subscription
// work (`emit/lane.ts`), until its reply was sent, with the reply's size as
// the transport measured it (`emit/answer.ts`). A frame sent without an
// acknowledgement is ignored, unrecorded, as `answerEvent` ignores it. A
// failure is recorded too, with its code as the outcome: a malformed frame,
// an unknown collection (`known: false`), a refused scope, a full lane.
//
// With the app's `tracing` (`observability/tracing.ts`), all of that runs
// inside the read's own span.
//
// The frame's names come from the client. `known` says whether the server
// serves that collection, so a metric can record every unknown name under one
// value; a name or scope that is not a string is recorded as `""`, and one
// longer than 256 characters is cut to 256.

import { MAX_SCOPE_LENGTH } from "../../protocol/version";
import { failureOf, reply, type Ask } from "../emit/answer";
import { laneOf } from "../emit/lane";
import type {
  CallOutcome,
  CollectionReadKind,
  CollectionReadRecord,
  CollectionReadRecorder,
  CollectionReadStart,
} from "../pipeline/metrics";
import type { QuickdrawServerSocket, SocketContext } from "../transports/types";
import type { CollectionHub } from "./bind";

type UnknownRecord = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nameOf(value: unknown): string {
  return typeof value === "string" ? value.slice(0, MAX_SCOPE_LENGTH) : "";
}

/** What a frame says about the read before it is validated: never throws. */
function startOf(
  hub: CollectionHub,
  event: "sub" | "items",
  frame: unknown,
  requestId: string,
): CollectionReadStart {
  const fields: UnknownRecord = isRecord(frame) ? frame : {};
  const service = nameOf(fields.s);
  const collection = nameOf(fields.c);
  const kind: CollectionReadKind =
    event === "items" ? "items" : fields.since === undefined ? "sub" : "resume";
  const known =
    service !== "" &&
    collection !== "" &&
    service === fields.s &&
    collection === fields.c &&
    hub.collections.routes.find(service, collection) !== undefined;
  return {
    requestId,
    service,
    collection,
    scope: nameOf(fields.scope),
    kind,
    cursor: event === "sub" && fields.cursor !== undefined,
    known,
  };
}

type Answered = Pick<
  CollectionReadRecord,
  "outcome" | "resumed" | "itemCount" | "indexCount" | "indexTruncated"
>;

function lengthOf(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

/** The outcome and counts of a reply: never throws. */
function answeredOf(answer: unknown): Answered {
  if (!isRecord(answer) || answer.ok !== true) {
    const error = isRecord(answer) && isRecord(answer.e) ? answer.e : {};
    const code = typeof error.code === "string" ? error.code : "INTERNAL";
    return { outcome: code as CallOutcome, resumed: false, itemCount: 0 };
  }
  if (answer.resumed === true) {
    return { outcome: "ok", resumed: true, itemCount: lengthOf(answer.deltas) };
  }
  return {
    outcome: "ok",
    resumed: false,
    itemCount: lengthOf(answer.items),
    ...(Array.isArray(answer.index) ? { indexCount: answer.index.length } : {}),
    ...(answer.indexTruncated === true ? { indexTruncated: true } : {}),
  };
}

/**
 * Registers the listener of a collection read, which `take` takes as it
 * arrives, answered in the socket's lane as `answerEvent` answers it, and each read handed to
 * `recorder`. Never throws, and the promise it starts never rejects.
 */
export function answerCollectionRead(
  hub: CollectionHub,
  recorder: CollectionReadRecorder,
  socket: QuickdrawServerSocket,
  context: SocketContext,
  event: string,
  read: "sub" | "items",
  take: (frame: unknown) => Ask,
): void {
  const lane = laneOf(socket, context);
  socket.on(event, (frame: unknown, ack: unknown) => {
    if (typeof ack !== "function") {
      context.logger.debug(`Ignored a ${event} sent without an acknowledgement`, {
        category: "quickdraw.socket",
        socketId: socket.id,
      });
      return;
    }
    const startedAt = performance.now();
    const start = startOf(hub, read, frame, crypto.randomUUID());
    const ask = take(frame);
    const answerRead = async (done?: (record: CollectionReadRecord) => void): Promise<void> => {
      recorder.start(start);
      let queueMs: number | undefined;
      let answer: unknown;
      try {
        answer = await lane(async (slot) => {
          queueMs = slot.queueMs;
          return await ask.work();
        });
      } catch (error) {
        answer = failureOf(context, socket, event, error);
      } finally {
        ask.end();
      }
      const durationMs = performance.now() - startedAt;
      const answered = answeredOf(answer);
      // Without a slot, it was refused at once, or its socket left as it waited.
      queueMs ??= answered.outcome === "CANCELLED" ? durationMs : 0;
      const bytes = reply(socket, context, ack, answer);
      const record = { ...start, ...answered, durationMs, queueMs, bytes };
      done?.(record);
      recorder.end(record);
    };
    if (recorder.tracing === undefined) {
      void answerRead();
      return;
    }
    const { service, collection, kind, requestId, known } = start;
    const name = `${collection}.${kind}`;
    void recorder.tracing.run(
      { kind: "collection", service, name, requestId, transport: "socket" },
      known,
      answerRead,
    );
  });
}
