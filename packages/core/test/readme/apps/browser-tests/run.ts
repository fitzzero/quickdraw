import { runWatched } from "@fitzzero/quickdraw-core/testing/browser";

const built = await runWatched("turbo", ["run", "build"]);
// 0 says that it went well, and only then do the tests run
process.exitCode =
  built === 0 ? await runWatched("playwright", ["test", ...process.argv.slice(2)]) : built;
