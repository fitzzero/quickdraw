import { createTestApp } from "@fitzzero/quickdraw-core/testing";
import { taskService } from "../src/services/task.js";

const app = await createTestApp({ services: { taskService }, socket: { connectionStateRecovery: {} } });

await app.close();
