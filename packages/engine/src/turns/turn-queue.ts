import {
  AGENT_EVENT_VERSION,
  type AgentEvent,
  type QueuedFollowUpItem,
  type SendQueueMode,
} from '@usagii/shared';
import { type QueuedTurnInput, TurnQueue } from '../orchestrator/turn-queue';

export {
  MAX_PENDING_PER_THREAD,
  type QueuedTurnInput,
  TurnQueue,
} from '../orchestrator/turn-queue';

type QueueUpdateReason = Extract<AgentEvent, { kind: 'turn_queued_updated' }>['reason'];

/**
 * Serializes a thread's buffered items into strict wire `QueuedFollowUpItem[]` (steer first, then
 * queue, FIFO). The wire `prompt` is always the user's original text (`metadata.payload.prompt`),
 * never hook-expanded steer text, so extension context never reaches the UI.
 */
export function serializeQueuedFollowUps(queue: TurnQueue, threadId: string): QueuedFollowUpItem[] {
  const { steer, queue: queued } = queue.list(threadId);
  const userPrompt = (item: QueuedTurnInput): string => {
    const original = (item.metadata?.payload as { prompt?: unknown } | null | undefined)?.prompt;
    return typeof original === 'string' && original.trim() ? original : item.prompt;
  };
  return [
    ...steer.map((item) => ({
      id: item.id,
      threadId: item.threadId,
      prompt: userPrompt(item),
      mode: 'steer' as const,
      status: 'steer_queued' as const,
      createdAt: item.createdAt,
    })),
    ...queued.map((item) => ({
      id: item.id,
      threadId: item.threadId,
      prompt: userPrompt(item),
      mode: 'queue' as const,
      status: 'queued' as const,
      createdAt: item.createdAt,
    })),
  ];
}

export interface TurnQueueControllerOptions {
  /** Shared buffer (defaults to a fresh in-memory `TurnQueue`). */
  readonly queue?: TurnQueue;
  /** True while `threadId` has a streaming turn. Steer is only accepted then. */
  readonly isTurnActive: (threadId: string) => boolean;
  /** Typed `turn_steered` / `turn_queued_updated` sink. Listener errors never break the queue. */
  readonly emit?: (event: AgentEvent) => void;
  /** Starts the next queued follow-up as a fresh turn (called by `onTurnSettled` / `dispatchNext`). */
  readonly dispatch?: (item: QueuedTurnInput) => void;
  readonly now?: () => number;
}

/**
 * @primitive TurnQueueController (mid-stream Steer vs. Queue)
 * @invariants
 * - Thin policy layer over the single per-thread `TurnQueue` buffer (no second queue): `'steer'`
 *   notes inject into the ACTIVE turn at its next tool boundary (`atToolBoundary`), `'queue'`
 *   follow-ups buffer FIFO and auto-dispatch one at a time when the active turn settles
 *   (`onTurnSettled`). Neither mode aborts the stream or touches the static system prefix.
 * - `enqueue('steer')` on an idle thread is downgraded to `'queue'` and `promoteToSteer` on an idle
 *   thread is refused, so a steer note can never strand or leak into an unrelated later turn.
 * - Turn end: an explicit stop clears everything; otherwise un-injected steer notes move to the
 *   FRONT of the queue (`requeued`) and the next follow-up dispatches as a fresh turn.
 * - Every mutation emits exactly one typed `turn_queued_updated` (with `reason` and the strict
 *   `QueuedFollowUpItem[]` snapshot); each tool-boundary injection also emits `turn_steered` with
 *   the injected item ids in FIFO order.
 * @consumers `DurableChatService` (ACP + OpenRouter drain paths, `queue.*` RPC handlers),
 *   `<QueuedFollowUpStrip />` via `queue.updated`, `packages/engine/test/composer-grammar-queue.test.ts`
 */
export class TurnQueueController {
  readonly queue: TurnQueue;
  private readonly now: () => number;

  constructor(private readonly options: TurnQueueControllerOptions) {
    this.queue = options.queue ?? new TurnQueue();
    this.now = options.now ?? Date.now;
  }

  private emit(event: AgentEvent): void {
    try {
      this.options.emit?.(event);
    } catch {
      // Event sinks must never break turn execution.
    }
  }

