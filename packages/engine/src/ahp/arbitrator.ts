import {
  AHP_ERROR_CODES,
  type AhpApproveGateAction,
  type AhpClientAction,
  type AhpErrorCode,
  type AhpSendTurnAction,
  type AhpTurnEndReason,
} from '@usagii/shared';
import type {
  AhpActionContext,
  AhpActionHandler,
  AhpActionOutcome,
  AhpBroadcastOptions,
} from './host';
import type { AhpEventDraft } from './ledger';

type MaybePromise<T> = T | Promise<T>;

/**
 * Engine side effects the arbitrator drives. Methods may answer synchronously or with a Promise,
 * except `abortTurn`, which must start process-tree termination before returning (250 ms p95
 * abort SLA). Throw `AhpRuntimeRejection` to reject with a specific AHP code; any other error is
 * reported as `INTERNAL_ERROR`.
 */
export interface AhpTurnRuntime {
  hasThread(threadId: string): MaybePromise<boolean>;
  /** Starts the turn; may return the engine turn id. */
  startTurn(action: AhpSendTurnAction): MaybePromise<string | undefined>;
  abortTurn(threadId: string): void;
  resolveGate(
    threadId: string,
    gateId: string,
    decision: AhpApproveGateAction['decision'],
  ): MaybePromise<void>;
  setChecklistItem(
    threadId: string,
    checklistItemId: string,
    completed: boolean,
    clientActionId: string,
  ): MaybePromise<void>;
}

/** Runtime failure carrying a closed AHP rejection code. Never carries detail text. */
export class AhpRuntimeRejection extends Error {
  constructor(readonly errorCode: AhpErrorCode) {
    super(`ahp runtime rejection: ${errorCode}`);
    this.name = 'AhpRuntimeRejection';
  }
}

/** Sink for engine-originated events, normally `(drafts, options) => host.broadcast(drafts, options)`. */
export type AhpEmit = (drafts: readonly AhpEventDraft[], options?: AhpBroadcastOptions) => unknown;

export interface ActionArbitratorOptions {
  /** How many recent `clientActionId`s are remembered to reject resends; default 1024. */
  recentActionIds?: number;
}

interface TurnClaim {
  /** Engine turn observed starting while the AHP start was in flight. */
  observedTurnId?: string;
  abortRequested?: boolean;
}

interface GateClaim {
  readonly threadId: string;
  /** Resolution that happened elsewhere (v1 client, timeout, turn end) while claimed. */
  external?: 'approved' | 'denied';
}

const MAX_GATE_ID_LENGTH = 64;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A `turn.status` draft; the turn id is included only when it is an engine UUID. */
function turnStatus(
  threadId: string,
  status: 'started' | 'completed' | 'aborted',
  turnId?: string | null,
  endReason?: AhpTurnEndReason,
): AhpEventDraft {
  return {
    threadId,
    payload: {
      kind: 'turn.status',
      status,
      ...(turnId && UUID_RE.test(turnId) ? { turnId } : {}),
      ...(endReason && status !== 'started' ? { endReason } : {}),
    },
  };
}

const reject = (errorCode: AhpErrorCode): AhpActionOutcome => ({ status: 'rejected', errorCode });

function then<T, R>(
  value: MaybePromise<T>,
  next: (resolved: T) => MaybePromise<R>,
): MaybePromise<R> {
  return value instanceof Promise ? value.then(next) : next(value);
}

/** Runs `run`; any sync throw or async rejection goes to `recover`. Stays sync when `run` is. */
function attempt<R>(run: () => MaybePromise<R>, recover: (error: unknown) => R): MaybePromise<R> {
  let result: MaybePromise<R>;
  try {
    result = run();
  } catch (error) {
    return recover(error);
  }
  return result instanceof Promise ? result.catch(recover) : result;
}

function rejectionCode(error: unknown): AhpErrorCode {
  return error instanceof AhpRuntimeRejection && AHP_ERROR_CODES.includes(error.errorCode)
    ? error.errorCode
    : 'INTERNAL_ERROR';
}

