// The contracts as a page has them. In the projects `client-core-page` and `dom-page`, `./contracts` is here what
// `forPages` makes of that file (`contractsOfPages` in `pagePlugin.ts`), and in all others it's the file itself.

import { taskContract } from "./contracts";

export * from "./contracts";

// A second run with whole contracts would pass too, and say nothing
const isCut = taskContract.methods.get.input["~standard"].vendor === "quickdraw-browser";
if (isCut !== (process.env.QD_PAGE === "1")) {
  throw new Error(`forPages.ts: the contracts are ${isCut ? "cut" : "whole"} in this project`);
}
