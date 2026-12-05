import { describe, expect, test } from 'bun:test';
import type { AhpSendTurnAction, Message } from '@usagii/shared';
import { ApprovalPolicyEngine } from '../../src/acp/approvals';
import { AhpRuntimeRejection } from '../../src/ahp/arbitrator';
import {
  type AhpChatPort,
  AhpEngineRuntime,
  arbitratorLifecycle,
} from '../../src/ahp/engine-runtime';
import type { DurableInboundMessage } from '../../src/turns/durable-chat';

const T1 = '11111111-1111-4111-8111-111111111111';
const TURN = '22222222-2222-4222-9222-222222222222';
const ACTION = '33333333-3333-4333-a333-333333333333';

class FakeChat implements AhpChatPort {
  commands: DurableInboundMessage[] = [];
  aborts: string[] = [];
  reply: Message = {
    v: 1,
    id: 'x',
    type: 'thread.accepted',
    payload: { threadId: T1, turnId: TURN, firstSeq: '1', lastSeq: '2' },
  } as Message;
  checklistResult: boolean | Error = true;
  async hasThread(threadId: string) {
    return threadId === T1;
  }
  async handleCommand(msg: DurableInboundMessage) {
    this.commands.push(msg);
    return this.reply;
  }
  requestAbortThread(threadId: string) {
    this.aborts.push(threadId);
    return true;
  }
  async setLatestChecklistItem() {
    if (this.checklistResult instanceof Error) throw this.checklistResult;
    return this.checklistResult;
  }
}

const send = (harnessId: string, modelId = 'org/model'): AhpSendTurnAction => ({
  type: 'send_turn',
  threadId: T1,
  clientActionId: ACTION,
  prompt: 'hello',
  harnessId,
  modelId,
});

const errorReply = (code: string): Message =>
  ({
    v: 1,
    id: 'x',
    type: 'error',
    payload: { code, message: 'engine detail sk-live' },
  }) as Message;

async function rejection(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AhpRuntimeRejection);
    expect((error as Error).message).not.toContain('sk-live');
    return (error as AhpRuntimeRejection).errorCode;
  }
  throw new Error('expected a rejection');
}

describe('AhpEngineRuntime', () => {
  test('send_turn becomes a validated, idempotent thread.send on the right route', async () => {
    const chat = new FakeChat();
    const runtime = new AhpEngineRuntime(chat);
    expect(await runtime.startTurn(send('opencode'))).toBe(TURN);
    await runtime.startTurn(send('openrouter', 'anthropic/claude'));
    await runtime.startTurn(send('fake'));
    expect(chat.commands.map((c): unknown[] => [c.id, c.type, c.payload])).toEqual([
      [
        `ahp-${ACTION}`,
        'thread.send',
        {
          threadId: T1,
          prompt: 'hello',
          presetId: 'builder',
          route: 'acp',
          harnessId: 'opencode',
          modelId: 'org/model',
        },
      ],
      [
        `ahp-${ACTION}`,
        'thread.send',
        {
          threadId: T1,
          prompt: 'hello',
          presetId: 'builder',
          // No direct route: 'openrouter' is just an (uninstalled) ACP harness id.
          route: 'acp',
          harnessId: 'openrouter',
          modelId: 'anthropic/claude',
        },
      ],
      [
        `ahp-${ACTION}`,
        'thread.send',
        { threadId: T1, prompt: 'hello', presetId: 'builder', route: 'fake' },
      ],
    ]);
  });

  test('engine errors and invalid inputs map to closed AHP codes without detail', async () => {
    const chat = new FakeChat();
    const runtime = new AhpEngineRuntime(chat);
    chat.reply = errorReply('thread_busy');
    expect(await rejection(runtime.startTurn(send('opencode')))).toBe('MUTEX_LOCKED');
    chat.reply = errorReply('not_found');
    expect(await rejection(runtime.startTurn(send('opencode')))).toBe('THREAD_NOT_FOUND');
    chat.reply = errorReply('adapter_exploded');
    expect(await rejection(runtime.startTurn(send('opencode')))).toBe('INTERNAL_ERROR');
    const before = chat.commands.length;
    expect(await rejection(runtime.startTurn(send('bad harness!')))).toBe('INTERNAL_ERROR');
    expect(chat.commands).toHaveLength(before);
  });

  test('gate decisions map to engine approvals; an unapplied response is stale', async () => {
    const chat = new FakeChat();
    const runtime = new AhpEngineRuntime(chat);
    const resolved = (applied: boolean) =>
      ({
        v: 1,
        id: 'x',
        type: 'approval.resolved',
        payload: { threadId: T1, requestId: 'apr-1', decision: 'allow_once', applied },
      }) as Message;
    chat.reply = resolved(true);
    await runtime.resolveGate(T1, 'apr-1', 'allow');
    await runtime.resolveGate(T1, 'apr-1', 'deny');
    await runtime.resolveGate(T1, 'apr-1', 'allow_for_session');
    expect(chat.commands.map((c) => (c.payload as { decision: string }).decision)).toEqual([
      'allow_once',
      'reject_once',
      'allow_tool_in_thread',
    ]);
    chat.reply = resolved(false);
    expect(await rejection(runtime.resolveGate(T1, 'apr-1', 'allow'))).toBe(
      'CONFLICT_STALE_ACTION',
    );
  });

  test('abort is synchronous and checklist misses are stale', async () => {
    const chat = new FakeChat();
    const runtime = new AhpEngineRuntime(chat);
    runtime.abortTurn(T1);
    expect(chat.aborts).toEqual([T1]);
    await runtime.setChecklistItem(T1, 'item-1', true, ACTION);
    chat.checklistResult = false;
    expect(await rejection(runtime.setChecklistItem(T1, 'x', true, ACTION))).toBe(
      'CONFLICT_STALE_ACTION',
    );
    chat.checklistResult = Object.assign(new Error('gone'), { code: 'not_found' });
    expect(await rejection(runtime.setChecklistItem(T1, 'x', true, ACTION))).toBe(
      'THREAD_NOT_FOUND',
    );
    expect(await runtime.hasThread(T1)).toBe(true);
  });
});

