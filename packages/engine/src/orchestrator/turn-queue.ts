import type { SendQueueMode } from '@usagii/shared';

/**
 * @primitive TurnQueue
 * @invariants
 * - Buffers mid-stream user inputs per `threadId` into separate `'steer'` and `'queue'` FIFO channels.
 * - `'steer'` notes drain cleanly at tool-call boundaries without aborting the active stream.
 * - `'queue'` follow-ups pop one-by-one in FIFO order only after the active turn settles.
 * - Enforces a bounded per-thread cap (`MAX_PENDING_PER_THREAD = 32`) so memory cannot grow unboundedly.
 * - `'queue'` follow-ups are mirrored to an optional `TurnQueuePersistence` port (enqueue/settle/promote/cancel/clear; a shifted follow-up keeps its row until it settles, so a restart during admission re-seeds it) and re-seeded with `restore`; `unshiftQueuedTurn` puts a shifted follow-up that could not be admitted back at the front; a shifted follow-up keeps counting against the cap (in flight) until `settleQueuedTurn` or `unshiftQueuedTurn`, so buffered + in-flight never exceeds `MAX_PENDING_PER_THREAD`; each in-flight reservation belongs to one delivery (the object `shiftQueuedTurn` returned, never just its id), so a repeated id can never replace or release another delivery's slot, and `enqueue`/`restore` are idempotent per id across buffered and in-flight items; `'steer'` notes are never persisted, and leftovers are moved to the front of the queue via `requeueSteerNotes` when their turn ends.
 * - `onChange` (constructor arg or `setOnChange`) fires synchronously, once per mutation (enqueue, shift, promote, cancel, clear, requeue, restore) with the affected `threadId`; listener errors are swallowed so a failing subscriber never breaks queue state. `DurableChatService` uses it to push `queue.updated` before the RPC reply.
 * @consumers `DurableChatService`, `packages/engine/test/turn-queue.test.ts`, `packages/engine/test/durable-chat-wiring.test.ts`
 */

export const MAX_PENDING_PER_THREAD = 32;

export interface QueuedTurnInput {
  readonly id: string;
  readonly threadId: string;
  readonly prompt: string;
  readonly mode: SendQueueMode;
  readonly createdAt: number;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

interface ThreadQueues {
  readonly steer: QueuedTurnInput[];
  readonly queue: QueuedTurnInput[];
}

/**
 * Durable mirror for `'queue'` follow-ups (steer notes are turn-bound and never persisted).
 * Calls are fire-and-forget from the queue's point of view; failures must not break buffering.
 */
export interface TurnQueuePersistence {
  put(item: QueuedTurnInput): void;
  delete(itemId: string): void;
  clear(threadId: string): void;
}

export class TurnQueue {
  private readonly threads = new Map<string, ThreadQueues>();
  /**
   * Follow-ups shifted for dispatch and not yet settled; they still count against the cap. One
   * reservation per delivery: the token is the exact object `shiftQueuedTurn` returned (never the
   * item id), so two deliveries that share an id hold two slots, a later shift never overwrites an
   * earlier reservation, and a late callback of an older dispatch (after `clear`, or after the same
   * id was re-queued and shifted again) can never consume a newer one.
   */
  private readonly inFlight = new Map<string, Set<QueuedTurnInput>>();
  private onChange?: (threadId: string) => void;

  constructor(
    private readonly persistence?: TurnQueuePersistence,
    onChange?: (threadId: string) => void,
  ) {
    this.onChange = onChange;
  }

  /** Registers or replaces the listener invoked whenever a thread's buffered queue mutates. */
  setOnChange(listener?: (threadId: string) => void): void {
    this.onChange = listener;
  }

  private notify(threadId: string): void {
    if (!this.onChange) return;
    try {
      this.onChange(threadId);
    } catch {
      // Queue observers must never break turn execution.
    }
  }

