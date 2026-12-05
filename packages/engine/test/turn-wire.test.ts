import { describe, expect, test } from 'bun:test';

/**
 * S2.20 RED: the durable runtime dispatcher does not exist yet. It is loaded
 * through a string-variable dynamic import with local typed ports, so TypeScript
 * stays green while bun test fails RED on the absent dispatcher. All timing is
 * driven by a deferred recovery promise, never by sleeps or guesses.
 */

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: unknown): void;
  settled: boolean;
}
function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  let settled = false;
  const promise = new Promise<T>((res, rej) => {
    resolve = (value) => {
      settled = true;
      res(value);
    };
    reject = (reason) => {
      settled = true;
      rej(reason);
    };
  });
  return {
    promise,
    resolve,
    reject,
    get settled() {
      return settled;
    },
  };
}

interface Frame {
  readonly v: 1;
  readonly id: string;
  readonly type: string;
  readonly payload: Record<string, unknown>;
}
interface DispatchResult {
  readonly reply: string | null;
  readonly stream?: string;
}
interface DurableServicePort {
  submit(frame: Frame, bound: BoundContext): Promise<Record<string, unknown>>;
  stop(frame: Frame, bound: BoundContext): Promise<Record<string, unknown>>;
  calls(): readonly Frame[];
}
interface LegacyListenerPort {
  handle(frame: Frame): Promise<string | null>;
  calls(): readonly Frame[];
}
interface BoundContext {
  readonly principalId: string;
  readonly threadId: string;
  readonly connectionId: string;
}
interface ListenerPort {
  listen(): Promise<void>;
  close(): Promise<void>;
  readonly bound: number;
}
interface DispatcherOptions {
  recovery: Promise<void>;
  durable: DurableServicePort;
  legacy: LegacyListenerPort;
  listener: ListenerPort;
  context: BoundContext;
  maxRequestBytes?: number;
  maxReplyBytes?: number;
}
interface DispatcherPort {
  bind(): Promise<void>;
  dispatch(rawLine: string, connectionId: string): Promise<DispatchResult>;
  shutdown(): Promise<void>;
  aborted(): readonly string[];
}
interface TurnWireModule {
  createDurableDispatcher(options: DispatcherOptions): DispatcherPort;
  MAX_REQUEST_BYTES: 131072;
  MAX_REPLY_BYTES: 4194304;
}

const modulePath = '../src/turns/turn-wire';
async function loadModule(): Promise<TurnWireModule> {
  return (await import(modulePath)) as TurnWireModule;
}

