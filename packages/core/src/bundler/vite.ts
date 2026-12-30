// What our plugin uses of Vite's plugin interface, written out here, so an app that builds with something else needs neither
// Vite nor its types. `bundlers.test.ts` hands a plugin to Vite itself, so the compiler compares the two.

/** A plugin for Vite. */
export interface VitePlugin {
  readonly name: string;
  config(): { optimizeDeps: { include: string[] } };
  configResolved(config: {
    readonly root: string;
    readonly plugins: readonly { readonly name: string }[];
  }): void;
  buildStart(this: { error(message: string): never }): void;
  transform(
    this: { warn(message: string): void },
    code: string,
    id: string,
    options?: { readonly ssr?: boolean },
  ): { code: string; map: null } | undefined;
}
