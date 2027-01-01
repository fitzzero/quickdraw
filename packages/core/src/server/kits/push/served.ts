// Which of a server's services is the push service, and what the server has to
// know of it beside its methods. `qd.defineService` makes another object of what
// `push.service` gave it, but the functions in there stay the same ones. So the
// kit remembers those, also for an app that wraps some of them.

import type { AnyService } from "../../service";

/** What a server asks of its push service. */
export interface PushFacts {
  /** Whether the app sends by a transport of its own, and so needs no VAPID keys. */
  readonly hasTransport: boolean;
  /** What a notification shows that says nothing else: the worker has it too. */
  readonly icon: string | null | undefined;
  readonly badge: string | null | undefined;
}

const FACTS = new WeakMap<object, PushFacts>();

/** Remembers that the push kit made `part` of a service. */
export function rememberPush(part: object, facts: PushFacts): void {
  FACTS.set(part, facts);
}

/** What the push kit made `service` with, or `undefined` for any other service. */
export function pushFactsOf(service: AnyService): PushFacts | undefined {
  const parts = [service.onStart, ...Object.values(service.methods).map(({ handler }) => handler)];
  return parts.flatMap((part) => (part === undefined ? [] : [FACTS.get(part)])).find(Boolean);
}

/** The first push service among `services`. */
export function pushServiceIn(services: Iterable<AnyService>): AnyService | undefined {
  return [...services].find((service) => pushFactsOf(service) !== undefined);
}
