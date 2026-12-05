import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import type { AhpClientAction, AhpEnvelope } from '@usagii/shared';
import {
  ActionArbitrator,
  AhpRuntimeRejection,
  type AhpTurnRuntime,
} from '../../src/ahp/arbitrator';
import { AhpHost, type AhpHostScheduler, type AhpTransportSocket } from '../../src/ahp/host';
import { SequenceLedger } from '../../src/ahp/ledger';
import { runMigrations } from '../../src/db/migrations';
import { MIGRATIONS } from '../../src/db/migrations/index';

const T1 = '11111111-1111-4111-8111-111111111111';
const T2 = '22222222-2222-4222-9222-222222222222';
const UNKNOWN = '99999999-9999-4999-8999-999999999999';
let idCounter = 0;
const nextId = () => `00000000-0000-4000-8000-${String(++idCounter).padStart(12, '0')}`;

const dbs: Database[] = [];
afterEach(() => {
  while (dbs.length > 0) dbs.pop()?.close();
});

class FakeScheduler implements AhpHostScheduler {
  timers = new Map<number, () => void>();
  private next = 1;
  set(fn: () => void): number {
    const id = this.next++;
    this.timers.set(id, fn);
    return id;
  }
  clear(handle: unknown): void {
    this.timers.delete(handle as number);
  }
  tick(): void {
    const pending = [...this.timers.values()];
    this.timers.clear();
    for (const fn of pending) fn();
  }
}

class FakeSocket implements AhpTransportSocket {
  frames: unknown[] = [];
  closed = false;
  constructor(readonly id: string) {}
  send(data: string): void {
    this.frames.push(JSON.parse(data));
  }
  close(): void {
    this.closed = true;
  }
  envelopes(): AhpEnvelope[] {
    return this.frames.filter(Array.isArray).flat() as AhpEnvelope[];
  }
}

