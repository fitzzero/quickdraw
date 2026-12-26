// What waits its turn (`received.ts`) when the provider is given new
// credentials: nothing of it is heard by the page they bring.

import { render, waitFor } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { defineContract, mutation } from "../index";
import { initQuickdraw, type Principal } from "../server/index";
import { createTestApp, type TestApp } from "../testing/index";
import { feed } from "./__tests__/fixtures";
import type { QuickdrawConnection } from "./connection";
import { createQuickdrawClient } from "./createClient";
import { QuickdrawProvider, useQuickdraw } from "./provider";

const server = initQuickdraw<{ principal: Principal }>();
const inbox = defineContract("inboxService", {
  methods: { become: mutation({ input: z.undefined(), output: z.string() }) },
  events: { arrived: { payload: z.string() } },
});
const never = new Promise<string>(() => {
  // Never settled: the test feeds the answer.
});
const inboxService = server.defineService(inbox, {
  methods: { become: { access: "authenticated", handler: async () => await never } },
});
const qd = createQuickdrawClient({ inbox });
const apps: TestApp[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map(async (app) => await app.close()));
});

/** Who is signed in, in a store of the app's own. */
function createSignedIn(first: string) {
  const listeners = new Set<() => void>();
  let user = first;
  return {
    get: () => user,
    set(next: string): void {
      user = next;
      for (const listener of listeners) {
        listener();
      }
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

describe("what waits at a switch of users", () => {
  it("is heard by no page, the next user's included, which listens to the same event", async () => {
    const app = await createTestApp({ services: [inboxService] });
    apps.push(app as unknown as TestApp);
    const signedIn = createSignedIn("ada");
    const heard: string[] = [];
    const grabbed: { connection?: QuickdrawConnection } = {};
    function Page({ user }: { readonly user: string }) {
      grabbed.connection = useQuickdraw().connection;
      qd.inbox.arrived.useEvent((text) => heard.push(`${user}'s page: ${text}`));
      return <p>{user}</p>;
    }
    function App() {
      const user = useSyncExternalStore(signedIn.subscribe, signedIn.get);
      return (
        <QuickdrawProvider
          client={qd}
          url={app.url}
          auth={{ principal: { userId: user } }}
          transports={["websocket"]}
        >
          <Page key={user} user={user} />
        </QuickdrawProvider>
      );
    }
    const view = render(<App />);
    const actsFor = async (user: string): Promise<void> => {
      await waitFor(() => {
        expect(grabbed.connection?.getState().hello?.userId).toBe(user);
      });
    };
    await actsFor("ada");
    const connection = grabbed.connection as QuickdrawConnection;
    const arrived = (text: string): string =>
      `2${JSON.stringify(["qd:event", ["inboxService", "arrived", text]])}`;
    feed(connection, arrived("before"));
    const { acks } = connection.socket as unknown as { readonly acks: object };
    const open = new Set(Object.keys(acks));
    void qd.inbox.become.call().then((next) => {
      signedIn.set(next);
    });
    const id = Object.keys(acks).find((ack) => !open.has(ack)) ?? "";
    // One read: the answer that signs Bob in, and two events for Ada behind it.
    feed(connection, `3${id}[{"ok":true,"d":"bob"}]`, arrived("one"), arrived("two"));
    await actsFor("bob");
    expect(view.container.textContent).toBe("bob");
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    expect(heard).toEqual(["ada's page: before"]);
  });
});
