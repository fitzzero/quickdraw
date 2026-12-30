// The README example app's global test setup, as the template's own would be:
// it migrates the test database once for each run. packages/core's `readme`
// vitest project runs the app's component tests with it.

// #region setup
export { setup } from "@project/db/testing"; // vitest's `globalSetup` names this file
// #endregion
