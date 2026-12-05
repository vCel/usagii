import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import type { AhpClientAction, AhpEnvelope, AhpHandshakeResponse } from '@usagii/shared';
import {
  type AhpActionHandler,
  type AhpActionOutcome,
  AhpHost,
  type AhpHostScheduler,
  type AhpTransportSocket,
} from '../../src/ahp/host';
import { type AhpEventDraft, SequenceLedger } from '../../src/ahp/ledger';
import { runMigrations } from '../../src/db/migrations';
import { MIGRATIONS } from '../../src/db/migrations/index';

const T1 = '11111111-1111-4111-8111-111111111111';
const A1 = '33333333-3333-4333-a333-333333333333';
const A2 = '44444444-4444-4444-b444-444444444444';

const dbs: Database[] = [];
afterEach(() => {
  while (dbs.length > 0) dbs.pop()?.close();
});

class FakeScheduler implements AhpHostScheduler {
  timers = new Map<number, () => void>();
  delays: number[] = [];
  private next = 1;
  set(fn: () => void, ms: number): number {
    const id = this.next++;
    this.timers.set(id, fn);
    this.delays.push(ms);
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
  failSends = false;
  constructor(readonly id: string) {}
  send(data: string): void {
    if (this.failSends) throw new Error('socket write failed');
    this.frames.push(JSON.parse(data));
  }
  close(): void {
    this.closed = true;
  }
  envelopes(): AhpEnvelope[] {
    return this.frames.filter(Array.isArray).flat() as AhpEnvelope[];
  }
  handshake(): AhpHandshakeResponse | undefined {
    return this.frames.find((f) => !Array.isArray(f)) as AhpHandshakeResponse | undefined;
  }
}

const turn = (status: 'started' | 'aborted' | 'completed'): AhpEventDraft => ({
  threadId: T1,
  payload: { kind: 'turn.status', status },
});

function setup(options: { capacity?: number; handler?: AhpActionHandler } = {}): {
  host: AhpHost;
  ledger: SequenceLedger;
  scheduler: FakeScheduler;
} {
  const db = new Database(':memory:', { strict: true });
  dbs.push(db);
  runMigrations(db, MIGRATIONS);
  const ledger = new SequenceLedger(db, 'host-session', options.capacity ?? 4096, () => 1);
  const scheduler = new FakeScheduler();
  const handler: AhpActionHandler = options.handler ?? {
    handle: () => ({ status: 'ok', events: [] }),
  };
  return { host: new AhpHost(ledger, handler, { scheduler }), ledger, scheduler };
}

function connect(host: AhpHost, id: string, lastServerSeq?: string): FakeSocket {
  const socket = new FakeSocket(id);
  host.handleConnect(socket);
  host.handleMessage(
    id,
    JSON.stringify({
      clientType: 'tauri-desktop',
      clientId: id,
      ...(lastServerSeq ? { lastServerSeq } : {}),
    }),
  );
  return socket;
}

const seqs = (frames: readonly AhpEnvelope[]) => frames.map((f) => f.serverSeq);

describe('AhpHost handshake and batching', () => {
  test('handshake replies with the bare response and live frames are batched per 16 ms tick', () => {
    const { host, scheduler } = setup();
    const socket = connect(host, 'desk');
    const lurker = new FakeSocket('lurker');
    host.handleConnect(lurker);
    expect(socket.handshake()).toEqual({
      connectionId: 'desk',
      currentServerSeq: '0',
      oldestRetainedSeq: '0',
      needsFullReload: false,
    });
    host.broadcast([turn('started')]);
    host.broadcast([turn('completed'), turn('started')]);
    expect(socket.frames).toHaveLength(1);
    expect(scheduler.timers.size).toBe(1);
    expect(scheduler.delays).toEqual([16]);
    scheduler.tick();
    expect(socket.frames).toHaveLength(2);
    expect(seqs(socket.frames[1] as AhpEnvelope[])).toEqual(['1', '2', '3']);
    expect(lurker.frames).toEqual([]);
  });

  test('a client dropped mid-stream reconnects with lastServerSeq and receives every frame exactly once', () => {
    const { host, scheduler } = setup();
    const first = connect(host, 'phone-1');
    const received: string[] = [];
    for (let i = 0; i < 500; i++) {
      host.broadcast([turn('started')]);
      if (i % 37 === 0) scheduler.tick();
    }
    scheduler.tick();
    received.push(...seqs(first.envelopes()));
    host.handleDisconnect('phone-1');
    for (let i = 0; i < 300; i++) host.broadcast([turn('completed')]); // unflushed while offline
    const last = received.at(-1) as string;
    const second = connect(host, 'phone-2', last);
    expect(second.handshake()).toMatchObject({ currentServerSeq: '800', needsFullReload: false });
    for (let i = 0; i < 200; i++) host.broadcast([turn('aborted')]);
    scheduler.tick();
    received.push(...seqs(second.envelopes()));
    expect(received).toEqual(Array.from({ length: 1000 }, (_, i) => String(i + 1)));
    expect(first.frames.length).toBeGreaterThan(1);
  });

  test('a cursor older than the replay buffer requires a full reload and then follows live frames', () => {
    const { host, scheduler } = setup({ capacity: 4 });
    for (let i = 0; i < 10; i++) host.broadcast([turn('started')]);
    scheduler.tick();
    const socket = connect(host, 'bot', '2');
    expect(socket.handshake()).toEqual({
      connectionId: 'bot',
      currentServerSeq: '10',
      oldestRetainedSeq: '7',
      needsFullReload: true,
    });
    expect(socket.envelopes()).toEqual([]);
    host.broadcast([turn('completed')]);
    scheduler.tick();
    expect(seqs(socket.envelopes())).toEqual(['11']);
    // Buffer now holds 8..11, so 7 (oldest - 1) is the oldest replayable cursor.
    const caughtUp = connect(host, 'bot-2', '7');
    expect(seqs(caughtUp.envelopes())).toEqual(['8', '9', '10', '11']);
    expect(connect(host, 'bot-3', '6').handshake()?.needsFullReload).toBe(true);
  });

  test('protocol violations close and forget the connection', () => {
    const { host, scheduler } = setup();
    const cases: Array<[string, string[]]> = [
      ['garbage', ['{not json']],
      ['wrapped', [JSON.stringify({ type: 'handshake', clientType: 'bot', clientId: 'x' })]],
      ['action-first', [JSON.stringify({ type: 'abort_turn', threadId: T1, clientActionId: A1 })]],
      ['oversize', [`"${'x'.repeat(300_000)}"`]],
      [
        'second-handshake',
        [
          JSON.stringify({ clientType: 'bot', clientId: 'x' }),
          JSON.stringify({ clientType: 'bot', clientId: 'x' }),
        ],
      ],
      [
        'bad-action',
        [
          JSON.stringify({ clientType: 'bot', clientId: 'x' }),
          JSON.stringify({ type: 'abort_turn', threadId: T1, clientActionId: A1, password: 'p' }),
        ],
      ],
    ];
    for (const [id, messages] of cases) {
      const socket = new FakeSocket(id);
      host.handleConnect(socket);
      for (const message of messages) host.handleMessage(id, message);
      expect(socket.closed).toBe(true);
      const before = socket.frames.length;
      host.broadcast([turn('started')]);
      scheduler.tick();
      expect(socket.frames).toHaveLength(before);
    }
    expect(() => host.handleMessage('unknown', '{}')).not.toThrow();
  });

  test('rejects duplicate or invalid socket ids', () => {
    const { host } = setup();
    host.handleConnect(new FakeSocket('dup'));
    expect(() => host.handleConnect(new FakeSocket('dup'))).toThrow();
    expect(() => host.handleConnect(new FakeSocket(''))).toThrow();
    expect(() => host.handleConnect(new FakeSocket('x'.repeat(65)))).toThrow();
  });

  test('a failing socket is dropped without starving the others', () => {
    const { host, scheduler } = setup();
    const bad = connect(host, 'bad');
    const good = connect(host, 'good');
    bad.failSends = true;
    host.broadcast([turn('started')]);
    scheduler.tick();
    expect(bad.closed).toBe(true);
    expect(seqs(good.envelopes())).toEqual(['1']);
    bad.failSends = false;
    host.broadcast([turn('completed')]);
    scheduler.tick();
    expect(bad.envelopes()).toEqual([]);
    expect(seqs(good.envelopes())).toEqual(['1', '2']);
  });

  test('failed replay closes the handshake socket without affecting live clients', () => {
    const { host, ledger, scheduler } = setup();
    const good = connect(host, 'good');
    const bad = new FakeSocket('bad');
    const replay = ledger.getMissedEvents.bind(ledger);
    host.broadcast([turn('started')]);
    ledger.getMissedEvents = () => {
      ledger.getMissedEvents = replay;
      throw new Error('ledger read failed');
    };
    host.handleConnect(bad);

    expect(() =>
      host.handleMessage(bad.id, JSON.stringify({ clientType: 'bot', clientId: bad.id })),
    ).not.toThrow();
    expect(bad.closed).toBe(true);
    expect(bad.frames).toEqual([]);
    scheduler.tick();
    expect(seqs(good.envelopes())).toEqual(['1']);

    const recovered = connect(host, bad.id);
    expect(seqs(recovered.envelopes())).toEqual(['1']);
    host.broadcast([turn('completed')], { urgent: true });
    expect(seqs(good.envelopes())).toEqual(['1', '2']);
    expect(recovered.envelopes()).toEqual(good.envelopes());
    expect(bad.frames).toEqual([]);
  });
});

describe('AhpHost actions and ACKs', () => {
  const sendTurn = (clientActionId: string): AhpClientAction => ({
    type: 'send_turn',
    clientActionId,
    threadId: T1,
    prompt: 'hello',
    harnessId: 'codex',
    modelId: 'org/model',
  });

  test('accepted actions carry the ok ACK on their last event; empty outcomes get an action.result', () => {
    const seen: AhpClientAction[] = [];
    let outcome: AhpActionOutcome = { status: 'ok', events: [turn('started'), turn('completed')] };
    const { host, scheduler } = setup({
      handler: {
        handle: (action, ctx) => {
          seen.push(action);
          expect(ctx.connectionId).toBe('desk');
          return outcome;
        },
      },
    });
    const desk = connect(host, 'desk');
    const phone = connect(host, 'phone');
    host.handleMessage('desk', JSON.stringify(sendTurn(A1)));
    outcome = { status: 'ok', events: [] };
    host.handleMessage('desk', JSON.stringify(sendTurn(A2)));
    scheduler.tick();
    expect(seen.map((a) => a.clientActionId)).toEqual([A1, A2]);
    const frames = phone.envelopes();
    expect(frames).toEqual(desk.envelopes());
    expect(frames.map((f) => [f.serverSeq, f.payload.kind, f.ack])).toEqual([
      ['1', 'turn.status', undefined],
      ['2', 'turn.status', { status: 'ok', clientActionId: A1 }],
      ['3', 'action.result', { status: 'ok', clientActionId: A2 }],
    ]);
  });

  test('rejections and handler crashes become sequenced action.result frames without leaking detail', () => {
    let mode: 'reject' | 'throw' | 'bad-events' = 'reject';
    const { host, scheduler } = setup({
      handler: {
        handle: () => {
          if (mode === 'throw') throw new Error('secret sk-live-123 leaked');
          if (mode === 'bad-events') {
            return {
              status: 'ok',
              events: [
                {
                  threadId: T1,
                  payload: { kind: 'turn.status', status: 'started' },
                  ack: { status: 'ok', clientActionId: A2 },
                },
              ],
            };
          }
          return { status: 'rejected', errorCode: 'MUTEX_LOCKED' };
        },
      },
    });
    const desk = connect(host, 'desk');
    host.handleMessage('desk', JSON.stringify(sendTurn(A1)));
    mode = 'throw';
    host.handleMessage('desk', JSON.stringify(sendTurn(A2)));
    mode = 'bad-events';
    host.handleMessage('desk', JSON.stringify(sendTurn(A1)));
    scheduler.tick();
    const frames = desk.envelopes();
    expect(seqs(frames)).toEqual(['1', '2', '3']);
    expect(frames.map((f) => f.payload)).toEqual([
      { kind: 'action.result' },
      { kind: 'action.result' },
      { kind: 'action.result' },
    ]);
    expect(frames.map((f) => f.ack)).toEqual([
      {
        status: 'rejected',
        clientActionId: A1,
        errorCode: 'MUTEX_LOCKED',
        errorReason: 'mutex contention',
      },
      {
        status: 'rejected',
        clientActionId: A2,
        errorCode: 'INTERNAL_ERROR',
        errorReason: 'internal host error',
      },
      {
        status: 'rejected',
        clientActionId: A1,
        errorCode: 'INTERNAL_ERROR',
        errorReason: 'internal host error',
      },
    ]);
    expect(JSON.stringify(desk.frames)).not.toContain('sk-live');
    expect(desk.closed).toBe(false);
  });

  for (const timing of ['sync', 'async'] as const) {
    for (const result of ['ok', 'rejected', 'throws'] as const) {
      test(`${timing} ${result} action reporting failure drops only its sender`, async () => {
        const handled: string[] = [];
        const outcome = (): AhpActionOutcome => {
          if (result === 'throws') throw new Error('handler failed');
          if (result === 'rejected') return { status: 'rejected', errorCode: 'MUTEX_LOCKED' };
          return { status: 'ok', events: [turn('aborted')] };
        };
        const { host, ledger, scheduler } = setup({
          handler: {
            handle: (action) => {
              handled.push(action.clientActionId);
              if (action.clientActionId === A2) return { status: 'ok', events: [turn('aborted')] };
              return timing === 'sync' ? outcome() : Promise.resolve().then(outcome);
            },
          },
        });
        const bad = connect(host, 'bad');
        const good = connect(host, 'good');
        host.broadcast([turn('started')]);
        const record = ledger.recordBatch.bind(ledger);
        const attempts: (AhpEventDraft['ack'] | undefined)[] = [];
        ledger.recordBatch = (drafts) => {
          attempts.push(drafts.at(-1)?.ack);
          if (attempts.length === 1) throw new Error('ledger write failed');
          return record(drafts);
        };

        expect(() => host.handleMessage(bad.id, JSON.stringify(sendTurn(A1)))).not.toThrow();
        if (timing === 'async') await Bun.sleep(0);
        expect(host.pendingActions).toBe(0);
        expect(handled).toEqual([A1]);
        expect(attempts).toEqual([
          result === 'ok'
            ? { status: 'ok', clientActionId: A1 }
            : expect.objectContaining({
                status: 'rejected',
                clientActionId: A1,
                errorCode: result === 'rejected' ? 'MUTEX_LOCKED' : 'INTERNAL_ERROR',
              }),
        ]);
        expect(bad.closed).toBe(true);
        expect(good.closed).toBe(false);
        expect(bad.envelopes()).toEqual([]);
        expect(good.envelopes()).toEqual([]);
        host.handleMessage(bad.id, JSON.stringify(sendTurn(A1)));
        expect(handled).toEqual([A1]);
        expect(seqs(ledger.getMissedEvents('0').events)).toEqual(['1']);

        host.handleMessage(
          good.id,
          JSON.stringify({ type: 'abort_turn', clientActionId: A2, threadId: T1 }),
        );
        expect(handled).toEqual([A1, A2]);
        expect(good.envelopes().map(({ serverSeq, ack }) => [serverSeq, ack])).toEqual([
          ['1', undefined],
          ['2', { status: 'ok', clientActionId: A2 }],
        ]);
        expect(attempts).toHaveLength(2);
        expect(scheduler.timers.size).toBe(0);
        expect(bad.envelopes()).toEqual([]);
      });
    }
  }

  test('a late reporting failure does not drop a replacement connection with the same id', async () => {
    const decision = Promise.withResolvers<AhpActionOutcome>();
    const { host, ledger, scheduler } = setup({ handler: { handle: () => decision.promise } });
    const original = connect(host, 'desk');
    host.handleMessage(original.id, JSON.stringify(sendTurn(A1)));
    expect(host.pendingActions).toBe(1);
    host.handleDisconnect(original.id);
    const replacement = connect(host, original.id);
    const record = ledger.recordBatch.bind(ledger);
    ledger.recordBatch = () => {
      ledger.recordBatch = record;
      throw new Error('ledger write failed');
    };

    decision.resolve({ status: 'ok', events: [turn('started')] });
    await Bun.sleep(0);
    expect(host.pendingActions).toBe(0);
    scheduler.tick();
    expect(replacement.envelopes()).toEqual([]);
    host.broadcast([turn('completed')], { urgent: true });
    expect(replacement.closed).toBe(false);
    expect(seqs(replacement.envelopes())).toEqual(['1']);
  });

  test('abort_turn bypasses the batch window and flushes earlier frames first, in order', () => {
    const { host, scheduler } = setup({
      handler: {
        handle: (action) =>
          action.type === 'abort_turn'
            ? { status: 'ok', events: [turn('aborted')] }
            : { status: 'ok', events: [] },
      },
    });
    const desk = connect(host, 'desk');
    const phone = connect(host, 'phone');
    host.broadcast([turn('started')]);
    const start = performance.now();
    host.handleMessage(
      'phone',
      JSON.stringify({ type: 'abort_turn', threadId: T1, clientActionId: A1 }),
    );
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(250);
    for (const socket of [desk, phone]) {
      expect(socket.envelopes().map((f) => [f.serverSeq, f.payload])).toEqual([
        ['1', { kind: 'turn.status', status: 'started' }],
        ['2', { kind: 'turn.status', status: 'aborted' }],
      ]);
    }
    expect(scheduler.timers.size).toBe(0);
    scheduler.tick();
    expect(desk.envelopes()).toHaveLength(2);
  });

  test('urgent engine broadcasts flush synchronously and dispose stops the timer and closes sockets', () => {
    const { host, scheduler } = setup();
    const desk = connect(host, 'desk');
    host.broadcast([turn('started')]);
    host.broadcast([turn('aborted')], { urgent: true });
    expect(seqs(desk.envelopes())).toEqual(['1', '2']);
    host.broadcast([turn('completed')]);
    host.dispose();
    expect(scheduler.timers.size).toBe(0);
    expect(desk.closed).toBe(true);
    expect(seqs(desk.envelopes())).toEqual(['1', '2', '3']);
  });
});
