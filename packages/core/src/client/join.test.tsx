// `useJoin` (finding F4.3) against a real server: a joining call runs on the
// first hello, again after every reconnect (a new socket is in no room) and
// for a new input, never on a re-render; a refusal shows until the next
// hello; `enabled: false` joins nothing; an input's answer is never shown
// for another input; the events that arrive right behind an answer are heard
// after it, over a WebSocket and over polling. Then the same hook on a mock
// client.

import { act, fireEvent, render, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { QuickdrawError, defineContract, mutation, query } from "../index";
import { deferred } from "../server/__tests__/fixtures";
import { initQuickdraw, type Principal } from "../server/index";
import { createMockClient, renderWithQuickdraw } from "../testing/client";
import { createTestApp, type TestApp } from "../testing/index";
import { holdOutput } from "./__tests__/fixtures";
import { useQuickdrawContext } from "./context";
import { createQuickdrawClient } from "./createClient";
import { useJoin, type JoinMember } from "./join";
import { QuickdrawProvider, useQuickdraw } from "./provider";

const server = initQuickdraw<{ principal: Principal }>();
const roomInput = z.object({ room: z.string() });

const lobby = defineContract("lobbyService", {
  methods: {
    enter: mutation({ input: roomInput, output: z.object({ room: z.string(), n: z.number() }) }),
    look: query({ input: roomInput, output: z.number() }),
  },
});

/** Every join the server ran, in order. */
const entered: { readonly userId: string; readonly room: string }[] = [];
/** Rooms `enter` refuses with CONFLICT. */
const full = new Set<string>();

const lobbyService = server.defineService(lobby, {
  methods: {
    enter: {
      access: "authenticated",
      handler: ({ input, ctx }) => {
        if (full.has(input.room)) {
          throw new QuickdrawError("CONFLICT", "The room is full");
        }
        ctx.rooms.join(input.room);
        entered.push({ userId: ctx.principal.userId, room: input.room });
        return { room: input.room, n: entered.length };
      },
    },
    look: {
      access: "authenticated",
      handler: ({ input, ctx }) => {
        ctx.rooms.join(input.room);
        entered.push({ userId: ctx.principal.userId, room: input.room });
        return entered.length;
      },
    },
  },
});

const qd = createQuickdrawClient({ lobby });
const apps: TestApp[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map(async (app) => await app.close()));
  entered.length = 0;
  full.clear();
});

async function start() {
  const app = await createTestApp({ services: [lobbyService] });
  apps.push(app as unknown as TestApp);
  return app;
}

const ada = { userId: "ada" };

function Lobby<Output>({
  member,
  room,
  enabled,
}: {
  readonly member: JoinMember<{ room: string }, Output>;
  readonly room: string;
  readonly enabled?: boolean;
}) {
  const joined = useJoin(member, { room }, { enabled });
  const shown = joined.data === undefined ? "-" : JSON.stringify(joined.data);
  return (
    <>
      <p>{`${joined.status} ${shown} ${joined.error?.code ?? "ok"}`}</p>
      <button type="button" onClick={joined.retry}>
        retry
      </button>
    </>
  );
}

/** Each render of a join of `room`, as `<room> <status> <data> <error code>`. */
function RoomLobby<Output>({
  member,
  room,
  seen,
}: {
  readonly member: JoinMember<{ room: string }, Output>;
  readonly room: string;
  readonly seen: string[];
}) {
  const joined = useJoin(member, { room });
  const data = joined.data === undefined ? "-" : JSON.stringify(joined.data);
  const line = `${room} ${joined.status} ${data} ${joined.error?.code ?? "ok"}`;
  seen.push(line);
  return <p>{line}</p>;
}

/** The renders of `seen` for `room`, from its first. */
const rendersOf = (seen: readonly string[], room: string): string[] =>
  seen.filter((line) => line.startsWith(`${room} `));