  private persist(fn: (p: TurnQueuePersistence) => void): void {
    if (!this.persistence) return;
    try {
      fn(this.persistence);
    } catch {
      // Persistence is best-effort; the in-memory queue stays authoritative for this process.
    }
  }

  /**
   * Re-seeds `'queue'` follow-ups loaded from durable storage (engine restart). Items are appended
   * in the given order without re-persisting; duplicates (an id already buffered in either channel
   * or in flight on the thread) are skipped, so a restore never creates a second delivery of an id.
   */
  restore(items: readonly QueuedTurnInput[]): void {
    const touched = new Set<string>();
    for (const item of items) {
      if (item.mode !== 'queue') continue;
      if (this.isInFlight(item.threadId, item.id)) continue;
      const entry = this.getOrCreate(item.threadId);
      if (entry.queue.some((q) => q.id === item.id)) continue;
      if (entry.steer.some((q) => q.id === item.id)) continue;
      const total = entry.steer.length + entry.queue.length + this.inFlightCount(item.threadId);
      if (total >= MAX_PENDING_PER_THREAD) continue;
      entry.queue.push(item);
      touched.add(item.threadId);
    }
    for (const tid of touched) this.notify(tid);
  }

  /** Threads that currently hold queued follow-ups (used to resume them after restart). */
  threadsWithQueuedTurns(): readonly string[] {
    return [...this.threads.entries()].filter(([, e]) => e.queue.length > 0).map(([id]) => id);
  }

  /**
   * Called when a turn ends: steer notes that never reached a tool boundary belong to that turn and
   * must not be injected into a later, unrelated one. They are moved (in order) to the *front* of
   * the `'queue'` channel as follow-ups, so the user's input is neither lost nor misapplied.
   */
  requeueSteerNotes(threadId: string): readonly QueuedTurnInput[] {
    const entry = this.threads.get(threadId);
    if (!entry || entry.steer.length === 0) return [];
    const moved = entry.steer
      .splice(0, entry.steer.length)
      .map((n) => ({ ...n, mode: 'queue' as const }));
    entry.queue.unshift(...moved);
    for (const item of moved) this.persist((p) => p.put(item));
    this.notify(threadId);
    return moved;
  }

  private getOrCreate(threadId: string): ThreadQueues {
    let entry = this.threads.get(threadId);
    if (!entry) {
      entry = { steer: [], queue: [] };
      this.threads.set(threadId, entry);
    }
    return entry;
  }

  /**
   * Buffers a mid-stream user prompt under `'steer'` or `'queue'`.
   * Rejects (`accepted: false`) once the thread reaches `MAX_PENDING_PER_THREAD`. Idempotent per
   * id: a replay of an id already buffered or in flight on the thread reuses the original
   * acceptance (no second item, so no second reservation can replace the first).
   */
  enqueue(item: QueuedTurnInput): {
    readonly accepted: boolean;
    readonly position: number;
    readonly mode: SendQueueMode;
  } {
    const existing = this.threads.get(item.threadId);
    for (const [mode, list] of [
      ['steer', existing?.steer ?? []],
      ['queue', existing?.queue ?? []],
    ] as const) {
      const at = list.findIndex((q) => q.id === item.id);
      if (at >= 0) return { accepted: true, position: at, mode };
    }
    const flying = this.inFlightItem(item.threadId, item.id);
    if (flying) {
      // Report the retained delivery's mode: the replay adds nothing, so a `'steer'` replay of an
      // in-flight follow-up must not claim a steer note was buffered.
      return { accepted: true, position: 0, mode: flying.mode };
    }
    const entry = this.getOrCreate(item.threadId);
    const total = entry.steer.length + entry.queue.length + this.inFlightCount(item.threadId);
    if (total >= MAX_PENDING_PER_THREAD) {
      return { accepted: false, position: -1, mode: item.mode };
    }
    const target = item.mode === 'steer' ? entry.steer : entry.queue;
    target.push(item);
    if (item.mode === 'queue') this.persist((p) => p.put(item));
    this.notify(item.threadId);
    return { accepted: true, position: target.length - 1, mode: item.mode };
  }

