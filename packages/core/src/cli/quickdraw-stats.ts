#!/usr/bin/env node
// The `quickdraw-stats` command (bin in package.json): the percentiles of
// each method over a whole log. The work is in `stats.ts`;
// `quickdraw-stats --help` prints the usage.

import process from "node:process";
import { createInterface } from "node:readline";
import { main } from "./stats";

const args = process.argv.slice(2);
// Run at a terminal with nothing piped in, it says how it is used instead of waiting.
const asksForHelp = args.length === 0 && process.stdin.isTTY;

process.exitCode = await main(asksForHelp ? ["--help"] : args, {
  lines: () => createInterface({ input: process.stdin, crlfDelay: Infinity }),
  out: (text) => {
    process.stdout.write(text);
  },
  err: (text) => {
    process.stderr.write(text);
  },
});
