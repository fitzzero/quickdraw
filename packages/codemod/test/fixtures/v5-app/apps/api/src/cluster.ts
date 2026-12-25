import { setupRedisAdapter } from "@fitzzero/quickdraw-core/server";
import type { Server } from "socket.io";

export async function joinCluster(io: Server): Promise<void> {
  await setupRedisAdapter(io, { host: "valkey" });
}
