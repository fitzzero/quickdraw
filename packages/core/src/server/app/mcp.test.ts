// `startMcp` as an MCP client runs it: a process of its own with stdin and
// stdout, whose app writes to stdout while it is loaded
// (`__tests__/shelfApp.ts`, and `peopleApp.ts` with `APP=people`).

import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { MCP_PROTOCOL_VERSION } from "../mcp";

const PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const CHILD = resolve(PACKAGE, "src/server/app/__tests__/mcpChild.ts");

/** `node --import tsx` compiles the server's sources: seconds, on a busy machine more. */
const TIMEOUT_MS = 45_000;

interface Reply {
  readonly id: number;
  readonly result: Readonly<Record<string, unknown>>;
}

/** An agent's client: the app's process, with `env` for all its settings. */
function client(env: Record<string, string>) {
  const child = spawn(process.execPath, ["--import", "tsx", CHILD], {
    cwd: PACKAGE,
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", NODE_ENV: "test", ...env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (text: string) => {
    stdout += text;
  });
  child.stderr.setEncoding("utf8").on("data", (text: string) => {
    stderr += text;
  });
  const ended = new Promise<number | null>((done) => {
    child.on("close", done);
  });
  let id = 0;
  const lines = (): string[] => stdout.split("\n").filter((line) => line !== "");
  const wait = <T>(check: () => T): Promise<T> =>
    vi.waitFor(check, { timeout: TIMEOUT_MS, interval: 10 });
  /** Asks, and gives the answer's place, for whoever closes stdin before it comes. */
  const send = (method: string, params?: unknown): number => {
    id += 1;
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    return id;
  };
  const answer = (to: number): Promise<Reply["result"]> =>
    wait(() => {
      const replies = lines().map((line) => JSON.parse(line) as Reply);
      const found = replies.find((reply) => reply.id === to);
      expect(found).toBeDefined();
      return found?.result ?? {};
    });
  return {
    send,
    answer,
    ask: (method: string, params?: unknown) => answer(send(method, params)),
    /** Calls a tool: its text, or its error's. */
    async call(name: string, args: unknown = {}): Promise<unknown> {
      const { content } = await answer(send("tools/call", { name, arguments: args }));
      return JSON.parse((content as { text: string }[])[0]?.text ?? "") as unknown;
    },
    says: (text: string) => wait(() => expect(stderr).toContain(text)),
    lines,
    stderr: () => stderr,
    end: () => child.stdin.end(),
    ended,
  };
}

