// What an app's server does for the push service among its services, so that
// the app itself does nothing for it: it looks at the keys before anything
// starts, and mounts the two addresses that a service worker asks for. An app
// without a push service may have settings of these names for something else.

import type { Express } from "express";
import { pushRoutes, type PushRoutesOptions } from "../kits/push/routes";
import { pushFactsOf, pushServiceIn } from "../kits/push/served";
import { vapidProblems } from "../kits/push/transport";
import type { AnyService } from "../service";

/**
 * What is wrong with the keys that the push service among `services` sends with.
 * Nothing when there is no such service, or when it sends in a way of its own.
 */
export function pushProblems(
  services: readonly AnyService[],
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const service = pushServiceIn(services);
  return service === undefined || pushFactsOf(service)?.hasTransport === true
    ? []
    : vapidProblems(env);
}

/** Mounts the routes of the push service among `services`, when there is one. */
export function mountPush(
  express: Express,
  services: readonly AnyService[],
  options: PushRoutesOptions,
): void {
  if (pushServiceIn(services) !== undefined) {
    express.use(pushRoutes(options));
  }
}