describe("useJoin", () => {
  it("joins on the first hello and again after every reconnect, never on a re-render", async () => {
    const app = await start();
    const view = await renderWithQuickdraw(<Lobby member={qd.lobby.enter} room="r1" />, {
      app,
      as: ada,
      client: qd,
    });
    const shown = within(view.container);
    await shown.findByText('joined {"room":"r1","n":1} ok');
    expect(await app.server.presence.users("r1")).toEqual(["ada"]);
    // A new input object of the same value, twice: no call.
    view.rerender(<Lobby member={qd.lobby.enter} room="r1" />);
    view.rerender(<Lobby member={qd.lobby.enter} room="r1" />);
    await view.disconnect();
    // No socket to be in a room with: idle, the last answer kept.
    await shown.findByText('idle {"room":"r1","n":1} ok');
    await waitFor(async () => {
      expect(await app.server.presence.users("r1")).toEqual([]);
    });
    await view.reconnect();
    await shown.findByText('joined {"room":"r1","n":2} ok');
    expect(await app.server.presence.users("r1")).toEqual(["ada"]);
    expect(entered).toEqual([
      { userId: "ada", room: "r1" },
      { userId: "ada", room: "r1" },
    ]);
  });

  it("joins again when the input changes by value, and takes a query member too", async () => {
    const app = await start();
    const view = await renderWithQuickdraw(<Lobby member={qd.lobby.look} room="r1" />, {
      app,
      as: ada,
      client: qd,
    });
    const shown = within(view.container);
    await shown.findByText("joined 1 ok");
    view.rerender(<Lobby member={qd.lobby.look} room="r2" />);
    await shown.findByText("joined 2 ok");
    expect(entered.map(({ room }) => room)).toEqual(["r1", "r2"]);
  });

  it("shows a new input joining, with nothing of the last input's answer, until its own answer", async () => {
    const app = await start();
    const seen: string[] = [];
    const view = await renderWithQuickdraw(
      <RoomLobby member={qd.lobby.enter} room="r1" seen={seen} />,
      { app, as: ada, client: qd },
    );
    const shown = within(view.container);
    await shown.findByText('r1 joined {"room":"r1","n":1} ok');
    view.rerender(<RoomLobby member={qd.lobby.enter} room="r2" seen={seen} />);
    await shown.findByText('r2 joined {"room":"r2","n":2} ok');
    const toR2 = rendersOf(seen, "r2");
    // Joining from its first render, with nothing of r1's, then r2's own answer.
    expect(toR2[0], JSON.stringify(toR2)).toBe("r2 joining - ok");
    expect(toR2.filter((line) => line.includes('"room":"r1"'))).toEqual([]);
    expect(
      toR2.filter((line) => line.includes(" joined ")),
      JSON.stringify(toR2),
    ).toEqual(['r2 joined {"room":"r2","n":2} ok']);
  });

  it("shows a new input's refusal with nothing of the last input's answer", async () => {
    const app = await start();
    full.add("r2");
    const seen: string[] = [];
    const view = await renderWithQuickdraw(
      <RoomLobby member={qd.lobby.enter} room="r1" seen={seen} />,
      { app, as: ada, client: qd },
    );
    const shown = within(view.container);
    await shown.findByText('r1 joined {"room":"r1","n":1} ok');
    view.rerender(<RoomLobby member={qd.lobby.enter} room="r2" seen={seen} />);
    await shown.findByText("r2 error - CONFLICT");
    expect(rendersOf(seen, "r2").filter((line) => line.includes('"room":"r1"'))).toEqual([]);
  });

  it("keeps an input's answer through the same user's reconnect, back on that input", async () => {
    const app = await start();
    const seen: string[] = [];
    const view = await renderWithQuickdraw(
      <RoomLobby member={qd.lobby.enter} room="r1" seen={seen} />,
      { app, as: ada, client: qd },
    );
    const shown = within(view.container);
    await shown.findByText('r1 joined {"room":"r1","n":1} ok');
    view.rerender(<RoomLobby member={qd.lobby.enter} room="r2" seen={seen} />);
    await shown.findByText('r2 joined {"room":"r2","n":2} ok');
    view.rerender(<RoomLobby member={qd.lobby.enter} room="r1" seen={seen} />);
    await shown.findByText('r1 joined {"room":"r1","n":3} ok');
    const back = seen.length;
    await view.disconnect();
    await shown.findByText('r1 idle {"room":"r1","n":3} ok');
    await view.reconnect();
    await shown.findByText('r1 joined {"room":"r1","n":4} ok');
    // The same user, the same input: its answer stays through the reconnect, joining included.
    const since = seen.slice(back);
    expect(
      since.filter((line) => line.includes(" - ")),
      JSON.stringify(since),
    ).toEqual([]);
  });

  it("shows the call's refusal until the next hello", async () => {
    const app = await start();
    const view = await renderWithQuickdraw(<Lobby member={qd.lobby.enter} room="qd:nope" />, {
      app,
      as: ada,
      client: qd,
    });
    await within(view.container).findByText("error - VALIDATION");
    expect(entered).toEqual([]);
  });

  it("runs the call again on retry(), after a refusal (finding F6.3)", async () => {
    full.add("r1");
    const app = await start();
    const view = await renderWithQuickdraw(<Lobby member={qd.lobby.enter} room="r1" />, {
      app,
      as: ada,
      client: qd,
    });
    const shown = within(view.container);
    await shown.findByText("error - CONFLICT");
    // The refusal stands: nothing joins until the user retries.
    full.delete("r1");
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 50);
      });
    });
    expect(shown.getByText("error - CONFLICT")).toBeTruthy();
    fireEvent.click(shown.getByText("retry"));
    await shown.findByText('joined {"room":"r1","n":1} ok');
    expect(await app.server.presence.users("r1")).toEqual(["ada"]);
    // While disabled or with no socket, retry() does nothing: the next hello joins anyway.
    view.rerender(<Lobby member={qd.lobby.enter} room="r1" enabled={false} />);
    fireEvent.click(shown.getByText("retry"));
    await view.disconnect();
    view.rerender(<Lobby member={qd.lobby.enter} room="r1" />);
    fireEvent.click(shown.getByText("retry"));
    expect(entered).toHaveLength(1);
    await view.reconnect();
    await shown.findByText('joined {"room":"r1","n":2} ok');
  });

  it("joins nothing while disabled, and at once when enabled", async () => {
    const app = await start();
    const view = await renderWithQuickdraw(
      <Lobby member={qd.lobby.enter} room="r1" enabled={false} />,
      { app, as: ada, client: qd },
    );
    const shown = within(view.container);
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 50);
      });
    });
    expect(shown.getByText("idle - ok")).toBeTruthy();
    expect(entered).toEqual([]);
    view.rerender(<Lobby member={qd.lobby.enter} room="r1" enabled />);
    await shown.findByText('joined {"room":"r1","n":1} ok');
  });

  it("drops a join answered after the session changed: never the last user's data or onJoined", async () => {
    const mock = createMockClient({ lobby });
    const answers: ((value: { room: string; n: number }) => void)[] = [];
    mock.lobby.enter.mockImplementation(
      () =>
        new Promise((resolve) => {
          answers.push(resolve);
        }),
    );
    const joined: unknown[] = [];
    function Watched() {
      const join = useJoin(
        mock.lobby.enter,
        { room: "r1" },
        { onJoined: (data) => joined.push(data) },
      );
      return <p>{`${join.status} ${join.data === undefined ? "-" : JSON.stringify(join.data)}`}</p>;
    }
    const view = render(<Watched />, { wrapper: mock.$Provider });
    await waitFor(() => {
      expect(answers).toHaveLength(1);
    });
    // New credentials while the first join is in flight: the hello is gone before the old
    // socket closes, and its answer arrives then.
    act(() => {
      mock.$session({ userId: "bo", isKnown: false, isConnected: false });
    });
    act(() => {
      answers[0]?.({ room: "r1", n: 1 });
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(joined).toEqual([]);
    // The new user's hello joins again.
    act(() => {
      mock.$session({ userId: "bo" });
    });
    await waitFor(() => {
      expect(answers).toHaveLength(2);
    });
    act(() => {
      answers[1]?.({ room: "r1", n: 2 });
    });
    await within(view.container).findByText('joined {"room":"r1","n":2}');
    expect(joined).toEqual([{ room: "r1", n: 2 }]);
  });

  /** A mock whose `enter` answers when the test says, and what each render of a join showed. */
  function heldJoins() {
    const mock = createMockClient({ lobby }, { session: { userId: "ada" } });
    const calls: {
      readonly resolve: (value: { room: string; n: number }) => void;
      readonly reject: (error: unknown) => void;
    }[] = [];
    mock.lobby.enter.mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          calls.push({ resolve, reject });
        }),
    );
    const renders: string[] = [];
    function Watched() {
      const { userId } = useQuickdraw();
      const join = useJoin(mock.lobby.enter, { room: "r1" });
      const data = join.data === undefined ? "-" : JSON.stringify(join.data);
      const shown = `${userId ?? "-"} ${join.status} ${data} ${join.error?.code ?? "ok"}`;
      renders.push(shown);
      return <p>{shown}</p>;
    }
    const view = render(<Watched />, { wrapper: mock.$Provider });
    const last = async (prefix: string): Promise<void> => {
      await waitFor(() => {
        expect(renders.at(-1)?.startsWith(prefix), JSON.stringify(renders)).toBe(true);
      });
    };
    return { mock, calls, renders, shown: within(view.container), last };
  }

  it("shows what a join returned to no other user: not while their hello is awaited, nor after", async () => {
    const { mock, calls, renders, shown, last } = heldJoins();
    await waitFor(() => {
      expect(calls).toHaveLength(1);
    });
    act(() => {
      calls[0]?.resolve({ room: "r1", n: 1 });
    });
    await shown.findByText('ada joined {"room":"r1","n":1} ok');
    // New credentials: the hello is gone until the server names the next user.
    const switched = renders.length;
    act(() => {
      mock.$session({ userId: "bo", isKnown: false, isConnected: false });
    });
    await last("- idle ");
    const waiting = renders.slice(switched);
    expect(
      waiting.filter((text) => text.includes('"n":1')),
      JSON.stringify(waiting),
    ).toEqual([]);
    // Bo's hello joins again, and the server refuses Bo.
    act(() => {
      mock.$session({ userId: "bo" });
    });
    await waitFor(() => {
      expect(calls).toHaveLength(2);
    });
    act(() => {
      calls[1]?.reject(new QuickdrawError("FORBIDDEN", "Bo may not enter"));
    });
    await last("bo error ");
    const toBo = renders.slice(switched).filter((text) => text.startsWith("bo "));
    expect(
      toBo.filter((text) => text.includes('"n":1')),
      JSON.stringify(toBo),
    ).toEqual([]);
    expect(toBo.at(-1)).toBe("bo error - FORBIDDEN");
  });

  it("shows the same user's answer again once their new credentials' hello names them", async () => {
    const { mock, calls, renders, shown, last } = heldJoins();
    await waitFor(() => {
      expect(calls).toHaveLength(1);
    });
    act(() => {
      calls[0]?.resolve({ room: "r1", n: 1 });
    });
    await shown.findByText('ada joined {"room":"r1","n":1} ok');
    // A refreshed token: nobody is known until the hello, which names Ada again.
    const refreshed = renders.length;
    act(() => {
      mock.$session({ userId: "ada", isKnown: false, isConnected: false });
    });
    await last("- idle ");
    const waiting = renders.slice(refreshed);
    expect(
      waiting.filter((text) => text.includes('"n":1')),
      JSON.stringify(waiting),
    ).toEqual([]);
    act(() => {
      mock.$session({ userId: "ada" });
    });
    await shown.findByText('ada joining {"room":"r1","n":1} ok');
    act(() => {
      calls[1]?.resolve({ room: "r1", n: 2 });
    });
    await shown.findByText('ada joined {"room":"r1","n":2} ok');
  });

  it("shows the next user none of the last user's answer, even while it joins nothing", async () => {
    const mock = createMockClient({ lobby }, { session: { userId: "ada" } });
    mock.lobby.enter.mockResolvedValue({ room: "r1", n: 1 });
    const renders: string[] = [];
    function Gated({ enabled }: { readonly enabled: boolean }) {
      const { userId } = useQuickdraw();
      const join = useJoin(mock.lobby.enter, { room: "r1" }, { enabled });
      const data = join.data === undefined ? "-" : JSON.stringify(join.data);
      const shown = `${userId ?? "-"} ${join.status} ${data}`;
      renders.push(shown);
      return <p>{shown}</p>;
    }
    const view = render(<Gated enabled />, { wrapper: mock.$Provider });
    const shown = within(view.container);
    await shown.findByText('ada joined {"room":"r1","n":1}');
    // Disabled, it joins no more, and keeps the answer for the user it ran as.
    view.rerender(<Gated enabled={false} />);
    await shown.findByText('ada idle {"room":"r1","n":1}');
    const switched = renders.length;
    act(() => {
      mock.$session({ userId: "bo", isKnown: false, isConnected: false });
    });
    act(() => {
      mock.$session({ userId: "bo" });
    });
    await shown.findByText(/^bo idle /);
    const toBo = renders.slice(switched).filter((text) => text.startsWith("bo "));
    expect(
      toBo.filter((text) => text.includes('"n":1')),
      JSON.stringify(toBo),
    ).toEqual([]);
    expect(mock.lobby.enter.calls).toHaveLength(1);
  });

  it("runs a mock client's member under its provider, once per known session", async () => {
    const mock = createMockClient({ lobby });
    mock.lobby.enter.mockResolvedValue({ room: "r1", n: 7 });
    const view = render(<Lobby member={mock.lobby.enter} room="r1" />, {
      wrapper: mock.$Provider,
    });
    await within(view.container).findByText('joined {"room":"r1","n":7} ok');
    expect(mock.lobby.enter.calls).toEqual([{ room: "r1" }]);
    act(() => {
      mock.$session({ userId: "bo" });
    });
    await waitFor(() => {
      expect(mock.lobby.enter.calls).toHaveLength(2);
    });
  });

  it("shows a mock member's new input joining with nothing of the last input's, then its answer or refusal", async () => {
    const mock = createMockClient({ lobby });
    const r2 = deferred<{ room: string; n: number }>();
    mock.lobby.enter.mockImplementation(async ({ room }) => {
      if (room === "r1") {
        return { room: "r1", n: 1 };
      }
      if (room === "r2") {
        return await r2.promise;
      }
      throw new QuickdrawError("FORBIDDEN", "Not yours to enter");
    });
    const seen: string[] = [];
    const view = render(<RoomLobby member={mock.lobby.enter} room="r1" seen={seen} />, {
      wrapper: mock.$Provider,
    });
    const shown = within(view.container);
    await shown.findByText('r1 joined {"room":"r1","n":1} ok');
    view.rerender(<RoomLobby member={mock.lobby.enter} room="r2" seen={seen} />);
    // r2's call is held: r2 joins, with nothing of r1's, for as long as it runs.
    await shown.findByText("r2 joining - ok");
    expect(rendersOf(seen, "r2").filter((line) => !line.startsWith("r2 joining - "))).toEqual([]);
    act(() => {
      r2.resolve({ room: "r2", n: 2 });
    });
    await shown.findByText('r2 joined {"room":"r2","n":2} ok');
    view.rerender(<RoomLobby member={mock.lobby.enter} room="r3" seen={seen} />);
    await shown.findByText("r3 error - FORBIDDEN");
    expect(rendersOf(seen, "r3").filter((line) => line.includes('"room":"r2"'))).toEqual([]);
  });
});

