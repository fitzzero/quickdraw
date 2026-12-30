// Host mode's test game (`../hosts.test.ts`, the client's host tests and
// the cluster's): worlds whose rooms a method joins, a method that makes the
// caller its world's host, and a host-served channel and stream: `move`
// goes to the world's host over the sender's link, and the host pushes
// `world` to its peers. The server handles neither.

import {
  gameContract,
  moveSchema,
  snapshotSchema,
  worldRoom,
} from "../../../../test/fixtures/contracts";
import type { AppPrincipal } from "../../__tests__/fixtures";
import { initQuickdraw, type HostLeaveHandler } from "../../index";

export { gameContract, moveSchema, snapshotSchema, worldRoom };

/** The world the tests play in, and its room. */
export const WORLD_ID = "1";
export const WORLD = worldRoom(WORLD_ID);

/** The instance the game's service is defined with: `qd.stream` reaches the test app created last. */
export const qd = initQuickdraw<{ principal: AppPrincipal }>();

/** The game's service; `onHostLeave` hears its worlds' hosts leave. */
export function defineGameService(onHostLeave?: HostLeaveHandler) {
  return qd.defineService(gameContract, {
    methods: {
      enter: {
        access: "public",
        handler: ({ input, ctx }) => ctx.rooms.join(worldRoom(input.worldId)),
      },
      exit: {
        access: "public",
        handler: ({ input, ctx }) => ctx.rooms.leave(worldRoom(input.worldId)),
      },
      host: {
        access: "public",
        handler: ({ input, ctx }) => ctx.rooms.setHost(worldRoom(input.worldId)),
      },
      unhost: {
        access: "authenticated",
        handler: ({ input, ctx }) => {
          ctx.rooms.clearHost(worldRoom(input.worldId));
          return null;
        },
      },
      kick: {
        access: "authenticated",
        handler: async ({ input, ctx }) => {
          await ctx.rooms.leave(worldRoom(input.worldId), { userId: input.userId });
          return null;
        },
      },
      hostOf: {
        access: "public",
        handler: ({ input, ctx }) => ctx.rooms.hostOf(worldRoom(input.worldId)),
      },
    },
    ...(onHostLeave === undefined ? {} : { onHostLeave }),
  });
}
