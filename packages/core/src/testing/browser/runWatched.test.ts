// What a script gets from `runWatched`, and what is left of its command once
// somebody kills the script. Each script is a process of its own, with its
// output in a pipe. That closes when the last process that holds it is gone, so
// `ended` says that nobody is left: where nobody reaps orphans, a look at their
// pids would still find them.

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PACKAGE = fileURLToPath(new URL("../../../", import.meta.url));
const addressOf = (file: string): string => JSON.stringify(new URL(file, import.meta.url).href);

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "quickdraw-watched-")));
});
afterEach(() => {
  rmSync(root, { recursive: true });
});

/** A script that runs `command`, and says with which code it ended. */
function script(command: string, args: readonly string[] = [], options: object = {}) {
  const given = [command, args, options].map((value) => JSON.stringify(value)).join(", ");
  const code = `import { runKept } from ${addressOf("runWatched.ts")};
    const code = await runKept(new URL(${addressOf("keeper.ts")}), ${given});
    console.log("gave " + code);`;
  const flags = ["--import", "tsx", "--input-type=module", "-e", code];
  const child = spawn(process.execPath, flags, {
    cwd: PACKAGE,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  const read = (text: string): void => {
    output += text;
  };
  child.stdout.setEncoding("utf8").on("data", read);
  child.stderr.setEncoding("utf8").on("data", read);
  return {
    output: () => output,
    /** Resolves once the script, its command and all that this started are gone. */
    ended: new Promise<void>((done) => {
      child.once("close", () => {
        done();
      });
    }),
    says: (text: string) =>
      vi.waitFor(
        () => {
          expect(output).toContain(text);
        },
        { timeout: 20_000, interval: 10 },
      ),
    tell: (signal: NodeJS.Signals) => child.kill(signal),
  };
}

/** A program that ends well once it's told to, as `turbo` does. */
const endsWellOn = (signal: NodeJS.Signals): string =>
  `process.on("${signal}", () => process.exit(0)); setInterval(() => {}, 1000); console.log("ready");`;

describe("runWatched", () => {
  it.each([
    ["its exit code", "exit 7", 7],
    ["128 and the signal that it died of", "kill -KILL $$", 137],
  ])("gives %s", async (_what, line, code) => {
    const run = script("sh", ["-c", line]);
    await run.ended;
    expect(run.output()).toBe(`gave ${String(code)}\n`);
  });

  it("gives 127 for a command that isn't there, and says so", async () => {
    const run = script("no-such-command");
    await run.ended;
    expect(run.output()).toContain("runWatched: no-such-command doesn't start");
    expect(run.output()).toContain("gave 127");
  });

  it("finds what the packages of its folder brought, and has its settings", async () => {
    mkdirSync(join(root, "node_modules/.bin"), { recursive: true });
    mkdirSync(join(root, "apps/web"), { recursive: true });
    const text = '#!/bin/sh\necho "$OWN in $(pwd) with $1"\n';
    writeFileSync(join(root, "node_modules/.bin/own-build"), text, { mode: 0o755 });
    const cwd = join(root, "apps/web");
    const run = script("own-build", ["a b"], { cwd, env: { OWN: "mine" } });
    await run.ended;
    expect(run.output()).toBe(`mine in ${cwd} with a b\ngave 0\n`);
  });

  it("ends the command and all that it started when the script is killed", async () => {
    const line = "trap 'echo bye; exit' TERM; sleep 60 & echo ready; wait";
    const run = script("sh", ["-c", line]);
    await run.says("ready");
    run.tell("SIGKILL");
    await run.ended;
    expect(run.output()).toBe("ready\nbye\n");
  }, 30_000);

  it("kills what doesn't end by itself", async () => {
    // What a shell ignores, the commands that it starts ignore as well
    const run = script("sh", ["-c", "trap '' TERM; echo ready; sleep 60; echo late"]);
    await run.says("ready");
    run.tell("SIGKILL");
    await run.ended;
    expect(run.output()).toBe("ready\n");
  }, 30_000);

  it("hands a signal on once, and gives the command's own code", async () => {
    const line = "trap 'echo heard' INT; echo ready; while ! [ -e go ]; do sleep 0.1; done; exit 5";
    const run = script("sh", ["-c", line], { cwd: root });
    await run.says("ready");
    run.tell("SIGINT");
    await run.says("heard");
    writeFileSync(join(root, "go"), "");
    await run.ended;
    expect(run.output()).toBe("ready\nheard\ngave 5\n");
  }, 30_000);

  it.each([
    ["SIGINT", 130],
    ["SIGTERM", 143],
    ["SIGHUP", 129],
  ] as const)(
    "gives 128 and the %s that the script got when the command ends with 0",
    async (signal, code) => {
      const run = script(process.execPath, ["-e", endsWellOn(signal)]);
      await run.says("ready");
      run.tell(signal);
      await run.ended;
      expect(run.output()).toBe(`ready\ngave ${String(code)}\n`);
    },
    30_000,
  );

  it("gives the first of two signals", async () => {
    const program = `process.on("SIGINT", () => console.log("heard")); ${endsWellOn("SIGTERM")}`;
    const run = script(process.execPath, ["-e", program]);
    await run.says("ready");
    run.tell("SIGINT");
    await run.says("heard");
    run.tell("SIGTERM");
    await run.ended;
    expect(run.output()).toBe("ready\nheard\ngave 130\n");
  }, 30_000);

  describe("when the command ends before what it started", () => {
    // Nobody waits for it, and it hears no signal but a SIGKILL
    const worker = "(trap '' TERM INT; echo ready; sleep 60; echo late) &";

    it.each(["SIGTERM", "SIGINT"] as const)(
      "kills the rest after a %s",
      async (signal) => {
        const run = script("sh", ["-c", `trap 'exit 4' TERM INT; ${worker} wait`]);
        await run.says("ready");
        run.tell(signal);
        await run.ended;
        expect(run.output()).toBe("ready\ngave 4\n");
      },
      30_000,
    );

    it("kills the rest when it ended by itself", async () => {
      const run = script("sh", ["-c", `${worker} while ! [ -e go ]; do sleep 0.1; done; exit 6`], {
        cwd: root,
      });
      await run.says("ready");
      writeFileSync(join(root, "go"), "");
      await run.ended;
      expect(run.output()).toBe("ready\ngave 6\n");
    }, 30_000);

    it("kills the rest when the script is killed meanwhile", async () => {
      const run = script("sh", ["-c", `trap 'echo bye; exit 4' TERM; ${worker} wait`]);
      await run.says("ready");
      run.tell("SIGTERM");
      await run.says("bye");
      run.tell("SIGKILL");
      await run.ended;
      expect(run.output()).toBe("ready\nbye\n");
    }, 30_000);

    it("gives a signal that comes only once the command has ended with 0", async () => {
      // What it started says so once the command is gone, and hears no signal but a SIGKILL
      const waits = "while kill -0 $$; do sleep 0.1; done 2>/dev/null; echo alone";
      const run = script("sh", ["-c", `(trap '' TERM INT; ${waits}; sleep 60; echo late) &`]);
      await run.says("alone");
      run.tell("SIGINT");
      await run.ended;
      expect(run.output()).toBe("alone\ngave 130\n");
    }, 30_000);
  });
});
