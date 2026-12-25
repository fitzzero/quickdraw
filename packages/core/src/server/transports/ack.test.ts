// The size of a call's reply (`ack.ts`), as its completion record reports it.
// A reply around a shared run's data is not read again for each caller: its
// size is worked out from the data's, counted once, and has to come to
// exactly what the text sent holds.

import { Encoder, PacketType } from "socket.io-parser";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { defineContract, query } from "../../index";
import { alice, bob, deferred, qd, setup, tick } from "../__tests__/fixtures";
import type { DispatchResult, SharedData } from "../index";
import {
  acknowledge,
  callAcknowledgement,
  createReplyMeter,
  INTERNAL_FAILURE,
  type ReplyMeter,
} from "./ack";

const reports = defineContract("reportService", {
  methods: { all: query({ input: z.object({}), output: z.any() }) },
});

/** Sends replies as a socket does, and keeps their text. */
function sending(meter: ReplyMeter) {
  const texts: string[] = [];
  const errors: unknown[] = [];
  const encoder = new (meter.parser?.Encoder ?? Encoder)();
  const ack = (reply: unknown): void => {
    const [text] = encoder.encode({ type: PacketType.ACK, nsp: "/", id: 7, data: [reply] });
    texts.push(String(text));
  };
  const respond = (result: DispatchResult, shared?: SharedData): number | undefined =>
    acknowledge(
      meter,
      ack,
      callAcknowledgement(meter, result, shared),
      INTERNAL_FAILURE,
      (error) => {
        errors.push(error);
      },
    );
  return { texts, errors, respond };
}

/** Three callers of one shared run that answers `data`: what each was sent, and the size each record has. */
async function answered(data: unknown, options: { version?: string; binary?: boolean } = {}) {
  const { version, binary = false } = options;
  const opened = deferred();
  const handler = vi.fn(async () => {
    await opened.promise;
    return data;
  });
  const service = qd.defineService(reports, {
    methods: {
      all: {
        access: "public",
        share: "all",
        ...(version === undefined ? {} : { version: () => version }),
        handler,
      },
    },
  });
  const { call, records } = setup([service]);
  const { texts, errors, respond } = sending(createReplyMeter(binary));
  const calls = [alice, bob, null].map((principal) =>
    call({ service: "reportService", method: "all", input: {}, principal, respond }),
  );
  await tick();
  opened.resolve();
  await Promise.all(calls);
  expect(handler).toHaveBeenCalledTimes(1);
  return { texts, errors, sizes: records.map(({ bytes }) => bytes) };
}

const sizeOf = (text: string): number => Buffer.byteLength(text, "utf8");

describe("the size of a shared run's reply", () => {
  const values: Readonly<Record<string, unknown>> = {
    "plain ASCII": [{ id: "r1", title: "a plain card" }],
    accents: [{ id: "r1", title: "Größe, café, naïve" }],
    "emoji and other scripts": [{ id: "r1", title: "🚀 fertig ✅ 日本語" }],
    "lone surrogates": [{ id: "r1", title: "\ud83d broken \udc00" }],
    "no rows": [],
    null: null,
  };

  it.each(Object.entries(values))("is that of the whole text it sent, with %s", async (_, data) => {
    // The envelope around the data can hold any text too: a version is the app's.
    for (const version of [undefined, "rev-1", "Stand 3 ✅"]) {
      const { texts, sizes, errors } = await answered(
        data,
        version === undefined ? {} : { version },
      );
      const text = `37${JSON.stringify([{ ok: true, d: data, ...(version === undefined ? {} : { v: version }) }])}`;
      expect(texts).toEqual([text, text, text]);
      expect(sizes).toEqual([sizeOf(text), sizeOf(text), sizeOf(text)]);
      expect(errors).toEqual([]);
    }
  });

  it("counts the data's bytes once, however many callers it has", async () => {
    const data = Array.from({ length: 200 }, (_, index) => ({ id: `r${index}`, title: "é" }));
    const { length } = JSON.stringify(data);
    const byteLength = vi.spyOn(Buffer, "byteLength");
    try {
      const { sizes } = await answered(data);
      const read = byteLength.mock.calls.filter(([text]) => String(text).length >= length);
      expect(read).toHaveLength(1);
      expect(new Set(sizes).size).toBe(1);
    } finally {
      byteLength.mockRestore();
    }
  });

  it("is that of the envelope alone for a reply of undefined, which has no text", async () => {
    const { texts, sizes } = await answered(undefined);
    expect(texts[0]).toBe('37[{"ok":true}]');
    expect(sizes).toEqual(texts.map(sizeOf));
  });

  it("is that of the INTERNAL reply when the data can't be written as JSON", async () => {
    const { texts, sizes, errors } = await answered({ big: 1n });
    const failure = `37${JSON.stringify([INTERNAL_FAILURE])}`;
    expect(texts).toEqual([failure, failure, failure]);
    expect(sizes).toEqual(texts.map(sizeOf));
    expect(errors).toEqual([expect.any(TypeError), expect.any(TypeError), expect.any(TypeError)]);
  });

  it("is not counted at all with the stock parser", async () => {
    const { texts, sizes } = await answered([{ id: "r1" }], { binary: true });
    expect(texts[0]).toBe('37[{"ok":true,"d":[{"id":"r1"}]}]');
    expect(sizes).toEqual([0, 0, 0]);
  });
});
