// The README example app's setup file, run in each test worker before its
// tests: what jsdom lacks for components against a real server, and an
// empty database before each test (the worker's own, `@project/db/testing`).

import { installJsdomShims } from "@fitzzero/quickdraw-core/testing/client";
import { eachTest } from "@project/db/testing";
import { afterAll, beforeAll, beforeEach } from "vitest";

installJsdomShims();

// #region hooks
eachTest({ beforeAll, beforeEach, afterAll }); // its own database, empty before each test
// #endregion
