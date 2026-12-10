import { DbError } from './errors';

/**
 * @primitive callStoreMethod (SQLite worker store dispatch guard)
 * @invariants Invokes `method` on a worker store only when it is one of the store's own function
 * members (every worker store is a factory-built object literal). Request method names come from
 * the worker message, so an inherited name (`constructor`, `__proto__`, `toString`,
 * `hasOwnProperty`, ...) or an unknown one is refused with `DbError('malformed')` instead of being
 * looked up on the prototype chain and invoked. The method runs with the store as `this`.
 * @consumers `sqlite-worker.ts` (`turnOp`, `threadOp`, `acpOp`, `projectOp`, `providerOp`,
 * `parallelOp`, `extensibilityOp`, `automationOp`, `browserTabsOp`, `contextOp`),
 * `packages/engine/test/store-dispatch.test.ts`
 */
export function callStoreMethod(
  target: object,
  method: string,
  input: unknown,
  op: string,
): unknown {
  const fn: unknown = Object.hasOwn(target, method)
    ? (target as Record<string, unknown>)[method]
    : undefined;
  if (typeof fn !== 'function') {
    throw new DbError('malformed', `Unsupported ${op} method: ${method}`);
  }
  return (fn as (input: unknown) => unknown).call(target, input);
}
