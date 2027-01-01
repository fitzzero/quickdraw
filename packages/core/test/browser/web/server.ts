// The browser tests' web app, built and sent as `quickdraw-ui start` or
// `next start` would: on the port in `PORT`, whose address it prints. With
// `QD_TEST_PIDS`, it writes there which process it is.

import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL("page.ts", import.meta.url))],
  bundle: true,
  write: false,
  format: "esm",
  platform: "browser",
  define: { "process.env.NODE_ENV": '"production"' },
});
const script = outputFiles[0]?.text ?? "";
const page = `<!doctype html><title>Tasks</title><link rel="icon" href="data:,"><body><script type="module" src="/page.js"></script>`;

const server = createServer((request, response) => {
  const isScript = request.url === "/page.js";
  response.writeHead(200, {
    "content-type": isScript ? "text/javascript" : "text/html",
    // Zod tries whether it may make code out of text
    "content-security-policy": "script-src 'self' 'unsafe-eval'",
  });
  response.end(isScript ? script : page);
});
server.listen(Number(process.env.PORT ?? 0), () => {
  const { port } = server.address() as AddressInfo;
  if (process.env.QD_TEST_PIDS !== undefined) {
    writeFileSync(process.env.QD_TEST_PIDS, String(process.pid));
  }
  process.stdout.write(`The app is at http://localhost:${String(port)}\n`);
});
