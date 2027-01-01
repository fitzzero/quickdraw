// What an app's build needs (@fitzzero/quickdraw-core/bundler): plugins, so that each page only downloads what it uses, and
// the service worker's text, for an app that writes it into a file of its own. Only a build imports it, in Node.

import { clientParts } from "./clientParts";
import { esbuildContracts, viteContracts, type PageContracts } from "./contracts";
import type { EsbuildPlugin } from "./esbuild";
import type { VitePlugin } from "./vite";

export type { PageContracts } from "./contracts";
export type { EsbuildPlugin } from "./esbuild";
export type { VitePlugin } from "./vite";
export { pushWorkerScript, type PushWorkerOptions } from "../server/kits/push/worker";

/** One line in the build of an app's pages. */
export interface ForPages {
  /**
   * For esbuild, and for tsup. With `splitting`, a page gets the functions of `@fitzzero/quickdraw-core/client` and
   * `./client/core` that it uses, and none that only another page uses. With `contracts`, it gets from a contract only
   * what the client reads: no schema, and no description.
   *
   * @example
   * await build({ entryPoints, splitting: true, plugins: [forPages.esbuild({ contracts: "src/contracts" })] });
   */
  esbuild(options?: Partial<PageContracts>): EsbuildPlugin;
  /**
   * For Vite, which finds out by itself what a page uses of the client: a page gets from a contract only what the client
   * reads. What Vite builds for a server keeps the whole contract, and so does a test in Vitest.
   *
   * @example
   * export default defineConfig({ plugins: [forPages.vite({ contracts: "src/contracts" })] });
   */
  vite(options: PageContracts): VitePlugin;
}

export const forPages: ForPages = Object.freeze({
  esbuild({ contracts }: Partial<PageContracts> = {}): EsbuildPlugin {
    const { name, setup } = clientParts();
    return {
      name,
      setup(build): void {
        setup(build);
        if (contracts !== undefined) {
          esbuildContracts({ contracts })(build);
        }
      },
    };
  },
  vite: viteContracts,
});
