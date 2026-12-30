import { startMcp } from "@fitzzero/quickdraw-core/server/app";

// a function: stdout belongs to the protocol before anything of the app is loaded
await startMcp(() => import("./app"));
