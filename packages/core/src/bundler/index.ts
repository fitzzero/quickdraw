// What an app's build needs, so that each page only downloads what it uses (@fitzzero/quickdraw-core/bundler). Only a build
// imports it, in Node.

import { clientParts } from "./clientParts";
import type { EsbuildPlugin } from "./esbuild";

export type { EsbuildPlugin } from "./esbuild";

/** One line in a build, for an app with more than one page. */
export const forPages: { esbuild(): EsbuildPlugin } = Object.freeze({
  /**
   * For esbuild with `splitting`: a page gets the functions of `@fitzzero/quickdraw-core/client` and `./client/core` that
   * it uses, and none that only another page uses. Vite, webpack and Next.js do that by themselves.
   *
   * @example
   * await build({ entryPoints, splitting: true, plugins: [forPages.esbuild()] });
   */
  esbuild: clientParts,
});
