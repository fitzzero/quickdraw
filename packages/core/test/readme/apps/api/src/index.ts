import { app } from "./app";

// says all that is wrong with the settings, or opens its port once every service has started
await app.start();