class FakeRuntime implements AhpTurnRuntime {
  calls: string[] = [];
  threads = new Set([T1, T2]);
  failStart = false;
  hasThread(threadId: string): boolean {
    return this.threads.has(threadId);
  }
  startTurn(action: { threadId: string; modelId: string }): undefined {
    if (this.failStart) throw new Error('spawn failed: token sk-live-999');
    this.calls.push(`start:${action.threadId}:${action.modelId}`);
    return undefined;
  }
  abortTurn(threadId: string): void {
    this.calls.push(`abort:${threadId}`);
  }
  resolveGate(threadId: string, gateId: string, decision: string): void {
    this.calls.push(`gate:${threadId}:${gateId}:${decision}`);
  }
  setChecklistItem(threadId: string, itemId: string, completed: boolean): void {
    this.calls.push(`check:${threadId}:${itemId}:${completed}`);
  }
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Engine-like runtime: every call except abort settles later, under test control. */
class AsyncRuntime implements AhpTurnRuntime {
  calls: string[] = [];
  starts: Deferred<string>[] = [];
  gates: Deferred<void>[] = [];
  hasThread(threadId: string): Promise<boolean> {
    return Promise.resolve(threadId !== UNKNOWN);
  }
  startTurn(action: { threadId: string }): Promise<string> {
    this.calls.push(`start:${action.threadId}`);
    const d = deferred<string>();
    this.starts.push(d);
    return d.promise;
  }
  abortTurn(threadId: string): void {
    this.calls.push(`abort:${threadId}`);
  }
  resolveGate(threadId: string, gateId: string, decision: string): Promise<void> {
    this.calls.push(`gate:${threadId}:${gateId}:${decision}`);
    const d = deferred<void>();
    this.gates.push(d);
    return d.promise;
  }
  setChecklistItem(): Promise<void> {
    return Promise.resolve();
  }
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function setup<R extends AhpTurnRuntime = FakeRuntime>(recentActionIds?: number, given?: R) {
  const runtime = (given ?? new FakeRuntime()) as R;
  const db = new Database(':memory:', { strict: true });
  dbs.push(db);
  runMigrations(db, MIGRATIONS);
  const ledger = new SequenceLedger(db, 'host-session', 4096, () => 1);
  const scheduler = new FakeScheduler();
  let host: AhpHost | undefined;
  const arbitrator = new ActionArbitrator(
    runtime,
    (drafts, options) => host?.broadcast(drafts, options),
    recentActionIds ? { recentActionIds } : {},
  );
  host = new AhpHost(ledger, arbitrator, { scheduler });
  const sockets = ['desk', 'phone'].map((id) => {
    const socket = new FakeSocket(id);
    host?.handleConnect(socket);
    host?.handleMessage(id, JSON.stringify({ clientType: 'bot', clientId: id }));
    return socket;
  });
  const send = (socketId: string, action: AhpClientAction) =>
    host?.handleMessage(socketId, JSON.stringify(action));
  return {
    host,
    arbitrator,
    runtime,
    scheduler,
    desk: sockets[0] as FakeSocket,
    phone: sockets[1] as FakeSocket,
    send,
  };
}

const sendTurn = (threadId = T1, clientActionId = nextId(), prompt = 'hello'): AhpClientAction => ({
  type: 'send_turn',
  threadId,
  clientActionId,
  prompt,
  harnessId: 'codex',
  modelId: 'org/model',
});
const approve = (
  gateId: string,
  decision: 'allow' | 'deny' | 'allow_for_session',
  threadId = T1,
  clientActionId = nextId(),
): AhpClientAction => ({ type: 'approve_gate', threadId, gateId, decision, clientActionId });
const abort = (threadId = T1, clientActionId = nextId()): AhpClientAction => ({
  type: 'abort_turn',
  threadId,
  clientActionId,
});

/** Compact view: [payload summary, ack summary]. */
function view(frames: readonly AhpEnvelope[]): string[] {
  return frames.map((f) => {
    const p = f.payload;
    const body =
      p.kind === 'turn.status'
        ? `turn:${p.status}`
        : p.kind === 'gate.status'
          ? `gate:${p.gateId}:${p.status}`
          : p.kind === 'checklist.status'
            ? `check:${p.checklistItemId}:${p.completed}`
            : p.kind;
    const ack = f.ack ? (f.ack.status === 'ok' ? ' ack:ok' : ` ack:${f.ack.errorCode}`) : '';
    return `${f.threadId === T1 ? 'T1' : 'T2'} ${body}${ack}`;
  });
}

describe('ActionArbitrator turn mutex', () => {
  test('one generating turn per thread; other threads run concurrently; finishing releases it', () => {
    const { arbitrator, runtime, scheduler, desk, phone, send } = setup();
    send('desk', sendTurn(T1));
    send('phone', sendTurn(T1));
    send('phone', sendTurn(T2));
    expect(arbitrator.isTurnActive(T1)).toBe(true);
    arbitrator.finishTurn(T1);
    send('desk', sendTurn(T1));
    scheduler.tick();
    expect(view(desk.envelopes())).toEqual([
      'T1 turn:started ack:ok',
      'T1 action.result ack:MUTEX_LOCKED',
      'T2 turn:started ack:ok',
      'T1 turn:completed',
      'T1 turn:started ack:ok',
    ]);
    expect(phone.envelopes()).toEqual(desk.envelopes());
    expect(runtime.calls).toEqual([
      `start:${T1}:org/model`,
      `start:${T2}:org/model`,
      `start:${T1}:org/model`,
    ]);
  });

  test('a runtime failure leaves the thread unlocked and leaks nothing', () => {
    const { runtime, scheduler, desk, send } = setup();
    runtime.failStart = true;
    send('desk', sendTurn(T1));
    runtime.failStart = false;
    send('desk', sendTurn(T1));
    scheduler.tick();
    expect(view(desk.envelopes())).toEqual([
      'T1 action.result ack:INTERNAL_ERROR',
      'T1 turn:started ack:ok',
    ]);
    expect(JSON.stringify(desk.frames)).not.toContain('sk-live');
  });

  test('prompts never reach the event bus', () => {
    const { scheduler, desk, send } = setup();
    send('desk', sendTurn(T1, nextId(), 'my password is hunter2-sk-secret'));
    scheduler.tick();
    expect(JSON.stringify(desk.frames)).not.toContain('hunter2');
  });

  test('unknown threads are rejected before any runtime call; abort stays a synchronous no-op', () => {
    const { runtime, scheduler, desk, send } = setup();
    send('desk', sendTurn(UNKNOWN));
    send('desk', abort(UNKNOWN));
    scheduler.tick();
    expect(desk.envelopes().map((f) => f.ack)).toMatchObject([
      { status: 'rejected', errorCode: 'THREAD_NOT_FOUND' },
      { status: 'ok' },
    ]);
    expect(runtime.calls).toEqual([]);
  });

  test('a resent clientActionId is stale; the replay window is bounded', () => {
    const { runtime, scheduler, desk, arbitrator, send } = setup(2);
    const id = nextId();
    send('desk', sendTurn(T1, id));
    send('phone', sendTurn(T1, id));
    arbitrator.finishTurn(T1);
    send('desk', sendTurn(T2));
    send('desk', abort(T2));
    send('desk', sendTurn(T1, id)); // evicted from the 2-entry window: treated as new
    scheduler.tick();
    expect(view(desk.envelopes())).toEqual([
      'T1 turn:started ack:ok',
      'T1 action.result ack:CONFLICT_STALE_ACTION',
      'T1 turn:completed',
      'T2 turn:started ack:ok',
      'T2 turn:aborted ack:ok',
      'T1 turn:started ack:ok',
    ]);
    expect(runtime.calls.filter((c) => c.startsWith('start'))).toHaveLength(3);
  });
});

describe('ActionArbitrator gates', () => {
  test('concurrent approvals for one gate yield exactly one resolution and one stale rejection', () => {
    const { arbitrator, runtime, scheduler, desk, phone, send } = setup();
    send('desk', sendTurn(T1));
    arbitrator.openGate(T1, 'gate-1');
    const deskAction = approve('gate-1', 'allow_for_session');
    const phoneAction = approve('gate-1', 'deny');
    send('desk', deskAction);
    send('phone', phoneAction);
    scheduler.tick();
    expect(view(phone.envelopes())).toEqual([
      'T1 turn:started ack:ok',
      'T1 gate:gate-1:pending',
      'T1 gate:gate-1:approved ack:ok',
      'T1 action.result ack:CONFLICT_STALE_ACTION',
    ]);
    const frames = desk.envelopes();
    expect(frames[2]?.ack?.clientActionId).toBe(deskAction.clientActionId);
    expect(frames[3]?.ack?.clientActionId).toBe(phoneAction.clientActionId);
    expect(runtime.calls.filter((c) => c.startsWith('gate'))).toEqual([
      `gate:${T1}:gate-1:allow_for_session`,
    ]);
  });

  test('deny resolves as denied; unknown or wrong-thread gates are stale', () => {
    const { arbitrator, scheduler, desk, send } = setup();
    send('desk', sendTurn(T1));
    send('desk', sendTurn(T2));
    arbitrator.openGate(T1, 'g-a');
    send('desk', approve('g-a', 'allow', T2));
    send('desk', approve('nope', 'allow'));
    send('desk', approve('g-a', 'deny'));
    scheduler.tick();
    expect(view(desk.envelopes()).slice(2)).toEqual([
      'T1 gate:g-a:pending',
      'T2 action.result ack:CONFLICT_STALE_ACTION',
      'T1 action.result ack:CONFLICT_STALE_ACTION',
      'T1 gate:g-a:denied ack:ok',
    ]);
  });

  test('ending or aborting a turn auto-denies its pending gates so late approvals go stale', () => {
    const { arbitrator, runtime, scheduler, desk, send } = setup();
    send('desk', sendTurn(T1));
    arbitrator.openGate(T1, 'g-1');
    arbitrator.openGate(T1, 'g-2');
    send('phone', abort(T1));
    send('desk', approve('g-1', 'allow'));
    send('desk', sendTurn(T1));
    arbitrator.openGate(T1, 'g-3');
    arbitrator.finishTurn(T1, 'completed');
    send('desk', approve('g-3', 'allow'));
    scheduler.tick();
    expect(view(desk.envelopes())).toEqual([
      'T1 turn:started ack:ok',
      'T1 gate:g-1:pending',
      'T1 gate:g-2:pending',
      'T1 gate:g-1:denied',
      'T1 gate:g-2:denied',
      'T1 turn:aborted ack:ok',
      'T1 action.result ack:CONFLICT_STALE_ACTION',
      'T1 turn:started ack:ok',
      'T1 gate:g-3:pending',
      'T1 gate:g-3:denied',
      'T1 turn:completed',
      'T1 action.result ack:CONFLICT_STALE_ACTION',
    ]);
    expect(runtime.calls.filter((c) => c.startsWith('gate'))).toEqual([]);
  });

  test('openGate requires an active turn and a fresh gate id', () => {
    const { arbitrator, send } = setup();
    expect(() => arbitrator.openGate(T1, 'g')).toThrow();
    send('desk', sendTurn(T1));
    arbitrator.openGate(T1, 'g');
    expect(() => arbitrator.openGate(T1, 'g')).toThrow();
    expect(() => arbitrator.openGate(T1, '')).toThrow();
  });
});

describe('ActionArbitrator abort and checklist', () => {
  test('abort runs the runtime kill synchronously and reaches every client within the 250 ms SLA', () => {
    const { runtime, scheduler, desk, phone, send } = setup();
    send('desk', sendTurn(T1));
    const start = performance.now();
    send('phone', abort(T1));
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(250);
    expect(runtime.calls).toEqual([`start:${T1}:org/model`, `abort:${T1}`]);
    for (const socket of [desk, phone]) {
      expect(view(socket.envelopes())).toEqual([
        'T1 turn:started ack:ok',
        'T1 turn:aborted ack:ok',
      ]);
    }
    expect(scheduler.timers.size).toBe(0);
  });

  test('aborting an idle thread is an idempotent no-op ACK', () => {
    const { runtime, desk, send } = setup();
    send('desk', abort(T1));
    expect(view(desk.envelopes())).toEqual(['T1 action.result ack:ok']);
    expect(runtime.calls).toEqual([]);
  });

  test('checklist toggles are last-write-wins and broadcast in order', () => {
    const { runtime, scheduler, desk, send } = setup();
    const toggle = (completed: boolean): AhpClientAction => ({
      type: 'toggle_checklist',
      threadId: T1,
      checklistItemId: 'item-1',
      clientActionId: nextId(),
      completed,
    });
    send('desk', toggle(true));
    send('phone', toggle(false));
    scheduler.tick();
    expect(view(desk.envelopes())).toEqual([
      'T1 check:item-1:true ack:ok',
      'T1 check:item-1:false ack:ok',
    ]);
    expect(runtime.calls).toEqual([`check:${T1}:item-1:true`, `check:${T1}:item-1:false`]);
  });

  test('finishTurn on an idle thread is a no-op', () => {
    const { arbitrator, scheduler, desk } = setup();
    arbitrator.finishTurn(T1);
    scheduler.tick();
    expect(desk.envelopes()).toEqual([]);
  });
});

describe('ActionArbitrator with an asynchronous engine runtime', () => {
  test('the turn claim is taken before awaiting; an abort during the start lands right after it', async () => {
    const { runtime, scheduler, desk, send } = setup(undefined, new AsyncRuntime());
    send('desk', sendTurn(T1));
    send('phone', sendTurn(T1)); // claim already held
    const start = performance.now();
    send('phone', abort(T1)); // decided synchronously, urgent
    expect(performance.now() - start).toBeLessThan(250);
    expect(view(desk.envelopes())).toEqual([
      'T1 action.result ack:MUTEX_LOCKED',
      'T1 action.result ack:ok',
    ]);
    await settle();
    runtime.starts[0]?.resolve('turn-a');
    await settle();
    scheduler.tick();
    expect(view(desk.envelopes()).slice(2)).toEqual(['T1 turn:started', 'T1 turn:aborted ack:ok']);
    expect(runtime.calls).toEqual([`start:${T1}`, `abort:${T1}`]);
  });

  test('engine rejections map to AHP codes and a racing v1 turn is still mirrored', async () => {
    const { arbitrator, runtime, scheduler, desk, send } = setup(undefined, new AsyncRuntime());
    send('desk', sendTurn(T1));
    await settle();
    arbitrator.observeTurnStarted(T1, 'turn-v1'); // v1 client won the race
    runtime.starts[0]?.reject(new AhpRuntimeRejection('MUTEX_LOCKED'));
    await settle();
    scheduler.tick();
    expect(view(desk.envelopes())).toEqual([
      'T1 turn:started',
      'T1 action.result ack:MUTEX_LOCKED',
    ]);
    expect(arbitrator.isTurnActive(T1)).toBe(true);
    send('desk', sendTurn(T2));
    await settle();
    runtime.starts[1]?.reject(new Error('worker crashed: secret sk-live-1'));
    await settle();
    scheduler.tick();
    expect(view(desk.envelopes()).at(-1)).toBe('T2 action.result ack:INTERNAL_ERROR');
    expect(arbitrator.isTurnActive(T2)).toBe(false);
    expect(JSON.stringify(desk.frames)).not.toContain('sk-live');
  });

  test('an external resolution during an in-flight approval wins; the AHP approval goes stale', async () => {
    const { arbitrator, runtime, scheduler, desk, send } = setup(undefined, new AsyncRuntime());
    arbitrator.observeTurnStarted(T1, 'turn-a');
    arbitrator.observeGateOpened(T1, 'apr-1');
    send('desk', approve('apr-1', 'allow'));
    arbitrator.observeGateSettled(T1, 'apr-1', false); // timed out in the engine
    runtime.gates[0]?.reject(new AhpRuntimeRejection('CONFLICT_STALE_ACTION'));
    await settle();
    scheduler.tick();
    expect(view(desk.envelopes())).toEqual([
      'T1 turn:started',
      'T1 gate:apr-1:pending',
      'T1 gate:apr-1:denied',
      'T1 action.result ack:CONFLICT_STALE_ACTION',
    ]);
  });

  test('a successful AHP approval is reported once even though the engine echoes the settlement', async () => {
    const { arbitrator, runtime, scheduler, desk, send } = setup(undefined, new AsyncRuntime());
    arbitrator.observeTurnStarted(T1, 'turn-a');
    arbitrator.observeGateOpened(T1, 'apr-1');
    send('desk', approve('apr-1', 'allow_for_session'));
    arbitrator.observeGateSettled(T1, 'apr-1', true);
    runtime.gates[0]?.resolve();
    await settle();
    scheduler.tick();
    expect(view(desk.envelopes())).toEqual([
      'T1 turn:started',
      'T1 gate:apr-1:pending',
      'T1 gate:apr-1:approved ack:ok',
    ]);
  });
});

describe('ActionArbitrator lifecycle mirrors', () => {
  test('v1 turns hold the mutex; only the tracked turn id releases it', () => {
    const { arbitrator, scheduler, desk, send } = setup();
    arbitrator.observeTurnStarted(T1, 'turn-a');
    arbitrator.observeTurnStarted(T1, 'turn-a'); // duplicate start is ignored
    send('desk', sendTurn(T1));
    arbitrator.observeTurnFinished(T1, 'turn-old', 'completed');
    send('desk', sendTurn(T1));
    arbitrator.observeTurnFinished(T1, 'turn-a', 'completed');
    send('desk', sendTurn(T1));
    scheduler.tick();
    expect(view(desk.envelopes())).toEqual([
      'T1 turn:started',
      'T1 action.result ack:MUTEX_LOCKED',
      'T1 action.result ack:MUTEX_LOCKED',
      'T1 turn:completed',
      'T1 turn:started ack:ok',
    ]);
  });

  test('engine approvals open and settle gates; settled or unknown gates ignore duplicates', () => {
    const { arbitrator, scheduler, desk, send } = setup();
    arbitrator.observeGateOpened(T1, 'apr-x'); // no tracked turn: ignored
    arbitrator.observeTurnStarted(T1, 'turn-a');
    arbitrator.observeGateOpened(T1, 'apr-1');
    arbitrator.observeGateOpened(T1, 'apr-1');
    arbitrator.observeGateSettled(T1, 'apr-1', true);
    arbitrator.observeGateSettled(T1, 'apr-1', false);
    send('desk', approve('apr-1', 'deny'));
    arbitrator.observeTurnFinished(T1, 'turn-a', 'aborted');
    scheduler.tick();
    expect(view(desk.envelopes())).toEqual([
      'T1 turn:started',
      'T1 gate:apr-1:pending',
      'T1 gate:apr-1:approved',
      'T1 action.result ack:CONFLICT_STALE_ACTION',
      'T1 turn:aborted',
    ]);
  });
});
