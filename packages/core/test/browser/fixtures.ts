import { browserTest } from "../../src/testing/browser/index";
import type { app } from "./app";
import type { seedDemo } from "./testing";

export { expect } from "../../src/testing/browser/index";
export const test = browserTest<typeof app, typeof seedDemo>();
