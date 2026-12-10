import { type Accessor, createSignal, flush, type Setter } from 'solid-js';

/**
 * Signal whose writes flush synchronously so imperative session controllers (`chat-session`,
 * `preview-tab-session`, `subagent-session`, etc.) preserve read-after-write consistency under
 * Solid 2.0's microtask-batched scheduler.
 */
export function createSyncedSignal<T>(initialValue: T): [Accessor<T>, Setter<T>] {
  const [get, rawSet] = createSignal<T>(initialValue as never);
  let current = initialValue;
  const read: Accessor<T> = () => {
    get();
    return current;
  };
  const set = ((next: Parameters<Setter<T>>[0]) => {
    current = typeof next === 'function' ? (next as (prev: T) => T)(current) : next;
    flush(() => rawSet(() => current));
    return current;
  }) as Setter<T>;
  return [read, set];
}