describe.concurrent("startMcp", { timeout: TIMEOUT_MS }, () => {
  it("serves an agent of the person it acts for, and writes nothing but the protocol", async () => {
    const agent = client({ MCP_USER_ID: "ada", BUILD_VERSION: "f00ba4" });
    const { serverInfo, protocolVersion } = await agent.ask("initialize", {});
    expect(serverInfo).toEqual({ name: "acme-shelf", version: "f00ba4" });
    expect(protocolVersion).toBe(MCP_PROTOCOL_VERSION);

    // Neither what the app leaves out, nor what isn't there
    const { tools } = await agent.ask("tools/list");
    expect((tools as { name: string }[]).map(({ name }) => name)).toEqual([
      "shelfService_count",
      "shelfService_reader",
      "shelfService_lend",
      "wait_for_book",
      "sign_out",
    ]);
    expect(await agent.call("shelfService_reader")).toEqual({
      userId: "ada",
      kind: "agent",
      serviceAccess: { shelfService: "Read" },
    });
    expect(await agent.call("shelfService_lend")).toMatchObject({ code: "FORBIDDEN" });
    expect(await agent.call("sign_out")).toBe("development-secret-DO-NOT-USE-IN-PRODUCTION".length);

    // A tool that waits hears of the end, and still answers
    const waiting = agent.send("tools/call", {
      name: "wait_for_book",
      arguments: { title: "Emma" },
    });
    await agent.says("waiting for Emma");
    agent.end();
    expect(await agent.answer(waiting)).toEqual({
      content: [{ type: "text", text: "nobody waits for Emma any more, on 3 of shelf" }],
    });
    expect(await agent.ended).toBe(0);
    // Each line is an answer, or this would have thrown on the way
    expect(agent.lines()).toHaveLength(6);
    expect(agent.stderr()).toContain("the shelf's module loads\nand writes by hand\n");
    // Services don't start here
    expect(agent.stderr()).not.toContain("the shelf is up");
  });

  it("acts for nobody without MCP_USER_ID", async () => {
    const agent = client({ LOG_LEVEL: "info" });
    expect(await agent.call("shelfService_count")).toBe(3);
    expect(await agent.call("shelfService_reader")).toMatchObject({ code: "UNAUTHENTICATED" });
    agent.end();
    expect(await agent.ended).toBe(0);
    expect(agent.stderr()).toContain("the database is closed");
  });

  it("acts as whoever the app says it is, and refuses whom the app refuses", async () => {
    const settings = { AGENTS: "robots", LOG_LEVEL: "debug" };
    const robot = client({ ...settings, MCP_USER_ID: "ada" });
    const nobody = client({ ...settings, MCP_USER_ID: "eve" });
    expect(await robot.call("shelfService_reader")).toEqual({
      userId: "ada",
      kind: "robot",
      serviceAccess: { shelfService: "Read" },
    });
    expect(await nobody.call("shelfService_count")).toMatchObject({ code: "UNAUTHENTICATED" });
    // The agent isn't told why. Whoever reads the log is
    await nobody.says("MCP_USER_ID names nobody who may sign in");
    for (const agent of [robot, nobody]) {
      agent.end();
      expect(await agent.ended).toBe(0);
    }
  });

  it("answers whoever has asked all and closed stdin before it was up", async () => {
    const agent = client({ MCP_USER_ID: "bo" });
    const asked = [
      agent.send("tools/call", { name: "shelfService_count" }),
      agent.send("tools/call", { name: "shelfService_reader" }),
    ];
    agent.end();
    expect(await agent.ended).toBe(0);
    const [count, reader] = await Promise.all(asked.map((id) => agent.answer(id)));
    expect(count).toEqual({ content: [{ type: "text", text: "3" }] });
    expect(JSON.stringify(reader)).toContain("tillService");
  });

  it("finds a person's grants in the tables that quickdraw's own sign-in has", async () => {
    const agent = client({ APP: "people", DATABASE: "here", MCP_USER_ID: "ada" });
    expect(await agent.call("aboutService_me")).toEqual({
      userId: "ada",
      kind: "agent",
      serviceAccess: { aboutService: "Moderate" },
    });
    agent.end();
    expect(await agent.ended).toBe(0);
  });

  it("gives no agent the app's notifications, also when the app says so itself", async () => {
    const settings = { APP: "people", DATABASE: "here", PUSH: "yes", MCP_USER_ID: "ada" };
    const agents = [client(settings), client({ ...settings, WITHOUT: "pushService" })];
    for (const agent of agents) {
      const { tools } = await agent.ask("tools/list");
      expect((tools as { name: string }[]).map(({ name }) => name)).toEqual(["aboutService_me"]);
      agent.end();
      expect(await agent.ended).toBe(0);
    }
  });

  /** A database that nobody answers at, and an app that opens it only to look at its schema. */
  const UNANSWERED = {
    APP: "people",
    DATABASE_URL: "postgresql://boot:boot@127.0.0.1:1/boot",
    LOG_LEVEL: "info",
  };
  it("doesn't start without those tables, and closes the database that it opened to look", async () => {
    const agent = client({ ...UNANSWERED, LACKS: "User" });
    expect(await agent.ended).toBe(1);
    expect(agent.lines()).toEqual([]);
    const steps = [
      "a client opens",
      "The Prisma schema has no model User. Add it, or give signIn onLogin, grants and demoUsers of the app's own — refusing to start",
      "the database closes",
      "the database is closed",
    ];
    const places = steps.map((step) => agent.stderr().indexOf(step));
    expect(places).not.toContain(-1);
    expect([...places].sort((one, other) => one - other)).toEqual(places);
  });

  it("closes it as well when something else is wrong by then, such as a tool's name", async () => {
    const agent = client({ ...UNANSWERED, WITHOUT: "abuotService" });
    expect(await agent.ended).toBe(1);
    expect(agent.lines()).toEqual([]);
    expect(agent.stderr()).toMatch(/abuotService.* — refusing to start/);
    expect(agent.stderr()).toContain("the database is closed");
  });

  it("waits only a moment for a database that doesn't close", async () => {
    const agent = client({ ...UNANSWERED, LACKS: "User", DATABASE_END: "60000" });
    expect(await agent.ended).toBe(1);
    expect(agent.stderr()).toContain("the database closes");
    expect(agent.stderr()).not.toContain("the database is closed");
  });

  it("refuses by what is wrong, on stderr alone", async () => {
    const agent = client({
      NODE_ENV: "production",
      SERVICE_DEFAULT_ACCESS: "shelfService:Admin",
      DB_QUERY_TIMEOUT_MS: "20s",
      // The server's own concern, and not one of an agent
      SHELVES: "many",
      // It would say that the database is closed, which nobody has opened yet
      LOG_LEVEL: "info",
    });
    expect(await agent.ended).toBe(1);
    expect(agent.lines()).toEqual([]);
    const messages = agent
      .stderr()
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => (JSON.parse(line) as { message: string }).message);
    expect(messages).toEqual([
      "SERVICE_DEFAULT_ACCESS gives every signed-in user shelfService:Admin: outside development and test the highest default is Read — refusing to start",
      'DB_QUERY_TIMEOUT_MS is no number: "20s" — refusing to start',
    ]);
  });
});
