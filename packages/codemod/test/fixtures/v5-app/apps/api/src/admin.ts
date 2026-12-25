import { createAdapter } from "@socket.io/redis-adapter";
import { authenticate } from "./auth.js";
import { replica } from "./replica.js";
import { createServer } from "./quickdraw.js";
import { taskService } from "./services/task.js";
import { pub, sub } from "./valkey.js";

/** The admins' own server, on several nodes. */
export const admin = createServer({
  services: { taskService },
  auth: {
    authenticate,
    loadServiceAccess: async (userId: string) => {
      const user = await replica.user.findUnique({ where: { id: userId } });
      return user?.serviceAccess;
    },
  },
  socket: { adapter: createAdapter(pub, sub, { key: "tasks" }) },
});
