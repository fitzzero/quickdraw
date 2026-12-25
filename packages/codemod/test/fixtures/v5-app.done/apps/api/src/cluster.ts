import { setupRedisAdapter } from "@fitzzero/quickdraw-core/server";
import type { Server } from "socket.io";

export async function joinCluster(io: Server): Promise<void> {
  // the name that the nodes of the last version use, for this one deploy
  await setupRedisAdapter(io, { host: "valkey", keyPrefix: "socket.io" });
}
