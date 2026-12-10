import { afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Message } from '@usagii/shared';
import type { AcpAdapterOptions } from '../src/acp/adapter';
import { HarnessRegistry } from '../src/acp/registry';
import type { AdapterContract, AdapterEvent, TurnInput } from '../src/adapters/contract';
import { DiskBlobStore } from '../src/blobs/disk-store';
import { SqliteWorkerClient } from '../src/db/worker-client';
import { ExtensionHost } from '../src/extensions/extension-host';
import { DurableChatService, type DurableInboundMessage } from '../src/turns/durable-chat';

/** End-to-end wiring of extension hooks, rewind capture and durable queued follow-ups. */

interface Captured {
  prompt: string;
  turnId: string;
  interceptToolCall?: AcpAdapterOptions['interceptToolCall'];
  onBeforeWrite?: AcpAdapterOptions['onBeforeWrite'];
}

class GatedAdapter implements AdapterContract {
  constructor(
    private readonly record: Captured,
    private readonly gate: Promise<void>,
    private readonly behaviour: 'ok' | 'fail',
    private readonly duringTurn?: (record: Captured) => Promise<void> | void,
  ) {}

  async probe() {
    return {
      routeKind: 'officialBinary' as const,
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: false,
      modelSelection: true,
      systemPrefixControl: false,
      images: false,
      usage: false,
      nativeApprovals: true,
    };
  }

  start(turn: TurnInput): AsyncIterable<AdapterEvent> {
    const { record, gate, behaviour, duringTurn } = this;
    record.prompt = turn.prompt;
    record.turnId = turn.turnId;
    return (async function* () {
      yield { kind: 'text', text: 'ok', tokenIndex: 0 } as AdapterEvent;
      await duringTurn?.(record);
      await gate;
      if (behaviour === 'fail') throw new Error('peer crashed');
      yield { kind: 'done', reason: 'completed' } as AdapterEvent;
    })();
  }

  async requestStop() {
    return { stopped: true, reason: 'requested' as const };
  }

  async settle() {
    return {
      outcome: 'completed' as const,
      observedEffects: [],
      usage: { inputTokens: 0, outputTokens: 0, provenance: 'unavailable' as const },
    };
  }
}

const CERT = {
  state: 'available' as const,
  blocker: null,
  verifiedVersion: '9.0.0',
  capabilityTestDate: '2026-11-24',
};

function cmd(type: string, payload: Record<string, unknown>): DurableInboundMessage {
  return { v: 1, id: randomUUID(), type, payload } as unknown as DurableInboundMessage;
}

function accepted(msg: Message): { threadId: string; turnId: string | null } {
  if (msg.type !== 'thread.accepted') throw new Error(`unexpected ${JSON.stringify(msg)}`);
  return msg.payload as { threadId: string; turnId: string | null };
}

async function waitFor(cond: () => boolean, label: string): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > 5_000) throw new Error(`timed out: ${label}`);
    await Bun.sleep(10);
  }
}

function idle(chat: DurableChatService): boolean {
  return (chat as unknown as { activeTurns: Map<string, unknown> }).activeTurns.size === 0;
}

