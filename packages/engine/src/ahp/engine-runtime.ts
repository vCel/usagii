import {
  type AhpApproveGateAction,
  type AhpErrorCode,
  type AhpSendTurnAction,
  type AhpTurnEndReason,
  type ApprovalDecision,
  decodeMessage,
  type Message,
  PROTOCOL_VERSION,
} from '@usagii/shared';
import type { DurableChatLifecycle, DurableInboundMessage } from '../turns/durable-chat';
import { type ActionArbitrator, AhpRuntimeRejection, type AhpTurnRuntime } from './arbitrator';

/** The slice of `DurableChatService` the AHP runtime drives. */
export interface AhpChatPort {
  hasThread(threadId: string): Promise<boolean>;
  handleCommand(msg: DurableInboundMessage): Promise<Message>;
  requestAbortThread(threadId: string): boolean;
  setLatestChecklistItem(
    threadId: string,
    itemId: string,
    checked: boolean,
    commandId: string,
  ): Promise<boolean>;
}

const GATE_DECISIONS: Record<AhpApproveGateAction['decision'], ApprovalDecision> = {
  allow: 'allow_once',
  deny: 'reject_once',
  allow_for_session: 'allow_tool_in_thread',
};

/** Canonical engine end reasons → closed AHP end reasons. */
const END_REASONS: Record<
  'completed' | 'requested' | 'interrupted' | 'adapter_failed',
  AhpTurnEndReason
> = {
  completed: 'completed',
  requested: 'user_abort',
  interrupted: 'interrupted',
  adapter_failed: 'error',
};

/** Engine error codes that have an AHP meaning; everything else is `INTERNAL_ERROR`. */
const ENGINE_CODES: Readonly<Record<string, AhpErrorCode>> = {
  thread_busy: 'MUTEX_LOCKED',
  not_found: 'THREAD_NOT_FOUND',
  turn_not_running: 'CONFLICT_STALE_ACTION',
};

function rejectionFor(code: unknown): AhpRuntimeRejection {
  return new AhpRuntimeRejection(
    (typeof code === 'string' && ENGINE_CODES[code]) || 'INTERNAL_ERROR',
  );
}

/** Builds and validates a durable v1 frame; invalid AHP inputs never reach the chat service. */
function durableFrame(
  type: string,
  id: string,
  payload: Record<string, unknown>,
): DurableInboundMessage {
  try {
    return decodeMessage({ v: PROTOCOL_VERSION, id, type, payload }) as DurableInboundMessage;
  } catch {
    throw new AhpRuntimeRejection('INTERNAL_ERROR');
  }
}

/** `fake` keeps its deterministic route; every other id is an ACP harness (no direct route). */
function routeFor(harnessId: string): 'fake' | 'acp' {
  return harnessId === 'fake' ? 'fake' : 'acp';
}

/**
 * @primitive AhpEngineRuntime — `AhpTurnRuntime` over `DurableChatService`
 * (`packages/engine/src/ahp/engine-runtime.ts`, engine service layer).
 * @invariants
 * - Every AHP action becomes a validated durable v1 command (`thread.send`, `approval.respond`)
 *   or a dedicated service call, so AHP and v1 clients share one execution path and one
 *   engine-side single-resolution latch.
 * - `send_turn` maps `harnessId` `fake` to the fake route and anything else to the ACP route with
 *   that harness (there is no direct/openrouter chat route; an unknown harness is refused by the
 *   engine as `harness_unavailable`); the preset is `builder`.
 * - Gate decisions map `allow`→`allow_once`, `deny`→`reject_once`,
 *   `allow_for_session`→`allow_tool_in_thread`; an approval the engine no longer holds is
 *   `CONFLICT_STALE_ACTION`.
 * - `abortTurn` is synchronous: `requestAbortThread` starts adapter teardown (process-tree kill)
 *   without awaiting it.
 * - Engine errors map `thread_busy`→`MUTEX_LOCKED`, `not_found`→`THREAD_NOT_FOUND`; all others,
 *   and invalid inputs, are `INTERNAL_ERROR`. No engine message text is forwarded.
 * @consumers `startAhpService` (`packages/engine/src/ahp/service.ts`);
 *   packages/engine/test/ahp/engine-runtime.test.ts.
 */
export class AhpEngineRuntime implements AhpTurnRuntime {
  constructor(private readonly chat: AhpChatPort) {}

  hasThread(threadId: string): Promise<boolean> {
    return this.chat.hasThread(threadId);
  }

  async startTurn(action: AhpSendTurnAction): Promise<string | undefined> {
    const route = routeFor(action.harnessId);
    const frame = durableFrame('thread.send', `ahp-${action.clientActionId}`, {
      threadId: action.threadId,
      prompt: action.prompt,
      presetId: 'builder',
      route,
      ...(route === 'acp' ? { harnessId: action.harnessId } : {}),
      ...(route === 'fake' ? {} : { modelId: action.modelId }),
    });
    const reply = await this.chat.handleCommand(frame);
    if (reply.type === 'thread.accepted') return reply.payload.turnId ?? undefined;
    throw rejectionFor(reply.type === 'error' ? reply.payload.code : undefined);
  }

  abortTurn(threadId: string): void {
    this.chat.requestAbortThread(threadId);
  }

  async resolveGate(
    threadId: string,
    gateId: string,
    decision: AhpApproveGateAction['decision'],
  ): Promise<void> {
    const frame = durableFrame('approval.respond', `ahp-gate-${gateId}`.slice(0, 64), {
      threadId,
      requestId: gateId,
      decision: GATE_DECISIONS[decision],
    });
    const reply = await this.chat.handleCommand(frame);
    if (reply.type === 'approval.resolved' && reply.payload.applied) return;
    if (reply.type === 'approval.resolved') throw new AhpRuntimeRejection('CONFLICT_STALE_ACTION');
    throw rejectionFor(reply.type === 'error' ? reply.payload.code : undefined);
  }

  async setChecklistItem(
    threadId: string,
    checklistItemId: string,
    completed: boolean,
    clientActionId: string,
  ): Promise<void> {
    let found: boolean;
    try {
      found = await this.chat.setLatestChecklistItem(
        threadId,
        checklistItemId,
        completed,
        `ahp-${clientActionId}`,
      );
    } catch (error) {
      throw rejectionFor((error as { code?: unknown } | null)?.code);
    }
    if (!found) throw new AhpRuntimeRejection('CONFLICT_STALE_ACTION');
  }
}

/**
 * Lifecycle bridge from `DurableChatService` to the arbitrator. `get` is late-bound because the
 * chat service is built before the AHP service. Stopped turns (aborts, failures) map to `aborted`.
 */
export function arbitratorLifecycle(get: () => ActionArbitrator | undefined): DurableChatLifecycle {
  return {
    onTurnStarted: (threadId, turnId) => get()?.observeTurnStarted(threadId, turnId),
    onTurnFinished: (threadId, turnId, status, reason) =>
      get()?.observeTurnFinished(
        threadId,
        turnId,
        status === 'completed' ? 'completed' : 'aborted',
        END_REASONS[reason],
      ),
    onApprovalPending: (threadId, requestId) => get()?.observeGateOpened(threadId, requestId),
    onApprovalSettled: (threadId, requestId, decision) =>
      get()?.observeGateSettled(threadId, requestId, decision !== 'reject_once'),
  };
}
