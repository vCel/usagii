import {
  type Accessor,
  createSignal,
  flush,
  getObserver,
  type Setter,
  type SignalOptions,
} from 'solid-js';

/**
 * @primitive External-store signals (`EXTERNAL_STORE_SIGNAL`, `syncFlush`, `createSyncedSignal`)
 * @invariants
 * - Only for state owned by an imperative controller, registry or cross-component channel; never for
 *   component-local signals.
 * - `syncFlush` never re-enters `flush()` while a computation is tracking.
 * @consumers `registries/*`, `modal-overlay-bridge.ts`, `OverlayBoundsRegistry.ts`, `IndexTabsHost.tsx`, toasts in
 *   `components/primitives/shared.tsx`, `i18n/catalog.ts`, `workspace-layout.ts`, `lib/*-session.ts`
 */

/**
 * Signal options for state owned by an imperative controller or registry (sessions, registries,
 * overlay bridges, toasts) rather than by a component. Components legitimately write it from their
 * body, effects and `onCleanup` (register/unregister, announce/clear), so Solid 2.0's
 * `REACTIVE_WRITE_IN_OWNED_SCOPE` dev guard is opted out explicitly. Component-local signals must
 * never use this: derive with a memo or write from an event handler / split-effect apply instead.
 */
export const EXTERNAL_STORE_SIGNAL = { ownedWrite: true } as const satisfies SignalOptions<never>;

/**
 * Runs `write` and drains the queue synchronously, except while a computation is tracking
 * (`createTrackedEffect`, `onSettled`, a memo): Solid 2.0 forbids a re-entrant `flush()` there and
 * already processes the write in the running flush's continuation.
 */
let syncFlushSuppressed = 0;

/**
 * Runs `fn` with {@link syncFlush} downgraded to a queued write. Use it for controller setters called from a
 * disposal cleanup: a forced flush there would run other components' pending effects inside the disposal
 * scope, where their own state writes are forbidden. Controller reads stay consistent (synced signals read
 * their `current` value); the queued writes settle on the next flush.
 */
export function withoutSyncFlush(fn: () => void): void {
  syncFlushSuppressed += 1;
  try {
    fn();
  } finally {
    syncFlushSuppressed -= 1;
  }
}

export function syncFlush(write?: () => void): void {
  if (getObserver() || syncFlushSuppressed > 0) {
    write?.();
    return;
  }
  if (write) flush(write);
  else flush();
}

/**
 * Signal whose writes flush synchronously so imperative session controllers (`chat-session`,
 * `preview-tab-session`, `subagent-session`, etc.) preserve read-after-write consistency under
 * Solid 2.0's microtask-batched scheduler. Safe to write from any scope (see {@link syncFlush} and
 * {@link EXTERNAL_STORE_SIGNAL}).
 */
export function createSyncedSignal<T>(initialValue: T): [Accessor<T>, Setter<T>] {
  const [get, rawSet] = createSignal<T>(initialValue as never, EXTERNAL_STORE_SIGNAL);
  let current = initialValue;
  const read: Accessor<T> = () => {
    get();
    return current;
  };
  const set = ((next: Parameters<Setter<T>>[0]) => {
    current = typeof next === 'function' ? (next as (prev: T) => T)(current) : next;
    syncFlush(() => rawSet(() => current));
    return current;
  }) as Setter<T>;
  return [read, set];
}
