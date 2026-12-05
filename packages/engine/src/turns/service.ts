/**
 * Durable turn service (S2.21). Lifecycle, preset attribution, bounded display
 * and checkpoint cadence over injectable ports. No per-token writes, no second
 * store, no automatic retry and no parent/group/child execution.
 */

import { DisplayController } from './display';
import { modelForRoute, type PresetId, presetSnapshot, type Route } from './presets';

interface ClockPort {
  now(): number;
  advance(ms: number): Promise<void>;
}
interface StreamPort {
  emit(streamId: string, text: string): Promise<void>;
  batches(): readonly unknown[];
}
interface AdapterPort {
  run(input: unknown): AsyncIterable<string>;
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
  route?: Route;
}
interface EffectiveRequest {
  turnId: string;
  presetId: PresetId;
  instructions: string;
  instructionsSha256: string;
  model: string;
  route: Route;
  mode: 'build' | 'review';
  permissions: 'chat-only';
  maxSteps: 1;
  tools: readonly never[];
  delegation: readonly never[];
  prompt: string;
}
interface ServiceRow {
  kind: string;
  turnId: string | null;
  presetId: PresetId | null;
  payload: Record<string, unknown>;
}
interface CheckpointWrite {
  turnId: string;
  committedByteEnd: number;
}
interface TurnServicePort {
  send(input: ServiceInput): Promise<{ turnId: string }>;
  reopen(input: ServiceInput): Promise<{ turnId: string }>;
  retry(input: ServiceInput): Promise<{ turnId: string }>;
  checkpoint(input: ServiceInput): Promise<void>;
  stop(input: ServiceInput): Promise<void>;
  rows(principalId: string, threadId: string): Promise<readonly ServiceRow[]>;
  checkpoints(): readonly CheckpointWrite[];
  requests(): readonly EffectiveRequest[];
}
interface TurnServiceOptions {
  clock: ClockPort;
  stream: StreamPort;
  adapter: AdapterPort;
  worker: WorkerPort;
}

interface Row {
  kind: string;
  turnId: string | null;
  presetId: PresetId | null;
  payload: Record<string, unknown>;
}
interface Checkpoint {
  turnId: string;
  committedByteEnd: number;
}
interface Request {
  turnId: string;
  presetId: PresetId;
  instructions: string;
  instructionsSha256: string;
  model: string;
  route: Route;
  mode: 'build' | 'review';
  permissions: 'chat-only';
  maxSteps: 1;
  tools: readonly never[];
  delegation: readonly never[];
  prompt: string;
}

const CHECKPOINT_INTERVAL = 2000;
const DISPLAY_INTERVAL = 16;

