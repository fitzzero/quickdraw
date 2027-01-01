import { browserTests } from "@fitzzero/quickdraw-core/testing/browser";
import type { app } from "../api/src/app";
import { seed } from "./seed";

export default browserTests({
  app: "../api/src/app.ts",
  // starts the web app that is built already, in apps/web
  web: "quickdraw-ui start",
  // the rows that every test starts with
  seed,
});

// what the tests are typed by
declare module "@fitzzero/quickdraw-core/testing/browser" {
  interface BrowserTestRegister {
    app: typeof app;
    seed: typeof seed;
  }
}