/**
 * @primitive ActionArbitrator — AHP multi-client concurrency arbiter
 * (`packages/engine/src/ahp/arbitrator.ts`, engine service layer); the `AhpActionHandler`
 * plugged into `AhpHost`.
 * @invariants
 * - Claims are taken synchronously before any await, so decisions stay atomic on the engine's
 *   single JS thread even when the runtime is asynchronous; failed actions release their claim.
 * - At most one generating turn per thread: `send_turn` is `MUTEX_LOCKED` while a turn runs or
 *   another start is in flight. Turns started elsewhere (v1 `thread.send`) are mirrored through
 *   `observeTurnStarted`/`observeTurnFinished`, which match engine turn ids so a stale finish
 *   never releases a newer turn.
 * - Each gate accepts exactly one decision; later, unknown or wrong-thread decisions are
 *   `CONFLICT_STALE_ACTION`. Gates resolved elsewhere (v1 client, timeout) are mirrored through
 *   `observeGateSettled`. Ending or aborting a turn denies its pending gates.
 * - Unknown threads are `THREAD_NOT_FOUND` before any side effect (except abort, below).
 * - A resent `clientActionId` within the recent window (default 1024) is `CONFLICT_STALE_ACTION`.
 * - `abort_turn` always succeeds and is always decided synchronously: it calls the runtime's
 *   immediate abort hook when a turn runs, defers it to the moment an in-flight start lands, and
 *   is a no-op ACK on idle or unknown threads. The host sends it on the urgent path.
 * - Checklist toggles are last-write-wins.
 * - Runtime errors leave locks untouched; a ledger write failing after the runtime acted cannot
 *   be rolled back (the client gets `INTERNAL_ERROR`). Only public status reaches the bus.
 * @consumers `AhpHost` (as its handler); `AhpEngineRuntime` and the `DurableChatService`
 *   lifecycle bridge (`packages/engine/src/ahp/engine-runtime.ts`);
 *   packages/engine/test/ahp/arbitrator.test.ts.
 */
export class ActionArbitrator implements AhpActionHandler {
  /** Running turns: threadId → engine turn id (null when unknown). */
  private readonly running = new Map<string, string | null>();
  private readonly turnClaims = new Map<string, TurnClaim>();
  /** Open gates: gateId → owning threadId. */
  private readonly openGates = new Map<string, string>();
  private readonly gateClaims = new Map<string, GateClaim>();
  private readonly recentIds = new Set<string>();
  private readonly recentLimit: number;