describe('approval observer and lifecycle bridge', () => {
  test('only interactive approvals reach the observer, each settlement once', async () => {
    const seen: string[] = [];
    const observer = {
      onPending: (r: { requestId: string }) => seen.push(`pending:${r.requestId}`),
      onSettled: (r: { requestId: string }, res: { decision: string }) =>
        seen.push(`settled:${r.requestId}:${res.decision}`),
    };
    const input = {
      threadId: T1,
      turnId: TURN,
      sessionId: 's',
      toolCallId: 't',
      toolKey: 'k',
      title: 'x',
      toolKind: 'edit',
    };
    await new ApprovalPolicyEngine({ defaultMode: 'allow', observer }).requestApproval(input);
    const ask = new ApprovalPolicyEngine({
      defaultMode: 'ask',
      observer: {
        ...observer,
        onPending: (r) => {
          observer.onPending(r);
          throw new Error('observer bug');
        },
      },
    });
    const pending = ask.requestApproval({ ...input, requestId: 'apr-1' });
    expect(ask.resolveRequest('apr-1', 'allow_once').ok).toBe(true);
    expect(ask.resolveRequest('apr-1', 'reject_once').ok).toBe(false);
    expect((await pending).decision).toBe('allow_once');
    expect(seen).toEqual(['pending:apr-1', 'settled:apr-1:allow_once']);
  });

  test('the bridge maps engine lifecycle to arbitrator mirrors and tolerates a missing arbitrator', () => {
    const calls: string[] = [];
    const fake = {
      observeTurnStarted: (_t: string, id: string) => calls.push(`start:${id}`),
      observeTurnFinished: (_t: string, id: string, s: string, reason?: string) =>
        calls.push(`finish:${id}:${s}:${reason}`),
      observeGateOpened: (_t: string, g: string) => calls.push(`open:${g}`),
      observeGateSettled: (_t: string, g: string, ok: boolean) => calls.push(`settle:${g}:${ok}`),
    };
    let target: typeof fake | undefined;
    const bridge = arbitratorLifecycle(() => target as never);
    bridge.onTurnStarted?.(T1, 'a');
    target = fake;
    bridge.onTurnStarted?.(T1, 'b');
    bridge.onTurnFinished?.(T1, 'b', 'stopped', 'requested');
    bridge.onTurnFinished?.(T1, 'c', 'completed', 'completed');
    bridge.onTurnFinished?.(T1, 'd', 'stopped', 'adapter_failed');
    bridge.onTurnFinished?.(T1, 'e', 'stopped', 'interrupted');
    bridge.onApprovalPending?.(T1, 'apr-1');
    bridge.onApprovalSettled?.(T1, 'apr-1', 'reject_once');
    bridge.onApprovalSettled?.(T1, 'apr-2', 'allow_tool_in_thread');
    expect(calls).toEqual([
      'start:b',
      'finish:b:aborted:user_abort',
      'finish:c:completed:completed',
      'finish:d:aborted:error',
      'finish:e:aborted:interrupted',
      'open:apr-1',
      'settle:apr-1:false',
      'settle:apr-2:true',
    ]);
  });
});