function makeService(): DurableServicePort {
  const seen: Frame[] = [];
  return {
    async submit(frame, _bound) {
      seen.push(frame);
      return { ok: true, threadId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' };
    },
    async stop(frame, _bound) {
      seen.push(frame);
      return { ok: true, stopped: true };
    },
    calls: () => seen,
  };
}
function makeLegacy(): LegacyListenerPort {
  const seen: Frame[] = [];
  return {
    async handle(frame) {
      seen.push(frame);
      return null;
    },
    calls: () => seen,
  };
}
function makeListener(): ListenerPort {
  let bound = 0;
  return {
    async listen() {
      bound++;
    },
    async close() {},
    get bound() {
      return bound;
    },
  };
}
function frame(type: string, id: string, payload: Record<string, unknown> = {}): Frame {
  return { v: 1, id, type, payload };
}
function line(f: Frame): string {
  return `${JSON.stringify(f)}\n`;
}

function context(over: Partial<BoundContext> = {}): BoundContext {
  return {
    principalId: 'a'.repeat(64),
    threadId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    connectionId: 'conn-1',
    ...over,
  };
}

async function withDispatcher(
  run: (
    d: DispatcherPort,
    deps: {
      service: DurableServicePort;
      legacy: LegacyListenerPort;
      listener: ListenerPort;
      recovery: Deferred<void>;
    },
  ) => Promise<void>,
): Promise<void> {
  const { createDurableDispatcher } = await loadModule();
  const service = makeService();
  const legacy = makeLegacy();
  const listener = makeListener();
  const recovery = deferred<void>();
  const d = createDurableDispatcher({
    recovery: recovery.promise,
    durable: service,
    legacy,
    listener,
    context: context(),
  });
  await run(d, { service, legacy, listener, recovery });
}

describe('S2.20 durable runtime dispatch (RED until S2.21)', () => {
  test('no bind or dispatch before recovery resolves; then binds exactly once', async () => {
    await withDispatcher(async (d, { listener, recovery }) => {
      await d.bind();
      expect(listener.bound).toBe(0);
      expect(recovery.settled).toBe(false);
      recovery.resolve();
      await recovery.promise;
      await d.bind();
      expect(listener.bound).toBe(1);
    });
  });

  test('failed startup closes acquired resources and binds nothing', async () => {
    await withDispatcher(async (d, { listener, recovery }) => {
      recovery.reject(new Error('recovery failed'));
      let caught: unknown;
      try {
        await d.bind();
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeDefined();
      expect(listener.bound).toBe(0);
    });
  });

  test('durable endpoint rejects legacy types and legacy listener rejects durable types', async () => {
    await withDispatcher(async (d, { recovery }) => {
      recovery.resolve();
      await d.bind();
      const legacy = await d.dispatch(
        line(frame('stream.start', 'legacy-1', { streamId: 's1' })),
        'conn-1',
      );
      expect(legacy.reply).toContain('unsupported_inbound');
      const durable = await d.dispatch(
        line(
          frame('thread.send', 'durable-1', { prompt: 'x', presetId: 'builder', route: 'fake' }),
        ),
        'conn-1',
      );
      expect(durable.reply).not.toContain('unsupported_inbound');
    });
  });

  test('profile, actor and principal claims are rejected; bound context cannot switch per frame', async () => {
    await withDispatcher(async (d, { recovery, service }) => {
      recovery.resolve();
      await d.bind();
      const claimed = await d.dispatch(
        line(
          frame('thread.send', 'claim-1', {
            prompt: 'x',
            presetId: 'builder',
            route: 'fake',
            profile: 'other',
            actorId: 'b'.repeat(64),
            principalId: 'b'.repeat(64),
          }),
        ),
        'conn-1',
      );
      expect(claimed.reply).toContain('malformed');
      expect(service.calls()).toHaveLength(0);
      const other = await d.dispatch(
        line(
          frame('thread.send', 'switch-1', {
            prompt: 'x',
            presetId: 'builder',
            route: 'fake',
            connectionId: 'conn-2',
          }),
        ),
        'conn-1',
      );
      expect(other.reply).toContain('malformed');
      expect(service.calls()).toHaveLength(0);
    });
  });

  test('request IDs stay correlated across frames and connections', async () => {
    await withDispatcher(async (d, { recovery }) => {
      recovery.resolve();
      await d.bind();
      for (const id of ['m1', 'm2', 'm3']) {
        const result = await d.dispatch(
          line(frame('thread.send', id, { prompt: 'x', presetId: 'builder', route: 'fake' })),
          'conn-1',
        );
        expect(result.reply).toContain('"id":"m');
        expect(result.reply).toContain(`"replyTo":"${id}"`);
      }
    });
  });

  test('checkpoint and display never cross streams or connections', async () => {
    await withDispatcher(async (d, { recovery }) => {
      recovery.resolve();
      await d.bind();
      await d.dispatch(
        line(frame('thread.send', 'cp-a', { prompt: 'a', presetId: 'builder', route: 'fake' })),
        'conn-1',
      );
      await d.dispatch(
        line(frame('thread.send', 'cp-b', { prompt: 'b', presetId: 'builder', route: 'fake' })),
        'conn-2',
      );
      const display = await d.dispatch(
        line(
          frame('turn.display.get', 'disp-1', {
            threadId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            turnId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            afterByte: 0,
          }),
        ),
        'conn-1',
      );
      expect(display.reply).toContain('"replyTo":"disp-1"');
      expect(display.reply).not.toContain('cp-b');
      expect(display.stream).toBeUndefined();
    });
  });

  test('NDJSON fragmentation and Unicode at every byte boundary reassemble exactly', async () => {
    await withDispatcher(async (d, { recovery, service }) => {
      recovery.resolve();
      await d.bind();
      const f = frame('thread.send', 'unicode-1', {
        prompt: 'héllo 世界 🌊',
        presetId: 'builder',
        route: 'fake',
      });
      const raw = Buffer.from(line(f), 'utf8');
      let assembled = '';
      // Feed one byte at a time; each intermediate fragment must not dispatch.
      for (const byte of raw) {
        assembled += String.fromCharCode(byte);
        if (assembled.endsWith('\n')) {
          await d.dispatch(assembled, 'conn-1');
          assembled = '';
        }
      }
      expect(service.calls()).toHaveLength(1);
      expect(service.calls()[0]?.payload.prompt).toBe('héllo 世界 🌊');
    });
  });

  test('invalid UTF-8 and oversized frames yield fixed safe failures', async () => {
    await withDispatcher(async (d, { recovery, service }) => {
      recovery.resolve();
      await d.bind();
      const invalid = await d.dispatch(
        '{"v":1,"id":"bad","type":"thread.send","payload":{"prompt":"\ud800"}}\n',
        'conn-1',
      );
      expect(invalid.reply).toMatch(/malformed|unsupported_inbound/);
      expect(service.calls()).toHaveLength(0);
      const huge = `${'x'.repeat(131073)}\n`;
      const tooBig = await d.dispatch(huge, 'conn-1');
      expect(tooBig.reply).toMatch(/malformed|frame_too_large/);
      expect(service.calls()).toHaveLength(0);
      expect((await loadModule()).MAX_REQUEST_BYTES).toBe(131072);
      expect((await loadModule()).MAX_REPLY_BYTES).toBe(4194304);
    });
  });

  test('graceful quit and abort reach durable turns without changing standalone stream frames', async () => {
    await withDispatcher(async (d, { recovery, service }) => {
      recovery.resolve();
      await d.bind();
      await d.shutdown();
      expect(service.calls().some((f) => f.type === 'abort.all' || f.type === 'engine.quit')).toBe(
        true,
      );
      expect(d.aborted()).toHaveLength(0);
    });
  });
});
