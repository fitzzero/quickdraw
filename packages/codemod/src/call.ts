// Runs another program and waits for it: the app's formatter, npm, bun and git.

import { spawnSync } from "node:child_process";

/** How a program ended, and what it printed. */
export interface Call {
  /** Its exit code; 1 when it could not start or a signal ended it. */
  readonly status: number;
  readonly stdout: string;
  /** Its stdout and stderr, and why it could not start. */
  readonly output: string;
}

/** Runs `command` in `cwd`, without a shell and without input. */
export function call(command: string, args: readonly string[], cwd: string): Call {
  const result = spawnSync(command, [...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 1024 ** 3,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const stdout = typeof result.stdout === "string" ? result.stdout : "";
  return {
    status: result.error === undefined ? (result.status ?? 1) : 1,
    stdout,
    output: [stdout, result.stderr, result.error?.message]
      .filter((text): text is string => typeof text === "string" && text.trim() !== "")
      .join("\n"),
  };
}