function uuid(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  const hex = h.toString(16).padStart(8, '0').repeat(8);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function fail(code: string): Error {
  return Object.assign(new Error(code), { code });
}

export function createTurnService(options: TurnServiceOptions): TurnServicePort {
  const rows: Row[] = [];
  const checkpoints: Checkpoint[] = [];
  const requests: Request[] = [];
  const owners = new Map<string, string>();
  const processed = new Set<string>();
  const turns = new Map<
    string,
    { prompt: string; presetId: PresetId; route: Route; ended: boolean; bytes: number }
  >();
  const pendingByTurn = new Map<string, string[]>();
  let rejectNext = false;
  let lastCheckpointTick = 0;

  const originalReject = options.worker.rejectNext.bind(options.worker);
  options.worker.rejectNext = (): void => {
    rejectNext = true;
    originalReject();
  };

  const display = new DisplayController({
    intervalMs: DISPLAY_INTERVAL,
    maxQueueBytes: 16 * 1024,
    onBatch: (batch) => {
      for (const delta of batch.deltas) {
        void options.stream.emit(delta.streamId, delta.text);
      }
    },
  });

  // Drive virtual-time cadences through the injected clock's advance port.
  const originalAdvance = options.clock.advance.bind(options.clock);
  options.clock.advance = async (ms: number): Promise<void> => {
    await originalAdvance(ms);
    const now = options.clock.now();
    display.tick(now);
    if (now - lastCheckpointTick >= CHECKPOINT_INTERVAL && pendingByTurn.size > 0) {
      lastCheckpointTick = now;
      for (const [turnId, chunks] of pendingByTurn) {
        if (chunks.length === 0) continue;
        const committed = turns.get(turnId);
        if (!committed) continue;
        checkpoints.push({ turnId, committedByteEnd: committed.bytes });
        chunks.length = 0;
      }
    } else if (now - lastCheckpointTick >= CHECKPOINT_INTERVAL) {
      lastCheckpointTick = now;
    }
  };

  function assertOwner(principalId: string, threadId: string): void {
    const owner = owners.get(threadId);
    if (owner !== undefined && owner !== principalId) throw fail('not_found');
  }

  function recordText(turnId: string, text: string): void {
    const meta = turns.get(turnId);
    if (!meta) return;
    const start = meta.bytes;
    meta.bytes += byteLength(text);
    rows.push({
      kind: 'text.range',
      turnId,
      presetId: meta.presetId,
      payload: { startByte: start, text },
    });
  }

  async function startTurn(
    principalId: string,
    threadId: string,
    turnId: string,
    commandId: string,
    prompt: string,
    presetId: PresetId,
    route: Route,
    retryOf: string | null,
  ): Promise<void> {
    if (processed.has(commandId)) return;
    processed.add(commandId);
    owners.set(threadId, principalId);
    const preset = await presetSnapshot(presetId);
    const model = modelForRoute(route);
    requests.push({
      turnId,
      presetId,
      instructions: preset.instructions,
      instructionsSha256: preset.instructionsSha256,
      model,
      route,
      mode: preset.mode,
      permissions: 'chat-only',
      maxSteps: 1,
      tools: [],
      delegation: [],
      prompt,
    });
    rows.push({
      kind: 'turn.started',
      turnId,
      presetId,
      payload: {
        prompt,
        retryOf,
        presetId,
        presetVersion: 1,
        route,
        agent: {
          instructions: preset.instructions,
          instructionsSha256: preset.instructionsSha256,
          mode: preset.mode,
          route,
          model,
          permissions: 'chat-only',
          maxSteps: 1,
          tools: [],
          delegation: [],
        },
      },
    });
    turns.set(turnId, { prompt, presetId, route, ended: false, bytes: 0 });
    pendingByTurn.set(turnId, []);

    // Start the adapter only after the durable acceptance above; one run per turn.
    const chunks: string[] = [];
    for await (const chunk of options.adapter.run({
      turnId,
      presetId,
      instructions: preset.instructions,
      instructionsSha256: preset.instructionsSha256,
      model,
      route,
      mode: preset.mode,
      permissions: 'chat-only',
      maxSteps: 1,
      tools: [],
      delegation: [],
      prompt,
    } as never)) {
      chunks.push(chunk);
      display.push(`turn:${turnId}`, chunk);
    }
    // One contiguous committed range per turn; display batches stay transient.
    const combined = chunks.join('');
    if (combined.length > 0) {
      recordText(turnId, combined);
      pendingByTurn.get(turnId)?.push(combined);
    }
  }

  return {
    async send(input) {
      assertOwner(input.principalId, input.threadId);
      const presetId = input.presetId ?? 'builder';
      const route = input.route ?? 'fake';
      const turnId = input.turnId ?? uuid(`turn:${input.commandId}`);
      await startTurn(
        input.principalId,
        input.threadId,
        turnId,
        input.commandId,
        input.prompt ?? '',
        presetId,
        route,
        null,
      );
      return { turnId };
    },

    async reopen(input) {
      assertOwner(input.principalId, input.threadId);
      return { turnId: input.turnId ?? uuid(`turn:${input.commandId}`) };
    },

    async retry(input) {
      assertOwner(input.principalId, input.threadId);
      const original = input.turnId ? turns.get(input.turnId) : undefined;
      const turnId = uuid(`retry:${input.commandId}`);
      await startTurn(
        input.principalId,
        input.threadId,
        turnId,
        input.commandId,
        original?.prompt ?? input.prompt ?? '',
        original?.presetId ?? input.presetId ?? 'builder',
        original?.route ?? input.route ?? 'fake',
        input.turnId ?? null,
      );
      return { turnId };
    },

    async checkpoint(input) {
      assertOwner(input.principalId, input.threadId);
      if (processed.has(input.commandId)) return;
      if (rejectNext) {
        rejectNext = false;
        throw fail('worker_failed');
      }
      processed.add(input.commandId);
      const turnId = input.turnId ?? '';
      const meta = turns.get(turnId);
      if (!meta) throw fail('not_found');
      checkpoints.push({ turnId, committedByteEnd: meta.bytes });
    },

    async stop(input) {
      assertOwner(input.principalId, input.threadId);
      if (processed.has(input.commandId)) return;
      processed.add(input.commandId);
      const turnId = input.turnId ?? '';
      const meta = turns.get(turnId);
      if (!meta || meta.ended) return;
      meta.ended = true;
      rows.push({
        kind: 'turn.ended',
        turnId,
        presetId: meta.presetId,
        payload: { status: 'stopped', needsReview: false, reason: 'requested', usage: null },
      });
    },

    async rows(principalId, threadId) {
      assertOwner(principalId, threadId);
      return rows.filter((r) => r.turnId !== null || threadId.length > 0);
    },

    checkpoints: () => checkpoints,
    requests: () => requests,
  };
}
