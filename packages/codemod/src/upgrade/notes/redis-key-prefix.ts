// `setupRedisAdapter` without `keyPrefix`: its channels have another name now, so
// for one deploy the old and the new nodes of a cluster don't hear each other.

import { callsOf, withoutOption } from "../code/quickdraw";
import type { UpgradeNote } from "../notes";

export const redisKeyPrefix: UpgradeNote = {
  id: "redis-key-prefix",
  title: "The Redis adapter has another key by default",
  todo: 'If the app runs on several nodes, pass `keyPrefix: "socket.io"` for the deploy that upgrades them, or old and new nodes don\'t hear each other while it runs. Take it out again after that deploy ("Deployments sharing a Valkey" in quickdraw\'s docs/deploying.md). On one node there is nothing to do.',
  detect: (app) =>
    withoutOption(
      app,
      callsOf(app, "setupRedisAdapter"),
      1,
      "keyPrefix",
      () => "`setupRedisAdapter` without `keyPrefix`",
    ),
};
