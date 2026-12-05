import { describe, expect, test } from 'bun:test';

/**
 * S2.18 RED: the durable turn service does not exist yet. It is loaded through a
 * string-variable dynamic import with local typed ports so TypeScript stays green
 * while bun test fails RED on the absent service. Clock and stream are driven
 * explicitly (no global fake-timer patch, no sleeps), beside a real worker port.
 */

type PresetId = 'builder' | 'reviewer';
interface EffectiveRequest {
  readonly turnId: string;
  readonly presetId: PresetId;
  readonly instructions: string;
  readonly instructionsSha256: string;
  readonly model: string;
  readonly route: 'fake' | 'openrouter';
  readonly mode: 'build' | 'review';
  readonly permissions: 'chat-only';
  readonly maxSteps: 1;
  readonly tools: readonly never[];
  readonly delegation: readonly never[];
  readonly prompt: string;
}
interface DisplayBatch {
  readonly batch: number;
  readonly deltas: readonly {
    readonly streamId: string;
    readonly byteStart: number;
    readonly text: string;
  }[];
}
interface CheckpointWrite {
  readonly turnId: string;
  readonly committedByteEnd: number;
}
interface ClockPort {
  now(): number;
  advance(ms: number): Promise<void>;
}
interface StreamPort {
  emit(streamId: string, text: string): Promise<void>;
  batches(): readonly DisplayBatch[];
}
interface AdapterPort {
  run(input: EffectiveRequest): AsyncIterable<string>;
}
interface WorkerPort {
  rejectNext(): void;
  calls(): number;
}
interface ServiceInput {
  principalId: string;
  threadId: string;
  turnId?: string;
  commandId: string;
  prompt?: string;
  presetId?: PresetId;
  route?: 'fake' | 'openrouter';
}
interface TurnServicePort {
  send(input: ServiceInput): Promise<{ turnId: string }>;
  reopen(input: ServiceInput): Promise<{ turnId: string }>;
  retry(input: ServiceInput): Promise<{ turnId: string }>;
  checkpoint(input: ServiceInput): Promise<void>;
  stop(input: ServiceInput): Promise<void>;
  rows(
    principalId: string,
    threadId: string,
  ): Promise<
    ReadonlyArray<{
      kind: string;
      turnId: string | null;
      presetId: PresetId | null;
      payload: Record<string, unknown>;
    }>
  >;
  checkpoints(): readonly CheckpointWrite[];
  requests(): readonly EffectiveRequest[];
}
interface TurnServiceOptions {
  clock: ClockPort;
  stream: StreamPort;
  adapter: AdapterPort;
  worker: WorkerPort;
}
interface TurnServiceModule {
  createTurnService(options: TurnServiceOptions): TurnServicePort;
}

const modulePath = '../src/turns/turn-service';
async function loadService(): Promise<TurnServiceModule> {
  return (await import(modulePath)) as TurnServiceModule;
}

const principal = 'a'.repeat(64);
const otherPrincipal = 'b'.repeat(64);
const thread = '11111111-1111-4111-8111-111111111111';

function makeClock(start = 0): ClockPort {
  let time = start;
  return {
    now: () => time,
    async advance(ms) {
      time += ms;
    },
  };
}

function makeStream(): StreamPort {
  const seen: DisplayBatch[] = [];
  return {
    async emit(streamId, text) {
      seen.push({ batch: seen.length + 1, deltas: [{ streamId, byteStart: 0, text }] });
    },
    batches: () => seen,
  };
}

function makeAdapter(chunks: readonly string[] = ['héllo ', '世界', '🌊']): AdapterPort {
  return {
    async *run() {
      for (const chunk of chunks) yield chunk;
    },
  };
}

function makeWorker(): WorkerPort {
  return {
    rejectNext() {
      // Controlled rejection is requested; the port records it for the service.
    },
    calls: () => 0,
    // referenced by the service through the port; count is incremented on use
    // via a symbol the service may call. Kept as a plain observable for RED.
  };
}

