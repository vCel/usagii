import { afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Message } from '@usagii/shared';
import { HarnessRegistry } from '../src/acp/registry';
import type { AdapterContract, AdapterEvent, UsageReport } from '../src/adapters/contract';
import { DiskBlobStore } from '../src/blobs/disk-store';
import { SqliteWorkerClient } from '../src/db/worker-client';
import {
  type DurableChatOptions,
  DurableChatService,
  type DurableInboundMessage,
} from '../src/turns/durable-chat';

class ReplyAdapter implements AdapterContract {
  readonly sessionId = `sess-${randomUUID().slice(0, 8)}`;
  async probe() {
    return {
      routeKind: 'officialBinary' as const,
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: true,
      modelSelection: false,
      systemPrefixControl: false,
      images: false,
      usage: true,
      nativeApprovals: true,
    };
  }
  async *start(): AsyncGenerator<AdapterEvent> {
    yield { kind: 'text', text: 'ok', tokenIndex: 0 };
  }
  async requestStop() {
    return { stopped: true, reason: 'requested' as const };
  }
  async settle() {
    const usage: UsageReport = { inputTokens: 1, outputTokens: 1, provenance: 'reported' };
    return { outcome: 'completed' as const, observedEffects: [], usage };
  }
}

const CERT = (verifiedVersion: string) => ({
  state: 'available' as const,
  blocker: null,
  verifiedVersion,
  capabilityTestDate: '2026-12-02',
});

function cmd<T extends DurableInboundMessage['type']>(
  type: T,
  payload: Extract<DurableInboundMessage, { type: T }>['payload'],
): DurableInboundMessage {
  return { v: 1, id: randomUUID(), type, payload } as unknown as DurableInboundMessage;
}

function errorCode(msg: Message): string {
  return msg.type === 'error' ? (msg.payload as { code: string }).code : `not-error:${msg.type}`;
}

function threadIdOf(msg: Message): string {
  if (msg.type !== 'thread.accepted') throw new Error(`unexpected ${msg.type}`);
  return (Reflect.get(msg, 'payload') as { threadId: string }).threadId;
}

async function waitIdle(chat: DurableChatService): Promise<void> {
  const internals = chat as unknown as { activeTurns: Map<string, unknown> };
  const start = Date.now();
  while (internals.activeTurns.size > 0) {
    if (Date.now() - start > 5_000) throw new Error('waitIdle timed out');
    await Bun.sleep(10);
  }
}

describe('vendor subscription launch gate', () => {
  const dirs: string[] = [];
  const workers: SqliteWorkerClient[] = [];

  afterEach(async () => {
    while (workers.length > 0) await workers.pop()?.close();
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    }
  });

  async function setup() {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-sub-gate-'));
    dirs.push(dir);
    const worker = new SqliteWorkerClient();
    await worker.open(join(dir, 'profile.sqlite'));
    workers.push(worker);
    const registry = new HarnessRegistry();
    registry.setCertification('codex', CERT('0.50.0'), 'C:\\Tools\\codex.exe');
    registry.setCertification('gemini-cli', CERT('0.70.0'), 'C:\\Tools\\gemini.cmd');
    let launches = 0;
    const chat = new DurableChatService({
      worker,
      blobStore: new DiskBlobStore(join(dir, 'blobs')),
      principalId: 'principal-sub-gate',
      profileId: 'profile-sub-gate',
      flushIntervalMs: 20,
      registry,
      defaultWorktreeRoot: dir,
      acpAdapterFactory: () => {
        launches += 1;
        return new ReplyAdapter();
      },
    } as DurableChatOptions);
    const threadId = threadIdOf(
      await chat.handleCommand(cmd('thread.create', { title: 'Gate thread' })),
    );
    const setEnabled = (providerId: string, enabled: boolean) =>
      worker.providerOp('setProviderEnabled', { providerId, enabled });
    return { chat, worker, threadId, setEnabled, launches: () => launches };
  }

  test('a send on a disabled subscription harness is refused before launch', async () => {
    const { chat, threadId, setEnabled, launches } = await setup();
    await setEnabled('chatgpt-subscription', false);
    expect(
      errorCode(
        await chat.handleCommand(
          cmd('thread.send', {
            threadId,
            prompt: 'hello',
            presetId: 'builder',
            route: 'acp',
            harnessId: 'codex',
          }),
        ),
      ),
    ).toBe('harness_unavailable');
    expect(launches()).toBe(0);
  });

  test('an unreadable provider list refuses a subscription harness (fail closed)', async () => {
    const { chat, worker, threadId, launches } = await setup();
    const original = worker.providerOp.bind(worker);
    (worker as unknown as { providerOp: typeof worker.providerOp }).providerOp = (async (
      op: string,
      payload?: unknown,
    ) => {
      if (op === 'listProviders') throw new Error('disk unreadable');
      return original(op, payload);
    }) as typeof worker.providerOp;
    expect(
      errorCode(
        await chat.handleCommand(
          cmd('thread.send', {
            threadId,
            prompt: 'hello',
            presetId: 'builder',
            route: 'acp',
            harnessId: 'codex',
          }),
        ),
      ),
    ).toBe('harness_unavailable');
    expect(launches()).toBe(0);
  });

  test('a switch onto a disabled subscription is refused before the source turn is touched', async () => {
    const { chat, threadId, setEnabled } = await setup();
    await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'work on gemini',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'gemini-cli',
      }),
    );
    await waitIdle(chat);
    await setEnabled('chatgpt-subscription', false);
    expect(
      errorCode(
        await chat.handleCommand(
          cmd('harness.switch', { threadId, targetRoute: 'acp', targetHarnessId: 'codex' }),
        ),
      ),
    ).toBe('harness_unavailable');
  });

  test('an enabled subscription harness still launches', async () => {
    const { chat, threadId, launches } = await setup();
    await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'hello',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'codex',
      }),
    );
    await waitIdle(chat);
    expect(launches()).toBe(1);
  });
});
