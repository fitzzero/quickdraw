// `callMethod(connection, { contract, method, input })` (RFC 0003 section
// 11.2): one call of a contract's method, typed by the contract, for a
// client without React: what `qd.<service>.<method>.call(input)` is to a
// typed client. The service's name, the method's kind, its input and its
// output come from the contract, where `callData` (`call.ts`) takes a
// caller's word for each, for code that has only names.
//
// React-free, and TanStack-free.

import type { AnyContract } from "../contract/defineContract";
import type { ContractFacts } from "../contract/facts";
import type { InputOf, KindOf, MethodName, OutputOf } from "../contract/infer";
import { callData } from "./call";
import type { QuickdrawConnection } from "./connection";
import type { MethodTarget } from "./members";

/** A method's input, which may be left out when the method accepts `undefined`. */
export type MethodInput<C extends AnyContract, M extends MethodName<C>> =
  undefined extends InputOf<C, M>
    ? { readonly input?: InputOf<C, M> }
    : { readonly input: InputOf<C, M> };

/** Options of a query's `call`: a member's of the typed client, and of an admin screen's. */
export interface QueryCallOptions {
  /** Aborting it sends `qd:cancel`; the call rejects with `CANCELLED`. */
  readonly signal?: AbortSignal;
  /** How long to wait for the answer. Default: the connection's `timeoutMs`. */
  readonly timeoutMs?: number;
}

/**
 * Options of a mutation's `call`. There is no signal: the server finishes a
 * mutation it started whatever the caller does (RFC 0003 section 9).
 */
export interface MutationCallOptions {
  /** How long to wait for the answer. Default: the connection's `timeoutMs`. */
  readonly timeoutMs?: number;
}

/** One call of a contract's method, as {@link callMethod} takes it. */
export type MethodRequest<C extends AnyContract, M extends MethodName<C>> = {
  readonly contract: C;
  readonly method: M;
  /** How long to wait for the answer. Default: the connection's `timeoutMs`. */
  readonly timeoutMs?: number;
} & MethodInput<C, M> &
  (KindOf<C, M> extends "query"
    ? {
        /** Aborting it sends `qd:cancel`; the call rejects with `CANCELLED`. */
        readonly signal?: AbortSignal;
      }
    : {
        /** None: the server finishes a mutation it started whatever the caller does. */
        readonly signal?: undefined;
      });

/** What `contract` says of its method `method`; throws a `TypeError`, naming `owner`, for one it does not declare. */
export function targetOf(owner: string, contract: ContractFacts, method: string): MethodTarget {
  const definition = Object.hasOwn(contract.methods, method) ? contract.methods[method] : undefined;
  if (definition === undefined) {
    throw new TypeError(`${owner}: ${contract.name} declares no method ${method}`);
  }
  return {
    service: contract.name,
    method,
    kind: definition.kind,
    output: definition.output,
    watch: definition.watch,
    collections: contract.collections,
  };
}

/**
 * Calls `request.method` of `request.contract` over `connection`. Resolves
 * with the method's output, or rejects with its `QuickdrawError` (`call`
 * says which code when), or with a `TypeError` for a method the contract
 * does not declare.
 *
 * @example
 * const { items } = await callMethod(connection, { contract: task, method: "list", input: { limit: 50 } });
 */
export async function callMethod<C extends AnyContract, M extends MethodName<C>>(
  connection: QuickdrawConnection,
  request: MethodRequest<C, M>,
): Promise<OutputOf<C, M>> {
  const { contract, method, input, signal, timeoutMs } = request;
  const { service, kind } = targetOf("callMethod", contract, method);
  return await callData(connection, { service, method, kind, input, signal, timeoutMs });
}
