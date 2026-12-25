import { createServer } from "./quickdraw.js";
import { taskService } from "./services/task.js";

await createServer({
  services: { taskService },
  socket: {
    pingInterval: 25_000,
  },
});