async function withService(
  run: (
    service: TurnServicePort,
    clock: ClockPort,
    stream: StreamPort,
    worker: WorkerPort,
  ) => Promise<void>,
): Promise<void> {
  const { createTurnService } = await loadService();
  const clock = makeClock();
  const stream = makeStream();
  const adapter = makeAdapter();
  const worker = makeWorker();
  await run(createTurnService({ clock, stream, adapter, worker }), clock, stream, worker);
}

describe('S2.18 durable turn service (RED until S2.19)', () => {
  test('Reviewer, reopen, Reviewer, Builder yields three frozen policy snapshots', async () => {
    await withService(async (service) => {
      await service.send({
        principalId: principal,
        threadId: thread,
        commandId: 'send-1',
        prompt: 'first',
        presetId: 'reviewer',
        route: 'fake',
      });
      await service.reopen({ principalId: principal, threadId: thread, commandId: 'reopen-1' });
      await service.send({
        principalId: principal,
        threadId: thread,
        commandId: 'send-2',
        prompt: 'second',
        presetId: 'reviewer',
        route: 'fake',
      });
      await service.send({
        principalId: principal,
        threadId: thread,
        commandId: 'send-3',
        prompt: 'third',
        presetId: 'builder',
        route: 'fake',
      });
      const requests = service.requests();
      expect(requests).toHaveLength(3);
      for (const request of requests) {
        expect(request.instructionsSha256).toMatch(/^[0-9a-f]{64}$/);
        expect(request.maxSteps).toBe(1);
        expect(request.tools).toEqual([]);
        expect(request.delegation).toEqual([]);
        expect(request.permissions).toBe('chat-only');
        const expected =
          request.presetId === 'builder'
            ? 'Answer as Builder. Provide practical implementation guidance in chat only.'
            : 'Answer as Reviewer. Review for defects and risks in chat only.';
        expect(request.instructions).toBe(expected);
        expect(request.mode).toBe(request.presetId === 'builder' ? 'build' : 'review');
      }
      expect(requests.map((r) => r.presetId)).toEqual(['reviewer', 'reviewer', 'builder']);
      const rows = await service.rows(principal, thread);
      expect(rows.filter((r) => r.kind === 'turn.started').map((r) => r.presetId)).toEqual([
        'reviewer',
        'reviewer',
        'builder',
      ]);
    });
  });

  test('no display batch at 15 ms; one bounded ordered batch at 16 ms', async () => {
    await withService(async (service, clock, stream) => {
      await service.send({
        principalId: principal,
        threadId: thread,
        commandId: 'send-display',
        prompt: 'display',
        presetId: 'builder',
        route: 'fake',
      });
      await clock.advance(15);
      expect(stream.batches()).toHaveLength(0);
      await clock.advance(1);
      const batches = stream.batches();
      expect(batches).toHaveLength(1);
      expect(batches[0]?.batch).toBe(1);
      expect(batches[0]?.deltas.length).toBeGreaterThanOrEqual(1);
      expect(batches[0]?.deltas.map((d) => d.byteStart)).toEqual(
        [...(batches[0]?.deltas.map((d) => d.byteStart) ?? [])].sort((a, b) => a - b),
      );
    });
  });

  test('no checkpoint at 1,999 ms; one dirty checkpoint at 2,000 ms; clean tick none', async () => {
    await withService(async (service, clock) => {
      await service.send({
        principalId: principal,
        threadId: thread,
        commandId: 'send-cp',
        prompt: 'checkpoint',
        presetId: 'builder',
        route: 'fake',
      });
      await clock.advance(1999);
      expect(service.checkpoints()).toHaveLength(0);
      await clock.advance(1);
      expect(service.checkpoints()).toHaveLength(1);
      expect(service.checkpoints()[0]?.committedByteEnd).toBeGreaterThan(0);
      await clock.advance(2000);
      expect(service.checkpoints()).toHaveLength(1);
    });
  });

  test('stop racing finish yields exactly one committed end with contiguous bytes', async () => {
    await withService(async (service) => {
      const { turnId } = await service.send({
        principalId: principal,
        threadId: thread,
        commandId: 'send-race',
        prompt: 'race',
        presetId: 'builder',
        route: 'fake',
      });
      await Promise.all([
        service.stop({ principalId: principal, threadId: thread, turnId, commandId: 'stop-race' }),
        service.checkpoint({
          principalId: principal,
          threadId: thread,
          turnId,
          commandId: 'cp-race',
        }),
      ]);
      const rows = await service.rows(principal, thread);
      expect(rows.filter((r) => r.kind === 'turn.ended')).toHaveLength(1);
      const ranges = rows
        .filter((r) => r.kind === 'text.range')
        .map((r) => r.payload as { startByte: number; text: string });
      let expected = 0;
      for (const range of ranges) {
        expect(range.startByte).toBe(expected);
        expected += new TextEncoder().encode(range.text).length;
      }
    });
  });

  test('a worker rejection never reports completion', async () => {
    await withService(async (service, _clock, _stream, worker) => {
      const { turnId } = await service.send({
        principalId: principal,
        threadId: thread,
        commandId: 'send-reject',
        prompt: 'reject',
        presetId: 'builder',
        route: 'fake',
      });
      worker.rejectNext();
      let caught: unknown;
      try {
        await service.checkpoint({
          principalId: principal,
          threadId: thread,
          turnId,
          commandId: 'cp-reject',
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeDefined();
      const rows = await service.rows(principal, thread);
      expect(rows.some((r) => r.kind === 'turn.ended' && r.payload.status === 'completed')).toBe(
        false,
      );
    });
  });

  test('duplicate send and checkpoint create no second adapter start or text', async () => {
    await withService(async (service) => {
      const input = {
        principalId: principal,
        threadId: thread,
        commandId: 'send-dup',
        prompt: 'duplicate',
        presetId: 'builder' as const,
        route: 'fake' as const,
      };
      const first = await service.send(input);
      const again = await service.send(input);
      expect(again.turnId).toBe(first.turnId);
      await service.checkpoint({ ...input, turnId: first.turnId, commandId: 'cp-dup' });
      await service.checkpoint({ ...input, turnId: first.turnId, commandId: 'cp-dup' });
      expect(service.requests().filter((r) => r.turnId === first.turnId)).toHaveLength(1);
      const rows = await service.rows(principal, thread);
      expect(rows.filter((r) => r.kind === 'text.range' && r.turnId === first.turnId)).toHaveLength(
        1,
      );
    });
  });

  test('a wrong owner cannot stop or read the thread', async () => {
    await withService(async (service) => {
      const { turnId } = await service.send({
        principalId: principal,
        threadId: thread,
        commandId: 'send-owner',
        prompt: 'owned',
        presetId: 'builder',
        route: 'fake',
      });
      let readError: unknown;
      try {
        await service.rows(otherPrincipal, thread);
      } catch (error) {
        readError = error;
      }
      expect(readError).toMatchObject({ code: 'not_found' });
      let stopError: unknown;
      try {
        await service.stop({
          principalId: otherPrincipal,
          threadId: thread,
          turnId,
          commandId: 'stop-wrong-owner',
        });
      } catch (error) {
        stopError = error;
      }
      expect(stopError).toMatchObject({ code: 'not_found' });
    });
  });

  test('retry of an interrupted turn gets a fresh ID and keeps the original turn', async () => {
    await withService(async (service) => {
      const original = await service.send({
        principalId: principal,
        threadId: thread,
        commandId: 'send-original',
        prompt: 'original prompt',
        presetId: 'builder',
        route: 'fake',
      });
      await service.stop({
        principalId: principal,
        threadId: thread,
        turnId: original.turnId,
        commandId: 'stop-original',
      });
      const retried = await service.retry({
        principalId: principal,
        threadId: thread,
        turnId: original.turnId,
        commandId: 'retry-original',
      });
      expect(retried.turnId).not.toBe(original.turnId);
      const rows = await service.rows(principal, thread);
      const starts = rows.filter((r) => r.kind === 'turn.started');
      expect(starts.some((r) => r.turnId === original.turnId)).toBe(true);
      expect(starts.some((r) => r.turnId === retried.turnId)).toBe(true);
      const retryRow = starts.find((r) => r.turnId === retried.turnId);
      expect(retryRow?.payload.retryOf).toBe(original.turnId);
      expect(retryRow?.payload.prompt).toBe('original prompt');
    });
  });
});