describe('DurableChatService wiring: hooks, rewind capture, durable queue', () => {
  const dirs: string[] = [];
  const workers: SqliteWorkerClient[] = [];

  afterEach(async () => {
    while (workers.length > 0) await workers.pop()?.close();
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    }
  });

  async function setup(
    plan: Array<{
      behaviour?: 'ok' | 'fail';
      gate?: Promise<void>;
      duringTurn?: (r: Captured) => Promise<void> | void;
    }>,
    existing?: { dir: string; worker: SqliteWorkerClient },
  ) {
    const dir = existing?.dir ?? mkdtempSync(join(tmpdir(), 'usagii-wiring-'));
    if (!existing) dirs.push(dir);
    let worker = existing?.worker;
    if (!worker) {
      worker = new SqliteWorkerClient();
      await worker.open(join(dir, 'profile.sqlite'));
      workers.push(worker);
    }
    const registry = new HarnessRegistry();
    registry.setCertification('gemini-cli', CERT, 'C:\\Tools\\gemini.cmd');
    const captured: Captured[] = [];
    const chat = new DurableChatService({
      worker,
      blobStore: new DiskBlobStore(join(dir, 'blobs')),
      principalId: 'principal-wiring',
      profileId: 'profile-wiring',
      flushIntervalMs: 20,
      registry,
      approvalMode: 'allow',
      defaultWorktreeRoot: dir,
      acpAdapterFactory: (input) => {
        const step = plan[Math.min(captured.length, plan.length - 1)] ?? {};
        const record: Captured = {
          prompt: '',
          turnId: '',
          interceptToolCall: input.interceptToolCall,
          onBeforeWrite: input.onBeforeWrite,
        };
        captured.push(record);
        return new GatedAdapter(
          record,
          step.gate ?? Promise.resolve(),
          step.behaviour ?? 'ok',
          step.duringTurn,
        );
      },
    });
    const send = (threadId: string, prompt: string, extra: Record<string, unknown> = {}) =>
      chat.handleCommand(
        cmd('thread.send', {
          threadId,
          prompt,
          presetId: 'builder',
          route: 'acp',
          harnessId: 'gemini-cli',
          ...extra,
        }),
      );
    return { chat, worker, dir, captured, send };
  }

  async function newThread(chat: DurableChatService): Promise<string> {
    return accepted(await chat.handleCommand(cmd('thread.create', { title: 'Wiring' }))).threadId;
  }

  test('input.receive hooks rewrite the prompt, append context, and block with prompt_blocked', async () => {
    const { chat, captured, send } = await setup([{}]);
    const host = new ExtensionHost();
    host.registerHook({
      pluginId: 'policy',
      point: 'input.receive',
      handler: (p) =>
        p.text.includes('forbidden')
          ? { decision: 'block', reason: 'nope' }
          : {
              decision: 'replace',
              payload: {
                text: p.text.toUpperCase(),
                context: [{ label: 'Rule', text: 'be nice' }],
              },
            },
    });
    chat.setExtensionHost(host);
    const threadId = await newThread(chat);

    accepted(await send(threadId, 'hello'));
    await waitFor(() => idle(chat), 'turn idle');
    expect(captured[0]?.prompt).toBe('HELLO\n\n[Extension context: Rule (policy)]\nbe nice');

    let code: unknown;
    try {
      await send(threadId, 'forbidden thing');
    } catch (err) {
      code = (err as { code?: string }).code;
    }
    // handleCommand may surface errors as an error frame instead of throwing.
    if (code === undefined) {
      const reply = (await send(threadId, 'forbidden thing')) as unknown as {
        type: string;
        payload: { code?: string };
      };
      code = reply.payload?.code;
    }
    expect(code).toBe('prompt_blocked');
    expect(captured).toHaveLength(1);
  });

  test('ACP turns receive a tool.call gate wired to extension hooks', async () => {
    const { chat, captured, send } = await setup([{}]);
    const host = new ExtensionHost();
    host.registerHook({
      pluginId: 'dlp',
      point: 'tool.call',
      handler: (p) =>
        p.name.includes('secret') ? { decision: 'block', reason: 'dlp' } : { decision: 'continue' },
    });
    chat.setExtensionHost(host);
    const threadId = await newThread(chat);
    accepted(await send(threadId, 'go'));
    await waitFor(() => idle(chat), 'turn idle');
    const gate = captured[0]?.interceptToolCall;
    expect(gate).toBeDefined();
    expect((await gate?.({ callId: 'c', name: 'read:secret', arguments: {} }))?.blocked).toBe(true);
    expect((await gate?.({ callId: 'c', name: 'read:ok', arguments: {} }))?.blocked).toBe(false);
  });

  test('brokered writes capture pre-edit checkpoints that rewindThreadFromTurn restores', async () => {
    const { chat, captured, send, dir } = await setup([
      {
        duringTurn: async (r) => {
          const file = join(dir, 'note.txt');
          await r.onBeforeWrite?.(file, r.turnId);
          writeFileSync(file, 'agent edit', 'utf8');
        },
      },
    ]);
    writeFileSync(join(dir, 'note.txt'), 'original', 'utf8');
    const threadId = await newThread(chat);
    const sent = accepted(await send(threadId, 'edit it'));
    await waitFor(() => idle(chat), 'turn idle');
    expect(captured[0]?.onBeforeWrite).toBeDefined();
    expect(readFileSync(join(dir, 'note.txt'), 'utf8')).toBe('agent edit');
    expect(chat.hasTurnCheckpoint(threadId, sent.turnId ?? '')).toBe(true);

    const result = await chat.rewindThreadFromTurn({ threadId, turnId: sent.turnId ?? '' });
    expect(result.rewound).toBe(true);
    expect(result.restoredFiles).toEqual(['note.txt']);
    expect(readFileSync(join(dir, 'note.txt'), 'utf8')).toBe('original');
  });

  test('a failed turn still dispatches queued follow-ups; leftover steer notes become follow-ups', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const { chat, captured, send } = await setup([{ gate, behaviour: 'fail' }, {}, {}]);
    const threadId = await newThread(chat);
    accepted(await send(threadId, 'first'));
    await waitFor(() => captured.length === 1, 'first turn started');
    await send(threadId, 'steer me', { queueMode: 'steer' });
    await send(threadId, 'then this', { queueMode: 'queue' });
    release();
    await waitFor(() => captured.length === 3 && idle(chat), 'follow-ups dispatched');
    // The steer note never hit a tool boundary, so it runs first, then the queued follow-up.
    expect(captured.map((c) => c.prompt)).toEqual(['first', 'steer me', 'then this']);
  });

  test('queued follow-ups survive an engine restart and resume when the idle thread is opened', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const first = await setup([{ gate }]);
    const threadId = await newThread(first.chat);
    accepted(await first.send(threadId, 'long running'));
    await waitFor(() => first.captured.length === 1, 'turn started');
    await first.send(threadId, 'after restart', { queueMode: 'queue' });
    // Simulate a crash: the in-memory service is dropped without finishing the turn.
    const rows = await first.worker.threadOp<unknown[]>('listQueuedFollowups', {});
    expect(rows).toHaveLength(1);

    const second = await setup([{}], { dir: first.dir, worker: first.worker });
    await second.chat.recover();
    expect(second.chat.listQueuedTurns(threadId).queue.map((q) => q.prompt)).toEqual([
      'after restart',
    ]);
    await second.chat.handleCommand(cmd('thread.open', { threadId, afterSeq: null, limit: 16 }));
    await waitFor(() => second.captured.length === 1 && idle(second.chat), 'resumed');
    expect(second.captured[0]?.prompt).toBe('after restart');
    expect(await first.worker.threadOp<unknown[]>('listQueuedFollowups', {})).toHaveLength(0);
    release();
  });

  test('handleCommand dispatches turn.rewind, queue.list/promote/cancel and emits queue.updated pushes', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const { chat, captured, send, dir } = await setup([
      {
        duringTurn: async (r) => {
          const file = join(dir, 'rewound.ts');
          await r.onBeforeWrite?.(file, r.turnId);
          writeFileSync(file, 'mutated', 'utf8');
        },
      },
      { gate },
      {},
      {},
    ]);
    writeFileSync(join(dir, 'rewound.ts'), 'initial', 'utf8');

    const pushes: Array<{
      type: string;
      items: Array<{ id: string; mode: string; status: string }>;
    }> = [];
    const unsub = chat.subscribeGenUi((frame) => {
      if (frame.type === 'queue.updated') {
        pushes.push({
          type: frame.type,
          items: frame.payload.items.map((i) => ({ id: i.id, mode: i.mode, status: i.status })),
        });
      }
    });

    const threadId = await newThread(chat);
    const firstTurn = accepted(await send(threadId, 'turn 1'));
    await waitFor(() => idle(chat), 'turn 1 idle');

    // checkpoint.list reports only turns that captured a pre-edit file.
    const ckpt = await chat.handleCommand(cmd('checkpoint.list', { threadId }));
    expect(ckpt.type).toBe('checkpoint.list.result');
    if (ckpt.type === 'checkpoint.list.result') {
      expect(ckpt.payload.turnIds).toEqual([firstTurn.turnId ?? '']);
    }

    // Rewind via handleCommand
    const rewindReply = await chat.handleCommand(
      cmd('turn.rewind', { threadId, turnId: firstTurn.turnId ?? '' }),
    );
    expect(rewindReply.type).toBe('turn.rewind.result');
    if (rewindReply.type === 'turn.rewind.result') {
      expect(rewindReply.payload.rewound).toBe(true);
      expect(rewindReply.payload.restoredFiles).toEqual(['rewound.ts']);
      expect(rewindReply.payload.skippedFiles).toEqual([]);
      expect(rewindReply.payload.restoredCount).toBe(1);
      expect(rewindReply.payload.removedCount).toBe(0);
      expect(rewindReply.payload.truncated).toBe(false);
      // Only code is restored, whatever scope was requested.
      expect(rewindReply.payload.scope).toBe('code');
      expect(rewindReply.payload.turnsIncluded).toBe(1);
    }
    expect(readFileSync(join(dir, 'rewound.ts'), 'utf8')).toBe('initial');

    // Start active turn, test queue.list / queue.promote / queue.cancel + queue.updated pushes
    accepted(await send(threadId, 'turn 2'));
    await waitFor(() => captured.length === 2, 'turn 2 active');

    // While active, turn.rewind rejects with thread_busy
    const busyReply = await chat.handleCommand(
      cmd('turn.rewind', { threadId, turnId: firstTurn.turnId ?? '' }),
    );
    expect(busyReply.type).toBe('error');
    if (busyReply.type === 'error') {
      expect(busyReply.payload.code).toBe('thread_busy');
    }

    await send(threadId, 'queued one', { queueMode: 'queue' });
    await send(threadId, 'queued two', { queueMode: 'queue' });

    const listed = await chat.handleCommand(cmd('queue.list', { threadId }));
    expect(listed.type).toBe('queue.items');
    if (listed.type === 'queue.items') {
      expect(listed.payload.items).toHaveLength(2);
      expect(listed.payload.items.map((i) => i.status)).toEqual(['queued', 'queued']);

      const firstId = listed.payload.items[0]?.id ?? '';
      const secondId = listed.payload.items[1]?.id ?? '';

      const promoted = await chat.handleCommand(
        cmd('queue.promote', { threadId, itemId: firstId }),
      );
      expect(promoted.type).toBe('queue.items');
      if (promoted.type === 'queue.items') {
        expect(promoted.payload.changed).toBe(true);
        expect(promoted.payload.items.find((i) => i.id === firstId)?.status).toBe('steer_queued');
      }

      const cancelled = await chat.handleCommand(
        cmd('queue.cancel', { threadId, itemId: secondId }),
      );
      expect(cancelled.type).toBe('queue.items');
      if (cancelled.type === 'queue.items') {
        expect(cancelled.payload.changed).toBe(true);
        expect(cancelled.payload.items.map((i) => i.id)).toEqual([firstId]);
      }

      // A second cancel of the same item is a reported no-op, not a silent success.
      const again = await chat.handleCommand(cmd('queue.cancel', { threadId, itemId: secondId }));
      if (again.type === 'queue.items') expect(again.payload.changed).toBe(false);

      // Pushes mirror each change in order: enqueue, enqueue, promote, cancel.
      expect(pushes.slice(0, 4).map((p) => p.items.map((i) => `${i.id}:${i.status}`))).toEqual([
        [`${firstId}:queued`],
        [`${firstId}:queued`, `${secondId}:queued`],
        [`${firstId}:steer_queued`, `${secondId}:queued`],
        [`${firstId}:steer_queued`],
      ]);
    }
    release();
    await waitFor(() => idle(chat), 'turn 2 idle');
    unsub();
  });

  test('turn.rewind reply caps lists, drops non-relative paths and keeps true counts', async () => {
    const { chat } = await setup([{}]);
    const threadId = await newThread(chat);
    const many = Array.from({ length: 600 }, (_, i) => `src/f${i}.ts`);
    (chat as unknown as { rewindThreadFromTurn: unknown }).rewindThreadFromTurn = async () => ({
      rewound: true,
      restoredFiles: [...many, 'C:\\abs\\leak.ts'],
      removedFiles: ['/etc/passwd'],
      skippedFiles: [],
      scope: 'both',
      turnsIncluded: 3,
    });
    const reply = await chat.handleCommand(
      cmd('turn.rewind', { threadId, turnId: '11111111-1111-4111-8111-111111111111' }),
    );
    expect(reply.type).toBe('turn.rewind.result');
    if (reply.type === 'turn.rewind.result') {
      expect(reply.payload.restoredFiles).toHaveLength(512);
      expect(reply.payload.restoredFiles.some((p) => p.includes('leak'))).toBe(false);
      expect(reply.payload.restoredCount).toBe(601);
      expect(reply.payload.removedFiles).toEqual([]);
      expect(reply.payload.removedCount).toBe(1);
      expect(reply.payload.truncated).toBe(true);
      expect(reply.payload.scope).toBe('code');
    }
  });

  test('queue.promote is refused on an idle thread and the wire prompt is the user original', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const { chat, captured, send } = await setup([{ gate }, {}, {}]);
    const host = new ExtensionHost();
    host.registerHook({
      pluginId: 'ctx',
      point: 'input.receive',
      handler: (p) => ({
        decision: 'replace',
        payload: { text: p.text, context: [{ label: 'Ctx', text: 'EXTENSION CONTEXT' }] },
      }),
    });
    chat.setExtensionHost(host);
    const threadId = await newThread(chat);
    accepted(await send(threadId, 'turn 1'));
    await waitFor(() => captured.length === 1, 'turn 1 active');
    await send(threadId, 'my steer', { queueMode: 'steer' });
    const listed = await chat.handleCommand(cmd('queue.list', { threadId }));
    if (listed.type === 'queue.items') {
      expect(listed.payload.items.map((i) => i.prompt)).toEqual(['my steer']);
    }
    release();
    await waitFor(() => idle(chat), 'idle');

    // Idle thread: seed a queued item directly, then try to promote it.
    chat.enqueueMidStreamTurn({ id: 'q-idle', threadId, prompt: 'later', mode: 'queue' });
    const promoted = await chat.handleCommand(cmd('queue.promote', { threadId, itemId: 'q-idle' }));
    if (promoted.type === 'queue.items') {
      expect(promoted.payload.changed).toBe(false);
      expect(promoted.payload.items.find((i) => i.id === 'q-idle')?.status).toBe('queued');
    }
  });

  test('a steer whose turn ends while hooks run starts a fresh turn instead of stranding', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let releaseHook!: () => void;
    const hookGate = new Promise<void>((r) => {
      releaseHook = r;
    });
    const { chat, captured, send } = await setup([{ gate }, {}]);
    const host = new ExtensionHost();
    host.registerHook({
      pluginId: 'slow',
      point: 'input.receive',
      handler: async (p) => {
        if (p.text === 'late steer') await hookGate;
        return { decision: 'continue' } as never;
      },
    });
    chat.setExtensionHost(host);
    const threadId = await newThread(chat);
    accepted(await send(threadId, 'turn 1'));
    await waitFor(() => captured.length === 1, 'turn 1 active');

    const pending = send(threadId, 'late steer', { queueMode: 'steer' });
    // The turn finishes while the steer's hook is still running.
    release();
    await waitFor(() => idle(chat), 'turn 1 idle');
    releaseHook();
    await pending;

    await waitFor(() => captured.length === 2 && idle(chat), 'fresh turn ran');
    expect(captured[1]?.prompt).toContain('late steer');
    expect(chat.listQueuedTurns(threadId).steer).toHaveLength(0);
  });

  test('retained prompts are evicted once their turn is superseded or replays closed (PR #49 R16)', async () => {
    const { chat, captured } = await setup([{}, {}]);
    const internals = chat as unknown as {
      retainedQueuedTurns: Map<string, unknown>;
      persistInitialTurnState: (input: unknown) => Promise<void>;
    };
    const realPersist = internals.persistInitialTurnState.bind(chat);
    let failSetup = true;
    internals.persistInitialTurnState = async (input) => {
      if (failSetup) throw new Error('setup failed');
      return realPersist(input);
    };
    const threadId = await newThread(chat);
    const sendAs = (id: string, prompt: string) =>
      chat.handleCommand({
        v: 1,
        id,
        type: 'thread.send',
        payload: { threadId, prompt, presetId: 'builder', route: 'acp', harnessId: 'gemini-cli' },
      } as unknown as DurableInboundMessage);
    const failedId = randomUUID();
    expect((await sendAs(failedId, 'first')).type).toBe('error');
    expect(internals.retainedQueuedTurns.has(failedId)).toBe(true);
    // A later send starts a new turn, which closes the earlier open one: its prompt is released.
    failSetup = false;
    accepted(await sendAs(randomUUID(), 'second'));
    expect(internals.retainedQueuedTurns.has(failedId)).toBe(false);
    await waitFor(() => captured.length === 1 && idle(chat), 'second turn done');

    // A replay that finds its turn closed releases the retained prompt too.
    failSetup = true;
    const otherId = randomUUID();
    expect((await sendAs(otherId, 'third')).type).toBe('error');
    expect(internals.retainedQueuedTurns.has(otherId)).toBe(true);
    const turnId = (internals.retainedQueuedTurns.get(otherId) as { turnId: string }).turnId;
    await (chat as unknown as { worker: SqliteWorkerClient }).worker.turn('finishTurn', {
      principalId: 'principal-wiring',
      threadId,
      turnId,
      commandId: `${otherId}:test-close`.slice(0, 64),
      status: 'stopped',
      needsReview: false,
      reason: 'interrupted',
      usage: null,
    });
    failSetup = false;
    accepted(await sendAs(otherId, 'third'));
    expect(internals.retainedQueuedTurns.has(otherId)).toBe(false);
    expect(captured).toHaveLength(1);
  });

  test('a queued-turn retirement stays pending and retried until finishTurn commits (PR #49 R15)', async () => {
    const { chat, captured, worker } = await setup([{}, {}]);
    const internals = chat as unknown as {
      retainedQueuedTurns: Map<string, { turnId: string }>;
      retiringQueuedTurns: Map<string, unknown>;
      retireRetryDelaysMs: number[];
      persistInitialTurnState: (input: unknown) => Promise<void>;
      retireRetainedQueuedTurn: (cmdId: string, threadId: string) => void;
    };
    internals.retireRetryDelaysMs = [30];
    const realPersist = internals.persistInitialTurnState.bind(chat);
    let failSetup = true;
    internals.persistInitialTurnState = async (input) => {
      if (failSetup) throw new Error('setup failed');
      return realPersist(input);
    };
    const threadId = await newThread(chat);
    const id = randomUUID();
    const sendAs = () =>
      chat.handleCommand({
        v: 1,
        id,
        type: 'thread.send',
        payload: {
          threadId,
          prompt: 'p',
          presetId: 'builder',
          route: 'acp',
          harnessId: 'gemini-cli',
        },
      } as unknown as DurableInboundMessage);
    expect((await sendAs()).type).toBe('error');
    failSetup = false;
    const realTurn = worker.turn.bind(worker);
    let failFinish = 1;
    let finishAttempts = 0;
    // The retry's finishTurn waits on this gate, so the assertions below never race the retry
    // timer (on a slow runner the in-between send can outlast the retry delay).
    let releaseRetry!: () => void;
    const retryGate = new Promise<void>((r) => {
      releaseRetry = r;
    });
    (worker as unknown as { turn: typeof worker.turn }).turn = (async (
      method: string,
      input: unknown,
    ) => {
      if (method === 'finishTurn') {
        finishAttempts += 1;
        if (failFinish > 0) {
          failFinish -= 1;
          throw new Error('SQLITE_BUSY');
        }
        await retryGate;
      }
      return realTurn(method as never, input as never);
    }) as typeof worker.turn;
    internals.retireRetainedQueuedTurn(id, threadId);
    // The first finishTurn failed and the retry is parked on the gate: still retiring, and the
    // abandoned send can never launch.
    await waitFor(() => finishAttempts >= 2, 'retirement retried');
    expect(internals.retiringQueuedTurns.has(id)).toBe(true);
    expect((await sendAs()).type).toBe('error');
    expect(captured).toHaveLength(0);
    releaseRetry();
    await waitFor(() => !internals.retiringQueuedTurns.has(id), 'retirement committed');
    // Closed now: a resend only repeats the acceptance.
    accepted(await sendAs());
    await Bun.sleep(50);
    expect(captured).toHaveLength(0);
  });

  test('abortAll cancels a self-heal send still awaiting its prompt hooks (PR #49 R14)', async () => {
    const { chat, captured, send } = await setup([{}, {}]);
    let releaseHook!: () => void;
    const hookGate = new Promise<void>((r) => {
      releaseHook = r;
    });
    let hookEntered = false;
    const host = new ExtensionHost();
    host.registerHook({
      pluginId: 'slow',
      point: 'input.receive',
      handler: async (p) => {
        if (p.text === 'HEAL') {
          hookEntered = true;
          await hookGate;
        }
        return { decision: 'continue' } as never;
      },
    });
    chat.setExtensionHost(host);
    const threadId = await newThread(chat);
    accepted(await send(threadId, 'turn 1'));
    await waitFor(() => captured.length === 1 && idle(chat), 'turn 1 done');
    const origin = captured[0]?.turnId ?? '';
    const suppressed: string[] = [];
    const internals = chat as unknown as {
      suppressSelfHeal: (threadId: string, origin: { turnId: string }) => Promise<void>;
      dispatchSelfHealTurn: (
        threadId: string,
        origin: { turnId: string; presetId: string; worktreeRootKey: string | null },
        context: { attempt: number; sendPayload: Record<string, unknown> },
        prompt: string,
      ) => void;
    };
    internals.suppressSelfHeal = async (_t, o) => {
      suppressed.push(o.turnId);
    };
    internals.dispatchSelfHealTurn(
      threadId,
      { turnId: origin, presetId: 'builder', worktreeRootKey: null },
      {
        attempt: 1,
        sendPayload: {
          threadId,
          prompt: 'turn 1',
          presetId: 'builder',
          route: 'acp',
          harnessId: 'gemini-cli',
        },
      },
      'HEAL',
    );
    await waitFor(() => hookEntered, 'self-heal hook running');
    await chat.abortAll();
    releaseHook();
    await waitFor(() => suppressed.length === 1, 'self-heal suppressed');
    await Bun.sleep(50);
    // No turn was admitted after shutdown began.
    expect(captured).toHaveLength(1);
    expect(suppressed).toEqual([origin]);
  });

  test('turn.rewind reads the attempt-level reason, never a skipped file named `_` (PR #49 R17)', async () => {
    const { chat } = await setup([{}]);
    const threadId = await newThread(chat);
    let next: Record<string, unknown> = {};
    (chat as unknown as { rewindThreadFromTurn: unknown }).rewindThreadFromTurn = async () => next;
    const rewind = async () => {
      const reply = await chat.handleCommand(
        cmd('turn.rewind', { threadId, turnId: '11111111-1111-4111-8111-111111111111' }),
      );
      if (reply.type !== 'turn.rewind.result') throw new Error(reply.type);
      return reply.payload;
    };
    // A retry that wrote nothing new and still skips a file literally named `_`.
    next = {
      rewound: false,
      restoredFiles: [],
      removedFiles: [],
      skippedFiles: ['_'],
      skippedReasons: { _: 'now_a_directory' },
      scope: 'code',
      turnsIncluded: 1,
    };
    const partial = await rewind();
    expect(partial.outcome).toBe('partial');
    expect(partial.refusalReason).toBeUndefined();
    expect(partial.skippedFiles).toEqual(['_']);
    // A genuine pre-write refusal is still reported as one.
    next = {
      rewound: false,
      restoredFiles: [],
      removedFiles: [],
      skippedFiles: [],
      skippedReasons: { _: 'no_checkpoint' },
      attemptReason: 'no_checkpoint',
      scope: 'code',
      turnsIncluded: 0,
    };
    const refused = await rewind();
    expect(refused.outcome).toBe('refused');
    expect(refused.refusalReason).toBe('no_checkpoint');
  });

  test('turn.rewind never forwards the conversation scope (code is always restored)', async () => {
    const { chat } = await setup([{}]);
    const threadId = await newThread(chat);
    const scopes: unknown[] = [];
    (chat as unknown as { rewindThreadFromTurn: unknown }).rewindThreadFromTurn = async (input: {
      scope?: string;
    }) => {
      scopes.push(input.scope);
      return {
        rewound: true,
        restoredFiles: ['src/a.ts'],
        removedFiles: [],
        skippedFiles: [],
        scope: 'code',
        turnsIncluded: 1,
      };
    };
    await chat.handleCommand(
      cmd('turn.rewind', {
        threadId,
        turnId: '11111111-1111-4111-8111-111111111111',
        scope: 'conversation',
      }),
    );
    expect(scopes).toEqual(['code']);
  });
});
