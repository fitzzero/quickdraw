// The entry that the tests of `start` run (`node --import tsx startChild.ts`),
// as an app's own `index.ts` is.

import type { App } from "../index";

const { app }: { readonly app: Pick<App, "start"> } = await (process.env.APP === "people"
  ? import("./peopleApp")
  : import("./shelfApp"));

await app.start();
