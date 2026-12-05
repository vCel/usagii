import { describe, expect, test } from 'bun:test';
import type { AhpEnvelope } from '@usagii/shared';
import {
  AHP_FRAMES_EVENT,
  AHP_STATUS_EVENT,
  AHP_TICK_MS,
  type AhpClientPort,
  ahpThreadView,
  createAhpClient,
} from '../src/lib/ahp-client';

const T1 = '11111111-1111-4111-8111-111111111111';
const T2 = '22222222-2222-4222-9222-222222222222';
const TURN = '33333333-3333-4333-a333-333333333333';
let idCounter = 0;
const nextId = () => `00000000-0000-4000-8000-${String(++idCounter).padStart(12, '0')}`;

/** Manual timers: nothing runs until `run(ms)` is called. */
function manualTimers() {
  let now = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  let next = 1;
  return {
    setTimer: (fn: () => void, ms: number) => {
      const id = next++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimer: (handle: unknown) => {
      timers.delete(handle as number);
    },
    delays: () => [...timers.values()].map((t) => t.at - now),
    run(ms: number) {
      now += ms;
      for (const [id, t] of [...timers.entries()].sort((a, b) => a[1].at - b[1].at)) {
        if (t.at <= now && timers.has(id)) {
          timers.delete(id);
          t.fn();
        }
      }
    },
  };
}

function fakePort(options: { failSend?: () => boolean; failConnect?: () => boolean } = {}) {
  const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
  const handlers = new Map<string, (payload: unknown) => void>();
  const port: AhpClientPort = {
    async invoke(cmd, args) {
      calls.push({ cmd, args });
      if (cmd === 'ahp_connect' && options.failConnect?.()) throw new Error('ahp_io');
      if (cmd === 'ahp_send' && options.failSend?.()) throw new Error('ahp_not_connected');
      return true;
    },
    async listen(event, handler) {
      handlers.set(event, handler);
      return () => handlers.delete(event);
    },
  };
  const sent = () =>
    calls
      .filter((c) => c.cmd === 'ahp_send')
      .map((c) => JSON.parse(String(c.args?.line)) as Record<string, unknown>);
  return {
    port,
    calls,
    sent,
    frame: (value: unknown) => handlers.get(AHP_FRAMES_EVENT)?.(JSON.stringify(value)),
    rawFrame: (value: unknown) => handlers.get(AHP_FRAMES_EVENT)?.(value),
    status: (connected: boolean) => handlers.get(AHP_STATUS_EVENT)?.(connected),
    listening: () => handlers.size,
  };
}

const handshake = (extra: Record<string, unknown> = {}) => ({
  connectionId: 'ahp-1',
  currentServerSeq: '0',
  oldestRetainedSeq: '0',
  needsFullReload: false,
  ...extra,
});

const env = (
  serverSeq: string,
  payload: AhpEnvelope['payload'],
  extra: Partial<AhpEnvelope> = {},
) => ({
  serverSeq,
  threadId: T1,
  timestamp: 1,
  payload,
  ...extra,
});

async function connected() {
  const timers = manualTimers();
  const fake = fakePort();
  const client = createAhpClient(fake.port, { ...timers, uuid: nextId });
  await client.connect();
  fake.frame(handshake());
  return { client, fake, timers };
}

describe('createAhpClient connection', () => {
  test('connects fresh through the relay and handshakes with its cursor', async () => {
    const timers = manualTimers();
    const fake = fakePort();
    const client = createAhpClient(fake.port, { ...timers, uuid: nextId });
    expect(client.state.status).toBe('idle');
    await client.connect();
    expect(fake.calls.map((c) => c.cmd)).toEqual(['ahp_disconnect', 'ahp_connect', 'ahp_send']);
    expect(fake.sent()).toEqual([
      { clientType: 'tauri-desktop', clientId: 'window-primary', lastServerSeq: '0' },
    ]);
    expect(client.state.status).toBe('replaying');
    expect(client.isLive()).toBe(false);
    fake.frame(handshake());
    expect(client.state.status).toBe('connected');
    expect(client.state.connectionId).toBe('ahp-1');
    expect(client.isLive()).toBe(true);
  });

  test('a dropped link reconnects with backoff and replays from the last applied sequence', async () => {
    const { client, fake, timers } = await connected();
    fake.frame([env('7', { kind: 'turn.status', status: 'started' })]);
    timers.run(AHP_TICK_MS);
    fake.status(false);
    expect(client.state.status).toBe('disconnected');
    expect(timers.delays()).toEqual([500]);
    timers.run(500);
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(fake.sent().at(-1)).toMatchObject({ lastServerSeq: '7' });
  });

  test('failed connects back off exponentially up to the cap; disconnect stops retrying', async () => {
    const timers = manualTimers();
    const fake = fakePort({ failConnect: () => true });
    const client = createAhpClient(fake.port, { ...timers, reconnectMaxMs: 2_000 });
    await client.connect();
    const delays: number[] = [];
    for (let i = 0; i < 4; i++) {
      delays.push(...timers.delays());
      timers.run(timers.delays()[0] ?? 0);
      for (let k = 0; k < 6; k++) await Promise.resolve();
    }
    expect(delays).toEqual([500, 1000, 2000, 2000]);
    await client.disconnect();
    expect(client.state.status).toBe('idle');
    expect(timers.delays()).toEqual([]);
  });

  test('needsFullReload notifies subscribers and jumps the cursor to the host head', async () => {
    const timers = manualTimers();
    const fake = fakePort();
    const client = createAhpClient(fake.port, { ...timers });
    let reloads = 0;
    client.subscribe({ fullReload: () => reloads++ });
    await client.connect();
    fake.frame(
      handshake({ currentServerSeq: '9000', oldestRetainedSeq: '4905', needsFullReload: true }),
    );
    expect(reloads).toBe(1);
    expect(client.state.lastServerSeq).toBe('9000');
    expect(client.state.status).toBe('connected');
  });
});

describe('createAhpClient frames', () => {
  test('frames apply in one batched 16 ms tick, in order, and the cursor never moves back', async () => {
    const { client, fake, timers } = await connected();
    const seen: string[][] = [];
    client.subscribe({ envelopes: (envs) => seen.push(envs.map((e) => e.serverSeq)) });
    fake.frame([env('1', { kind: 'turn.status', status: 'started', turnId: TURN })]);
    fake.frame([
      env('2', { kind: 'gate.status', gateId: 'apr-1', status: 'pending' }),
      env(
        '3',
        { kind: 'checklist.status', checklistItemId: 'c1', completed: true },
        { threadId: T2 },
      ),
    ]);
    expect(client.state.lastServerSeq).toBe('0');
    timers.run(AHP_TICK_MS);
    expect(seen).toEqual([['1', '2', '3']]);
    expect(client.state.lastServerSeq).toBe('3');
    expect(ahpThreadView(client.state, T1)).toEqual({
      turn: { status: 'started', turnId: TURN },
      gates: { 'apr-1': 'pending' },
      checklist: {},
    });
    expect(ahpThreadView(client.state, T2).checklist).toEqual({ c1: true });
    expect(ahpThreadView(client.state, null)).toEqual({ gates: {}, checklist: {} });

    fake.frame([env('2', { kind: 'turn.status', status: 'aborted', endReason: 'error' })]);
    timers.run(AHP_TICK_MS);
    expect(client.state.lastServerSeq).toBe('3');
    expect(ahpThreadView(client.state, T1).turn).toEqual({ status: 'aborted', endReason: 'error' });
  });

  test('invalid, secret-bearing or non-string frames are dropped', async () => {
    const { client, fake, timers } = await connected();
    fake.frame([
      env('1', { kind: 'turn.status', status: 'started' }),
      { ...env('2', { kind: 'turn.status', status: 'started' }), apiKey: 'sk-live' },
      env('3', { kind: 'raw', text: 'x' } as never),
    ]);
    fake.rawFrame(42);
    fake.rawFrame('{not json');
    fake.frame({ unexpected: true });
    timers.run(AHP_TICK_MS);
    expect(client.state.lastServerSeq).toBe('1');
  });
});

describe('createAhpClient dispatch', () => {
  test('ok ACK settles without rollback; the action carries a fresh clientActionId', async () => {
    const { client, fake, timers } = await connected();
    let applied = 0;
    let rolledBack = 0;
    const result = client.dispatch(
      { type: 'abort_turn', threadId: T1 },
      { apply: () => applied++, rollback: () => rolledBack++ },
    );
    await Promise.resolve();
    const action = fake.sent().at(-1) as { clientActionId: string; type: string };
    expect(action.type).toBe('abort_turn');
    expect(applied).toBe(1);
    expect(client.state.pendingCount).toBe(1);
    fake.frame([
      env(
        '1',
        { kind: 'turn.status', status: 'aborted', endReason: 'user_abort' },
        {
          ack: { status: 'ok', clientActionId: action.clientActionId },
        },
      ),
    ]);
    timers.run(AHP_TICK_MS);
    expect(await result).toEqual({ status: 'ok' });
    expect(rolledBack).toBe(0);
    expect(client.state.pendingCount).toBe(0);
  });

  test('a rejected ACK rolls back and reports the closed code', async () => {
    const { client, fake, timers } = await connected();
    let rolledBack = 0;
    const result = client.dispatch(
      { type: 'approve_gate', threadId: T1, gateId: 'apr-1', decision: 'allow' },
      { rollback: () => rolledBack++ },
    );
    await Promise.resolve();
    const { clientActionId } = fake.sent().at(-1) as { clientActionId: string };
    fake.frame([
      env(
        '1',
        { kind: 'action.result' },
        {
          ack: { status: 'rejected', clientActionId, errorCode: 'CONFLICT_STALE_ACTION' },
        },
      ),
    ]);
    timers.run(AHP_TICK_MS);
    expect(await result).toEqual({ status: 'rejected', errorCode: 'CONFLICT_STALE_ACTION' });
    expect(rolledBack).toBe(1);
  });

  test('no ACK within the watchdog rolls back with a timeout', async () => {
    const { client, timers } = await connected();
    let rolledBack = 0;
    const result = client.dispatch(
      { type: 'abort_turn', threadId: T1 },
      { rollback: () => rolledBack++ },
    );
    await Promise.resolve();
    timers.run(5_000);
    expect(await result).toEqual({ status: 'timeout' });
    expect(rolledBack).toBe(1);
  });

  test('not live, invalid input, or a failed send never leave an optimistic write behind', async () => {
    const timers = manualTimers();
    let failSend = false;
    const fake = fakePort({ failSend: () => failSend });
    const client = createAhpClient(fake.port, { ...timers, uuid: nextId });
    let applied = 0;
    let rolledBack = 0;
    const hooks = { apply: () => applied++, rollback: () => rolledBack++ };
    expect(await client.dispatch({ type: 'abort_turn', threadId: T1 }, hooks)).toEqual({
      status: 'not_connected',
    });
    await client.connect();
    fake.frame(handshake());
    expect(await client.dispatch({ type: 'abort_turn', threadId: 'not-a-uuid' }, hooks)).toEqual({
      status: 'invalid',
    });
    expect(applied).toBe(0);
    failSend = true;
    expect(await client.dispatch({ type: 'abort_turn', threadId: T1 }, hooks)).toEqual({
      status: 'not_connected',
    });
    expect([applied, rolledBack]).toEqual([1, 1]);
    expect(client.state.pendingCount).toBe(0);
  });

  test('dispose settles pending actions, stops listening and ignores later frames', async () => {
    const { client, fake, timers } = await connected();
    const result = client.dispatch({ type: 'abort_turn', threadId: T1 });
    await Promise.resolve();
    client.dispose();
    expect(await result).toEqual({ status: 'not_connected' });
    expect(fake.listening()).toBe(0);
    fake.frame([env('5', { kind: 'turn.status', status: 'started' })]);
    timers.run(AHP_TICK_MS);
    expect(client.state.lastServerSeq).toBe('0');
  });
});