const guestList = z.array(z.string());

const chat = defineContract("chatService", {
  methods: {
    enter: mutation({ input: roomInput, output: guestList }),
    guests: query({ input: roomInput, output: guestList }),
  },
  events: { changed: { payload: guestList } },
});
const chatClient = createQuickdrawClient({ chat });

describe.each(["websocket", "polling"] as const)(
  "an answer and the event behind it, in one read over %s",
  (transport) => {
    /**
     * Renders `ui` against a server that answers either method with Ada and
     * Bo, and sends the room a list with Cy right behind the answer.
     */
    async function open(ui: React.ReactElement) {
      const held: ReturnType<typeof holdOutput>[] = [];
      const answer = (socketId: string | undefined): string[] => {
        held.push(holdOutput(app as unknown as TestApp, socketId ?? ""));
        return ["ada", "bo"];
      };
      const service = server.defineService(chat, {
        methods: {
          enter: {
            access: "authenticated",
            handler: ({ input, ctx }) => {
              ctx.rooms.join(input.room);
              return answer(ctx.socketId);
            },
          },
          guests: {
            access: "authenticated",
            handler: ({ input, ctx }) => {
              ctx.rooms.join(input.room);
              return answer(ctx.socketId);
            },
          },
        },
      });
      const app = await createTestApp({ services: [service] });
      apps.push(app as unknown as TestApp);
      const view = render(
        <QuickdrawProvider
          client={chatClient}
          url={app.url}
          auth={{ principal: ada }}
          transports={[transport]}
        >
          {ui}
        </QuickdrawProvider>,
      );
      await waitFor(() => {
        expect(held).toHaveLength(1);
      });
      await held[0]?.queued(1);
      app.server.rooms.emit("r1", chat, "changed", ["ada", "bo", "cy"]);
      await held[0]?.queued(2);
      held[0]?.release();
      return within(view.container);
    }

    it("runs onJoined before the event's handler, so the newer list stays", async () => {
      const heard: string[] = [];
      function Guests() {
        const [names, setNames] = useState<readonly string[]>([]);
        const hear = (source: string, list: readonly string[]): void => {
          heard.push(`${source} ${list.join(",")}`);
          setNames(list);
        };
        useJoin(
          chatClient.chat.enter,
          { room: "r1" },
          { onJoined: (list) => hear("joined", list) },
        );
        chatClient.chat.changed.useEvent((list) => hear("event", list));
        return <p>{`guests ${names.join(",")}`}</p>;
      }
      const shown = await open(<Guests />);
      await waitFor(() => {
        expect(heard).toHaveLength(2);
      });
      expect(heard).toEqual(["joined ada,bo", "event ada,bo,cy"]);
      await shown.findByText("guests ada,bo,cy");
    });

    it("keeps what the event writes into a query's cache over the query's own answer", async () => {
      const heard: string[] = [];
      function Guests() {
        const { data } = chatClient.chat.guests.useQuery({ room: "r1" });
        const { queryClient } = useQuickdrawContext("Guests");
        chatClient.chat.changed.useEvent((list) => {
          const key = chatClient.chat.guests.key({ room: "r1" });
          heard.push(`cached ${JSON.stringify(queryClient.getQueryData(key))}`);
          chatClient.chat.guests.setData({ room: "r1" }, list);
        });
        return <p>{`guests ${(data ?? []).join(",")}`}</p>;
      }
      const shown = await open(<Guests />);
      await shown.findByText("guests ada,bo,cy");
      // The answer was in the cache by the time the event was heard.
      expect(heard).toEqual(['cached ["ada","bo"]']);
      await act(async () => {
        await new Promise((resolve) => {
          setTimeout(resolve, 50);
        });
      });
      expect(shown.getByText("guests ada,bo,cy")).toBeTruthy();
    });
  },
);