  private emitUpdate(threadId: string, reason: QueueUpdateReason, turnId?: string): void {
    this.emit({
      v: AGENT_EVENT_VERSION,
      kind: 'turn_queued_updated',
      threadId,
      ...(turnId ? { turnId } : {}),
      reason,
      items: serializeQueuedFollowUps(this.queue, threadId),
    });
  }

  /** Strict wire snapshot of a thread's buffered items. */
  items(threadId: string): QueuedFollowUpItem[] {
    return serializeQueuedFollowUps(this.queue, threadId);
  }

  /**
   * Buffers a follow-up. `'steer'` on an idle thread is buffered as `'queue'` instead (there is no
   * tool boundary to inject at). Rejected (`accepted: false`) at `MAX_PENDING_PER_THREAD`.
   */
  enqueue(input: {
    readonly id: string;
    readonly threadId: string;
    readonly prompt: string;
    readonly mode: SendQueueMode;
    readonly metadata?: Readonly<Record<string, unknown>>;
  }): { readonly accepted: boolean; readonly position: number; readonly mode: SendQueueMode } {
    const mode: SendQueueMode =
      input.mode === 'steer' && !this.options.isTurnActive(input.threadId) ? 'queue' : input.mode;
    const result = this.queue.enqueue({
      id: input.id,
      threadId: input.threadId,
      prompt: input.prompt,
      mode,
      createdAt: this.now(),
      ...(input.metadata ? { metadata: input.metadata } : {}),
    });
    if (result.accepted) this.emitUpdate(input.threadId, 'enqueued');
    return result;
  }

  /** Moves a queued follow-up to the steer channel. Refused (`false`) on an idle thread. */
  promoteToSteer(threadId: string, itemId: string): boolean {
    if (!this.options.isTurnActive(threadId)) return false;
    const changed = this.queue.promoteToSteer(threadId, itemId);
    if (changed) this.emitUpdate(threadId, 'promoted');
    return changed;
  }

  /** Removes a buffered steer note or queued follow-up. */
  cancel(threadId: string, itemId: string): boolean {
    const changed = this.queue.cancel(threadId, itemId);
    if (changed) this.emitUpdate(threadId, 'cancelled');
    return changed;
  }

  /**
   * Tool-execution boundary of the active turn: drains every buffered steer note (FIFO) and returns
   * the deterministic injection text for the adapter to splice in before the next tool runs, or
   * `null` when nothing is pending.
   */
  atToolBoundary(
    threadId: string,
    context: { readonly turnId: string; readonly toolCallId?: string },
  ): string | null {
    if (!this.queue.hasSteerNotes(threadId)) return null;
    const notes = this.queue.drainSteerNotes(threadId);
    const text = this.queue.formatSteerBoundaryInjection(notes);
    if (notes.length > 0) {
      this.emit({
        v: AGENT_EVENT_VERSION,
        kind: 'turn_steered',
        turnId: context.turnId,
        threadId,
        itemIds: notes.map((n) => n.id).slice(0, 32),
        ...(context.toolCallId ? { toolCallId: context.toolCallId.slice(0, 128) } : {}),
      });
      this.emitUpdate(threadId, 'steered', context.turnId);
    }
    return text || null;
  }

  /** Pops and dispatches the next queued follow-up (FIFO), if any. */
  dispatchNext(threadId: string): QueuedTurnInput | undefined {
    const next = this.queue.shiftQueuedTurn(threadId);
    if (!next) return undefined;
    this.emitUpdate(threadId, 'dispatched');
    try {
      this.options.dispatch?.(next);
    } catch {
      // A failed dispatch must not wedge the queue; the item is already consumed.
    }
    return next;
  }

  /**
   * Active turn settled. `stopped` (explicit user stop) clears everything; otherwise leftover steer
   * notes are requeued at the front and the next follow-up auto-dispatches.
   */
  onTurnSettled(
    threadId: string,
    context: { readonly turnId?: string; readonly stopped: boolean },
  ): QueuedTurnInput | undefined {
    if (context.stopped) {
      const had = this.queue.list(threadId);
      this.queue.clear(threadId);
      if (had.steer.length + had.queue.length > 0) {
        this.emitUpdate(threadId, 'cleared', context.turnId);
      }
      return undefined;
    }
    const moved = this.queue.requeueSteerNotes(threadId);
    if (moved.length > 0) this.emitUpdate(threadId, 'requeued', context.turnId);
    return this.dispatchNext(threadId);
  }
}