  constructor(
    private readonly runtime: AhpTurnRuntime,
    private readonly emit: AhpEmit,
    options: ActionArbitratorOptions = {},
  ) {
    const limit = options.recentActionIds ?? 1024;
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new Error('invalid recentActionIds window');
    }
    this.recentLimit = limit;
  }

  handle(action: AhpClientAction, _context: AhpActionContext): MaybePromise<AhpActionOutcome> {
    if (this.recentIds.has(action.clientActionId)) return reject('CONFLICT_STALE_ACTION');
    this.remember(action.clientActionId);
    switch (action.type) {
      case 'abort_turn':
        return this.abort(action.threadId);
      case 'send_turn':
        return this.sendTurn(action);
      case 'approve_gate':
        return this.approveGate(action);
      case 'toggle_checklist':
        return attempt(
          () =>
            then(this.runtime.hasThread(action.threadId), (exists) => {
              if (!exists) throw new AhpRuntimeRejection('THREAD_NOT_FOUND');
              return then(
                this.runtime.setChecklistItem(
                  action.threadId,
                  action.checklistItemId,
                  action.completed,
                  action.clientActionId,
                ),
                (): AhpActionOutcome => ({
                  status: 'ok',
                  events: [
                    {
                      threadId: action.threadId,
                      payload: {
                        kind: 'checklist.status',
                        checklistItemId: action.checklistItemId,
                        completed: action.completed,
                      },
                    },
                  ],
                }),
              );
            }),
          (error) => reject(rejectionCode(error)),
        );
    }
  }

  /** Engine opens a permission gate during an active turn and broadcasts it as pending. */
  openGate(threadId: string, gateId: string): void {
    if (
      typeof gateId !== 'string' ||
      gateId.trim().length === 0 ||
      gateId.length > MAX_GATE_ID_LENGTH
    ) {
      throw new Error('invalid AHP gate id');
    }
    if (!this.running.has(threadId)) throw new Error('AHP gate requires an active turn');
    if (this.openGates.has(gateId) || this.gateClaims.has(gateId)) {
      throw new Error('AHP gate is already open');
    }
    this.openGates.set(gateId, threadId);
    try {
      this.emit([{ threadId, payload: { kind: 'gate.status', gateId, status: 'pending' } }]);
    } catch (error) {
      this.openGates.delete(gateId);
      throw error;
    }
  }

  /** Engine reports a turn ended; releases the mutex and denies its pending gates. No-op if idle. */
  finishTurn(
    threadId: string,
    status: 'completed' | 'aborted' = 'completed',
    endReason?: AhpTurnEndReason,
  ): void {
    if (!this.running.has(threadId)) return;
    const reason = endReason ?? (status === 'completed' ? 'completed' : undefined);
    this.emit(this.release(threadId, status, reason), { urgent: status === 'aborted' });
  }

  isTurnActive(threadId: string): boolean {
    return this.running.has(threadId);
  }

  /** Mirror: an engine turn started (from AHP or a v1 client). */
  observeTurnStarted(threadId: string, turnId: string): void {
    if (this.running.has(threadId)) {
      if (this.running.get(threadId) === null) this.running.set(threadId, turnId);
      return;
    }
    const claim = this.turnClaims.get(threadId);
    if (claim) {
      claim.observedTurnId = turnId;
      return;
    }
    this.running.set(threadId, turnId);
    this.emit([turnStatus(threadId, 'started', turnId)]);
  }

  /** Mirror: an engine turn ended. Ignored unless it is the turn currently tracked. */
  observeTurnFinished(
    threadId: string,
    turnId: string,
    status: 'completed' | 'aborted',
    endReason?: AhpTurnEndReason,
  ): void {
    if (!this.running.has(threadId)) return;
    const tracked = this.running.get(threadId);
    if (tracked !== null && tracked !== turnId) return;
    if (tracked === null) this.running.set(threadId, turnId);
    this.finishTurn(threadId, status, endReason);
  }

  /** Mirror: the engine opened an interactive approval. Ignored without a tracked turn. */
  observeGateOpened(threadId: string, gateId: string): void {
    if (!this.running.has(threadId) && !this.turnClaims.get(threadId)?.observedTurnId) return;
    if (!this.running.has(threadId)) {
      this.running.set(threadId, this.turnClaims.get(threadId)?.observedTurnId ?? null);
      this.turnClaims.delete(threadId);
      this.emit([turnStatus(threadId, 'started', this.running.get(threadId))]);
    }
    if (this.openGates.has(gateId) || this.gateClaims.has(gateId)) return;
    if (typeof gateId !== 'string' || gateId.length === 0 || gateId.length > MAX_GATE_ID_LENGTH) {
      return;
    }
    this.openGates.set(gateId, threadId);
    this.emit([{ threadId, payload: { kind: 'gate.status', gateId, status: 'pending' } }]);
  }

  /** Mirror: an approval was settled by any path (AHP, v1 client, timeout, turn end). */
  observeGateSettled(threadId: string, gateId: string, approved: boolean): void {
    const status = approved ? 'approved' : 'denied';
    const claim = this.gateClaims.get(gateId);
    if (claim) {
      claim.external ??= status;
      return;
    }
    if (this.openGates.get(gateId) !== threadId) return;
    this.openGates.delete(gateId);
    this.emit([{ threadId, payload: { kind: 'gate.status', gateId, status } }]);
  }

  private abort(threadId: string): AhpActionOutcome {
    const claim = this.turnClaims.get(threadId);
    if (!this.running.has(threadId)) {
      if (claim) claim.abortRequested = true;
      return { status: 'ok', events: [] };
    }
    this.runtime.abortTurn(threadId);
    return { status: 'ok', events: this.release(threadId, 'aborted', 'user_abort') };
  }

  private sendTurn(action: AhpSendTurnAction): MaybePromise<AhpActionOutcome> {
    const { threadId } = action;
    if (this.running.has(threadId) || this.turnClaims.has(threadId)) return reject('MUTEX_LOCKED');
    const claim: TurnClaim = {};
    this.turnClaims.set(threadId, claim);
    const owned = () => this.turnClaims.get(threadId) === claim;
    return attempt(
      () =>
        then(this.runtime.hasThread(threadId), (exists) => {
          if (!exists) throw new AhpRuntimeRejection('THREAD_NOT_FOUND');
          return then(this.runtime.startTurn(action), (turnId): AhpActionOutcome => {
            if (owned()) this.turnClaims.delete(threadId);
            const id = typeof turnId === 'string' ? turnId : (claim.observedTurnId ?? null);
            const events: AhpEventDraft[] = [];
            if (!this.running.has(threadId)) {
              this.running.set(threadId, id);
              events.push(turnStatus(threadId, 'started', id));
            }
            if (claim.abortRequested && this.running.has(threadId)) {
              this.runtime.abortTurn(threadId);
              events.push(...this.release(threadId, 'aborted', 'user_abort'));
            }
            // Empty when a mirror already announced the start: the host sends a bare ACK frame.
            return { status: 'ok', events };
          });
        }),
      (error) => {
        if (owned()) this.turnClaims.delete(threadId);
        // Another client's turn started on this thread while ours was in flight.
        if (claim.observedTurnId && !this.running.has(threadId)) {
          this.running.set(threadId, claim.observedTurnId);
          this.safeEmit([turnStatus(threadId, 'started', claim.observedTurnId)]);
        }
        return reject(rejectionCode(error));
      },
    );
  }

  private approveGate(action: AhpApproveGateAction): MaybePromise<AhpActionOutcome> {
    const { threadId, gateId, decision } = action;
    if (this.openGates.get(gateId) !== threadId) return reject('CONFLICT_STALE_ACTION');
    this.openGates.delete(gateId);
    const claim: GateClaim = { threadId };
    this.gateClaims.set(gateId, claim);
    return attempt(
      () =>
        then(this.runtime.resolveGate(threadId, gateId, decision), (): AhpActionOutcome => {
          this.gateClaims.delete(gateId);
          return {
            status: 'ok',
            events: [
              {
                threadId,
                payload: {
                  kind: 'gate.status',
                  gateId,
                  status: decision === 'deny' ? 'denied' : 'approved',
                },
              },
            ],
          };
        }),
      (error) => {
        this.gateClaims.delete(gateId);
        if (claim.external) {
          this.safeEmit([
            { threadId, payload: { kind: 'gate.status', gateId, status: claim.external } },
          ]);
          return reject('CONFLICT_STALE_ACTION');
        }
        // Unresolved: reopen so another decision can still land while the turn runs.
        if (this.running.has(threadId)) this.openGates.set(gateId, threadId);
        return reject(rejectionCode(error));
      },
    );
  }

  private release(
    threadId: string,
    status: 'completed' | 'aborted',
    endReason?: AhpTurnEndReason,
  ): AhpEventDraft[] {
    const turnId = this.running.get(threadId);
    this.running.delete(threadId);
    const events: AhpEventDraft[] = [];
    for (const [gateId, owner] of [...this.openGates]) {
      if (owner !== threadId) continue;
      this.openGates.delete(gateId);
      events.push({ threadId, payload: { kind: 'gate.status', gateId, status: 'denied' } });
    }
    for (const claim of this.gateClaims.values()) {
      if (claim.threadId === threadId) claim.external ??= 'denied';
    }
    events.push(turnStatus(threadId, status, turnId, endReason));
    return events;
  }

  private safeEmit(drafts: readonly AhpEventDraft[]): void {
    try {
      this.emit(drafts);
    } catch {
      // The rejection ACK still goes out; a lost mirror frame is recovered by full reload.
    }
  }

  private remember(clientActionId: string): void {
    this.recentIds.add(clientActionId);
    if (this.recentIds.size > this.recentLimit) {
      const oldest = this.recentIds.values().next().value as string;
      this.recentIds.delete(oldest);
    }
  }
}
