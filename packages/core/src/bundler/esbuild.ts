// What our plugins use of esbuild's plugin interface, written out here, so an app that builds with something else
// needs neither esbuild nor its types. `clientParts.test.ts` and `bundlers.test.ts` hand a plugin to esbuild itself, so
// the compiler compares the two.

export interface EsbuildResolved {
  readonly path: string;
  readonly external?: boolean;
  readonly namespace?: string;
  readonly suffix?: string;
  readonly sideEffects?: boolean;
  readonly pluginData?: unknown;
}

export interface EsbuildImport {
  readonly path: string;
  readonly importer: string;
  readonly namespace: string;
  readonly kind: string;
  readonly resolveDir: string;
  readonly pluginData: unknown;
}

export interface EsbuildLoaded {
  readonly contents?: string;
  readonly loader?: "js";
  readonly resolveDir?: string;
  readonly warnings?: { readonly text: string }[];
}

export interface EsbuildBuild {
  readonly initialOptions: { readonly absWorkingDir?: string };
  readonly esbuild: {
    transform(
      text: string,
      options: {
        readonly loader: "ts" | "tsx" | "jsx";
        readonly jsx?: "preserve";
        readonly target: string;
        readonly sourcemap: "inline";
        readonly sourcefile: string;
      },
    ): Promise<{ readonly code: string }>;
  };
  onStart(callback: () => { readonly errors?: { readonly text: string }[] }): void;
  onResolve(
    options: { filter: RegExp },
    callback: (args: EsbuildImport) => Promise<EsbuildResolved | undefined>,
  ): void;
  onLoad(
    options: { filter: RegExp; namespace?: string },
    callback: (args: {
      readonly path: string;
      readonly pluginData: unknown;
    }) => EsbuildLoaded | Promise<EsbuildLoaded | undefined>,
  ): void;
  resolve(
    path: string,
    options: {
      readonly importer: string;
      readonly kind: "import-statement";
      readonly resolveDir: string;
      readonly pluginData: unknown;
    },
  ): Promise<EsbuildResolved & { readonly errors: readonly unknown[] }>;
}

/** A plugin for esbuild, and for whatever takes esbuild's plugins, such as tsup. */
export interface EsbuildPlugin {
  readonly name: string;
  setup(build: EsbuildBuild): void;
}
