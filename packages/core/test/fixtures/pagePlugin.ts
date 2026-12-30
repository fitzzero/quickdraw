// Lets Vitest load a module of contracts as a page gets it: `contracts.ts?page` goes through the real `cut`, and so does each
// module of its folder that it imports.

import { fileURLToPath } from "node:url";
import type { Plugin } from "vitest/config";
import { CORE, cut, PAGE } from "../../src/bundler/cut";

const SUFFIX = "?page";
const local = (path: string): string => fileURLToPath(new URL(`../../${path}`, import.meta.url));
/** The fixtures import our sources, and an app the package: the cut only knows the package. */
const OUR_INDEX = /(["'])(?:\.\.\/)+src\/index\1/gu;

/** With `always`, what `test/fixtures/forPages.ts` gives is cut. */
export function contractsOfPages({ always }: { readonly always: boolean }): Plugin {
  return {
    name: "contracts of pages",
    // Before Vite finds the files itself, but after it took the types away
    resolveId: {
      order: "pre",
      async handler(source, importer = "") {
        const ofPage = importer.endsWith(SUFFIX);
        if (source === CORE) {
          return local(ofPage ? "src/index.browser.ts" : "src/index.ts");
        }
        if (source === PAGE) {
          return local("src/page.ts");
        }
        if (source.startsWith(".") && (ofPage || (always && importer.endsWith("/forPages.ts")))) {
          const file = importer.replace(SUFFIX, "");
          const found = await this.resolve(source, file, { skipSelf: true });
          return found === null ? null : `${found.id}${SUFFIX}`;
        }
        return null;
      },
    },
    transform(code, id) {
      const text = code.replaceAll(OUR_INDEX, JSON.stringify(CORE));
      return id.endsWith(SUFFIX) ? { code: cut(text) ?? code, map: null } : undefined;
    },
  };
}
