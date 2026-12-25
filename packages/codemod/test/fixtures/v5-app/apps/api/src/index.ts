import { createServer } from "./quickdraw.js";
import { taskService } from "./services/task.js";

await createServer({
  services: { taskService },
  socket: {
    connectionStateRecovery: { maxDisconnectionDuration: 120_000 },
    pingInterval: 25_000,
  },
});
