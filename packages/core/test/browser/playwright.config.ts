// Runs by `src/testing/browser/index.test.ts`, as an app's own would by
// `playwright test`.

import { browserTests } from "../../src/testing/browser/index";

export default browserTests({
  app: "./app.ts",
  web: "node web/server.ts",
  seed: "seedDemo",
  env: { QD_TEST_SETTING: "from the config" },
  outputDir: "../../node_modules/.cache/browser-results",
  workers: 2,
  timeout: 30_000,
  expect: { timeout: 10_000 },
});