  /** Returns true when at least one `'steer'` note is waiting for the next tool-call boundary. */
  hasSteerNotes(threadId: string): boolean {
    return (this.threads.get(threadId)?.steer.length ?? 0) > 0;
  }

  /** Drains all buffered `'steer'` notes in FIFO order at a tool-call boundary without aborting the stream. */
  drainSteerNotes(threadId: string): readonly QueuedTurnInput[] {
    const entry = this.threads.get(threadId);
    if (!entry || entry.steer.length === 0) return [];
    const drained = entry.steer.splice(0, entry.steer.length);
    if (entry.steer.length === 0 && entry.queue.length === 0) {
      this.threads.delete(threadId);
    }
    this.notify(threadId);
    return drained;
  }

  /** Formats drained steering notes into a deterministic system/user boundary injection string. */
  formatSteerBoundaryInjection(notes: readonly QueuedTurnInput[]): string {
    if (notes.length === 0) return '';
    return notes.map((note, idx) => `[Mid-stream steer ${idx + 1}]: ${note.prompt}`).join('\n');
  }

  /**
   * Pops the next queued follow-up turn in FIFO order once the active turn completes. The item
   * keeps its slot against `MAX_PENDING_PER_THREAD` (in flight) until `settleQueuedTurn` (admitted
   * or abandoned) or `unshiftQueuedTurn` (refused, back at the front) releases it.
   */
  shiftQueuedTurn(threadId: string): QueuedTurnInput | undefined {
    const entry = this.threads.get(threadId);
    if (!entry || entry.queue.length === 0) return undefined;
    const next = entry.queue.shift();
    if (entry.steer.length === 0 && entry.queue.length === 0) {
      this.threads.delete(threadId);
    }
    if (next) {
      // Keyed by the delivery object, not its id: a second delivery with the same id gets its own
      // slot instead of replacing (and so un-counting, and orphaning) the first one's.
      const flying = this.inFlight.get(threadId) ?? new Set<QueuedTurnInput>();
      flying.add(next);
      this.inFlight.set(threadId, flying);
      // The durable row stays until the send settles (admitted or abandoned): a restart while
      // the send waits for admission re-seeds it instead of losing the follow-up.
      this.notify(threadId);
    }
    return next;
  }

  /**
   * Releases the in-flight slot of a shifted follow-up that was admitted or abandoned. Pass the
   * object `shiftQueuedTurn` returned: the slot is released only while that dispatch still holds
   * it (an id alone releases the oldest reservation with that id). Returns whether a slot was held.
   */
  settleQueuedTurn(threadId: string, item: string | QueuedTurnInput): boolean {
    const held = this.releaseSlot(threadId, item);
    if (!held) return false;
    this.persist((p) => p.delete(held.id));
    return true;
  }

  /** Drops the in-flight reservation of `item` (no persistence); returns the released item. */
  private releaseSlot(
    threadId: string,
    item: string | QueuedTurnInput,
  ): QueuedTurnInput | undefined {
    const flying = this.inFlight.get(threadId);
    if (!flying) return undefined;
    let held: QueuedTurnInput | undefined;
    if (typeof item === 'string') {
      for (const f of flying) {
        if (f.id === item) {
          held = f;
          break;
        }
      }
    } else if (flying.has(item)) {
      held = item;
    }
    if (!held) return undefined;
    flying.delete(held);
    if (flying.size === 0) this.inFlight.delete(threadId);
    return held;
  }

  private inFlightCount(threadId: string): number {
    return this.inFlight.get(threadId)?.size ?? 0;
  }

  private isInFlight(threadId: string, id: string): boolean {
    return this.inFlightItem(threadId, id) !== undefined;
  }

