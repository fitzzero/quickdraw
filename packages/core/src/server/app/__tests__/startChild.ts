// The entry that the tests of `start` run (`node --import tsx startChild.ts`),
// as an app's own `index.ts` is.

import { app } from "./shelfApp";

await app.start();