  /** The oldest in-flight delivery of `id` on `threadId`, if any. */
  private inFlightItem(threadId: string, id: string): QueuedTurnInput | undefined {
    const flying = this.inFlight.get(threadId);
    if (!flying) return undefined;
    for (const f of flying) if (f.id === id) return f;
    return undefined;
  }

  /**
   * Puts a follow-up taken with `shiftQueuedTurn` back at the *front* of its thread's `'queue'`
   * channel (and re-persists it) when it could not be admitted, e.g. while a rewind holds the
   * thread or its worktree. A duplicate id is ignored. It reuses its own in-flight slot (no extra
   * reservation), so the buffered + in-flight total never exceeds the cap `restore` enforces.
   * `item` must be the object `shiftQueuedTurn` returned and still hold its reservation: a late
   * refusal after the thread's queue was cleared (an explicit stop) or after the reservation was
   * settled is dropped, so a cancelled prompt never comes back. Returns whether it was restored.
   */
  unshiftQueuedTurn(item: QueuedTurnInput): boolean {
    if (!this.releaseSlot(item.threadId, item)) return false;
    const entry = this.getOrCreate(item.threadId);
    if (entry.queue.some((q) => q.id === item.id)) return false;
    const restored = { ...item, mode: 'queue' as const };
    entry.queue.unshift(restored);
    // Its durable row was kept while in flight (a clear drops the reservation too, so a cleared
    // item never gets here): nothing to re-persist.
    this.notify(item.threadId);
    return true;
  }

  /** Lists pending `'steer'` and `'queue'` items for `threadId` without mutating state. */
  list(threadId: string): {
    readonly steer: readonly QueuedTurnInput[];
    readonly queue: readonly QueuedTurnInput[];
  } {
    const entry = this.threads.get(threadId);
    return {
      steer: entry ? [...entry.steer] : [],
      queue: entry ? [...entry.queue] : [],
    };
  }

  /**
   * Promotes a buffered `'queue'` item to `'steer'` so it injects at the next tool-call boundary.
   * Returns `true` if the item was found in `'queue'` and promoted.
   */
  promoteToSteer(threadId: string, itemId: string): boolean {
    const entry = this.threads.get(threadId);
    if (!entry) return false;
    const idx = entry.queue.findIndex((item) => item.id === itemId);
    if (idx < 0) return false;
    const [item] = entry.queue.splice(idx, 1);
    if (!item) return false;
    entry.steer.push({ ...item, mode: 'steer' });
    this.persist((p) => p.delete(item.id));
    this.notify(threadId);
    return true;
  }

  /**
   * Cancels and removes a buffered item from either `'steer'` or `'queue'`.
   * Returns `true` if the item existed and was removed.
   */
  cancel(threadId: string, itemId: string): boolean {
    const entry = this.threads.get(threadId);
    if (!entry) return false;
    const steerIdx = entry.steer.findIndex((item) => item.id === itemId);
    if (steerIdx >= 0) {
      entry.steer.splice(steerIdx, 1);
      if (entry.steer.length === 0 && entry.queue.length === 0) {
        this.threads.delete(threadId);
      }
      this.notify(threadId);
      return true;
    }
    const queueIdx = entry.queue.findIndex((item) => item.id === itemId);
    if (queueIdx >= 0) {
      entry.queue.splice(queueIdx, 1);
      this.persist((p) => p.delete(itemId));
      if (entry.steer.length === 0 && entry.queue.length === 0) {
        this.threads.delete(threadId);
      }
      this.notify(threadId);
      return true;
    }
    return false;
  }

  /** Clears all buffered items for `threadId` (e.g. on thread abort/delete). */
  clear(threadId: string): void {
    const hadItems = this.threads.has(threadId);
    this.threads.delete(threadId);
    this.inFlight.delete(threadId);
    this.persist((p) => p.clear(threadId));
    if (hadItems) this.notify(threadId);
  }
}
