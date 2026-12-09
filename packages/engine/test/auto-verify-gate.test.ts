import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type AutoVerifyConfig, autoVerifyResultPayloadSchema, type Message } from '@usagii/shared';
import { DiskBlobStore } from '../src/blobs/disk-store';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';
import {
  createMemoryProjectSettingsStore,
  createProjectSettingsStore,
} from '../src/db/project-settings-store';
import type { SqliteWorkerClient } from '../src/db/worker-client';
import { type AutoVerifyExec, AutoVerifyRunner } from '../src/orchestrator/auto-verify';
import { DurableChatService, type DurableInboundMessage } from '../src/turns/durable-chat';

const ROOT = '/home/dev/repo';
const CONFIG: AutoVerifyConfig = {
  enabled: true,
  command: 'bun test',
  maxRetries: 2,
  timeoutMs: 60_000,
};

function cmd<T extends DurableInboundMessage['type']>(
  type: T,
  payload: Extract<DurableInboundMessage, { type: T }>['payload'],
): DurableInboundMessage {
  return { v: 1, id: randomUUID(), type, payload } as unknown as DurableInboundMessage;
}

interface AppendCall {
  readonly kind: string;
  readonly idempotencyKey: string;
  readonly payload: Record<string, unknown>;
}

function boot(exitCodes: readonly number[], config: AutoVerifyConfig | null = CONFIG) {
  const appended: AppendCall[] = [];
  const turnOps: { readonly method: string; readonly input: Record<string, unknown> }[] = [];
  const worker = {
    acpOp: async (method: string, input: AppendCall) => {
      if (method === 'appendAcpEvent') appended.push(input);
      return { seq: String(appended.length), deduplicated: false };
    },
    turn: async (method: string, input: Record<string, unknown>) => {
      turnOps.push({ method, input });
      return {};
    },
  } as unknown as SqliteWorkerClient;
  let i = 0;
  const execCalls: string[] = [];
  const exec: AutoVerifyExec = async (input) => {
    execCalls.push(input.command);
    const exitCode = exitCodes[Math.min(i, exitCodes.length - 1)] ?? 0;
    i += 1;
    return {
      exitCode,
      output: exitCode === 0 ? ' 3 pass\n 0 fail\n' : 'error: boom\n 1 fail\n',
      timedOut: false,
    };
  };
  const projectSettingsStore = createMemoryProjectSettingsStore();
  const chat = new DurableChatService({
    worker,
    blobStore: new DiskBlobStore(mkdtempSync(join(tmpdir(), 'av-gate-blobs-'))),
    principalId: 'principal-av',
    profileId: 'profile-av',
    projectSettingsStore,
    autoVerifyRunner: new AutoVerifyRunner({ exec }),
    permissionRulesLoader: () => [],
  });
  const ready = config ? projectSettingsStore.saveSettings(ROOT, config) : Promise.resolve();
  type Gate = (
    input: Record<string, unknown>,
  ) => Promise<{ needsReview: boolean; healPrompt: string | null }>;
  const gate: Gate = async (input) => {
    await ready;
    return (chat as unknown as { runAutoVerifyGate: Gate }).runAutoVerifyGate.call(chat, {
      threadId: '00000000-0000-4000-8000-000000000001',
      turnId: '00000000-0000-4000-8000-000000000002',
      presetId: 'builder',
      worktreeRoot: ROOT,
      attempt: 1,
      canSelfHeal: true,
      didMutateFiles: true,
      signal: new AbortController().signal,
      ...input,
    });
  };
  type Settle = (
    input: Record<string, unknown>,
  ) => Promise<{ stopped: boolean; needsReview: boolean; healPrompt: string | null }>;
  const settle: Settle = async (input) => {
    await ready;
    return (chat as unknown as { settleAutoVerifyGate: Settle }).settleAutoVerifyGate.call(chat, {
      threadId: '00000000-0000-4000-8000-000000000001',
      turnId: '00000000-0000-4000-8000-000000000002',
      presetId: 'builder',
      worktreeRoot: ROOT,
      attempt: 1,
      canSelfHeal: true,
      didMutateFiles: true,
      signal: new AbortController().signal,
      isStopRequested: () => false,
      ...input,
    });
  };
  return { chat, gate, settle, appended, execCalls, projectSettingsStore, turnOps };
}

describe('DurableChatService `Stop` Auto-Verify gate', () => {
  test('read-only turns run nothing and append no receipt', async () => {
    const { gate, appended, execCalls } = boot([0]);
    expect(await gate({ didMutateFiles: false })).toEqual({ needsReview: false, healPrompt: null });
    expect(execCalls).toHaveLength(0);
    expect(appended).toHaveLength(0);
  });

  test('disabled projects run nothing', async () => {
    const { gate, execCalls, appended } = boot([0], null);
    expect(await gate({})).toEqual({ needsReview: false, healPrompt: null });
    expect(execCalls).toHaveLength(0);
    expect(appended).toHaveLength(0);
  });

  test('a passing run appends running + passed receipts and settles cleanly', async () => {
    const { gate, appended, execCalls } = boot([0]);
    expect(await gate({})).toEqual({ needsReview: false, healPrompt: null });
    expect(execCalls).toEqual(['bun test']);
    expect(appended.map((a) => [a.kind, a.payload.status])).toEqual([
      ['auto_verify.result', 'running'],
      ['auto_verify.result', 'passed'],
    ]);
    for (const a of appended) {
      expect(autoVerifyResultPayloadSchema.safeParse(a.payload).success).toBe(true);
    }
    expect(new Set(appended.map((a) => a.idempotencyKey)).size).toBe(2);
  });

  test('a failing run asks for self-heal until maxRetries, then needs review', async () => {
    const { gate, appended } = boot([1]);
    const first = await gate({ attempt: 1 });
    expect(first.needsReview).toBe(false);
    expect(first.healPrompt).toContain('[Auto-Verify]');
    expect(first.healPrompt).toContain('error: boom');
    expect((await gate({ attempt: 2 })).healPrompt).not.toBeNull();
    expect(await gate({ attempt: 3 })).toEqual({ needsReview: true, healPrompt: null });
    const finals = appended.filter((a) => a.payload.status === 'failed');
    expect(finals.map((a) => [a.payload.attempt, a.payload.willRetry])).toEqual([
      [1, true],
      [2, true],
      [3, false],
    ]);
  });

  test('turns that cannot self-heal (retries, no send payload) go straight to review', async () => {
    const { gate, appended } = boot([1]);
    expect(await gate({ canSelfHeal: false })).toEqual({ needsReview: true, healPrompt: null });
    expect(appended.at(-1)?.payload.willRetry).toBe(false);
  });

  test('self-heal dispatch re-sends the original payload with the heal prompt and attempt + 1', async () => {
    const { chat } = boot([1]);
    const sent: DurableInboundMessage[] = [];
    const attempts = (chat as unknown as { selfHealAttempts: Map<string, number> })
      .selfHealAttempts;
    let seenAttempt: number | undefined;
    (
      chat as unknown as { handleCommand: (m: DurableInboundMessage) => Promise<Message> }
    ).handleCommand = async (m) => {
      sent.push(m);
      seenAttempt = (attempts.get(m.id) as { readonly attempt: number } | undefined)?.attempt;
      return { v: 1, id: m.id, type: 'thread.accepted', payload: {} } as unknown as Message;
    };
    const sendPayload = {
      threadId: '00000000-0000-4000-8000-000000000001',
      prompt: 'original',
      presetId: 'builder',
      route: 'acp',
      harnessId: 'claude-code',
      permission: 'full',
      parts: [{ kind: 'text', text: 'original' }],
    };
    (
      chat as unknown as {
        dispatchSelfHealTurn: (t: string, origin: unknown, c: unknown, p: string) => void;
      }
    ).dispatchSelfHealTurn(
      sendPayload.threadId,
      { turnId: 'turn-1', presetId: 'builder', worktreeRootKey: null },
      { attempt: 1, sendPayload },
      'fix it',
    );
    await Promise.resolve();
    expect(sent).toHaveLength(1);
    const msg = sent[0] as Extract<DurableInboundMessage, { type: 'thread.send' }>;
    expect(msg.type).toBe('thread.send');
    expect(msg.payload).toMatchObject({
      prompt: 'fix it',
      harnessId: 'claude-code',
      permission: 'full',
    });
    expect(msg.payload.parts).toBeUndefined();
    expect(seenAttempt).toBe(2);
  });

  test('a refused self-heal launch appends its own receipt for the attempt and needs review', async () => {
    const { chat, gate, appended, turnOps } = boot([1]);
    const turnId = '00000000-0000-4000-8000-000000000002';
    expect((await gate({ attempt: 1, turnId })).healPrompt).not.toBeNull();
    const original = appended.find((a) => a.payload.status === 'failed');
    expect(original?.payload.willRetry).toBe(true);
    (
      chat as unknown as { handleCommand: (m: DurableInboundMessage) => Promise<Message> }
    ).handleCommand = async (m) =>
      ({
        v: 1,
        id: m.id,
        type: 'error',
        payload: { code: 'thread_busy' },
      }) as unknown as Message;
    (
      chat as unknown as {
        dispatchSelfHealTurn: (t: string, origin: unknown, c: unknown, p: string) => void;
      }
    ).dispatchSelfHealTurn(
      '00000000-0000-4000-8000-000000000001',
      { turnId, presetId: 'builder', worktreeRootKey: null },
      { attempt: 1, sendPayload: { threadId: '00000000-0000-4000-8000-000000000001' } },
      'fix it',
    );
    for (let i = 0; i < 20 && turnOps.length === 0; i += 1) await Promise.resolve();
    expect(turnOps.map((op) => [op.method, op.input.needsReview])).toEqual([['finishTurn', true]]);
    const failed = appended.filter((a) => a.payload.status === 'failed');
    expect(failed).toHaveLength(2);
    // Distinct, stable key: the store keeps the original row and appends this one after it.
    expect(failed[1]?.idempotencyKey).not.toBe(failed[0]?.idempotencyKey);
    expect(failed[1]?.idempotencyKey).toBe(`av:${turnId}:1:failed:heal-launch-failed`);
    expect(failed[1]?.payload).toMatchObject({ attempt: 1, willRetry: false });
    expect(autoVerifyResultPayloadSchema.safeParse(failed[1]?.payload).success).toBe(true);
  });

  test('verification waits for workspace writers; an unconfirmed exit is unavailable, never a pass', async () => {
    const { settle, appended, execCalls } = boot([0]);
    let waited = 0;
    expect(
      await settle({
        waitForWriters: async () => {
          waited += 1;
          return false;
        },
      }),
    ).toEqual({ stopped: false, needsReview: true, healPrompt: null });
    expect(waited).toBe(1);
    expect(execCalls).toHaveLength(0);
    expect(appended).toHaveLength(1);
    expect(appended[0]?.payload).toMatchObject({ status: 'failed', willRetry: false });
    expect(String(appended[0]?.payload.summary)).toContain('writer was still running');

    // Confirmed exit: the check runs as usual. No wait at all when nothing will be verified.
    expect((await settle({ waitForWriters: async () => true })).needsReview).toBe(false);
    expect(execCalls).toEqual(['bun test']);
    await settle({
      didMutateFiles: false,
      waitForWriters: async () => {
        waited += 1;
        return false;
      },
    });
    expect(waited).toBe(1);
  });

  test('a self-heal turn is re-verified even when it made no further edits', async () => {
    const { settle, execCalls } = boot([1, 0]);
    expect((await settle({ attempt: 1 })).healPrompt).not.toBeNull();
    expect(await settle({ attempt: 2, didMutateFiles: false })).toEqual({
      stopped: false,
      needsReview: false,
      healPrompt: null,
    });
    expect(execCalls).toEqual(['bun test', 'bun test']);
    // An ordinary turn without edits still skips.
    expect((await settle({ attempt: 1, didMutateFiles: false })).needsReview).toBe(false);
    expect(execCalls).toHaveLength(2);
  });

  test('a self-heal turn without edits that still fails on the last attempt needs review', async () => {
    const { settle } = boot([1]);
    expect(await settle({ attempt: 3, didMutateFiles: false })).toEqual({
      stopped: false,
      needsReview: true,
      healPrompt: null,
    });
  });

  test('a gate error records verification as unavailable and needs review', async () => {
    const { settle, appended, projectSettingsStore } = boot([0]);
    projectSettingsStore.getSettings = async () => {
      throw new Error('db down');
    };
    expect(await settle({})).toEqual({ stopped: false, needsReview: true, healPrompt: null });
    expect(appended).toHaveLength(1);
    expect(appended[0]?.payload).toMatchObject({
      status: 'failed',
      passed: false,
      willRetry: false,
    });
    expect(autoVerifyResultPayloadSchema.safeParse(appended[0]?.payload).success).toBe(true);
  });

  test('a stop requested during verification settles the turn as stopped', async () => {
    const { settle, execCalls } = boot([1]);
    let checks = 0;
    // The first check (after the run) already sees the stop that landed while the command ran.
    const result = await settle({
      isStopRequested: () => {
        checks += 1;
        return execCalls.length > 0;
      },
    });
    expect(result).toEqual({ stopped: true, needsReview: false, healPrompt: null });
    expect(checks).toBeGreaterThan(0);
  });

  test('project.settings.get/set round-trips through the durable handler', async () => {
    const { chat } = boot([0], null);
    const get = await chat.handleCommand(cmd('project.settings.get', { rootPath: 'C:\\repo' }));
    expect(get.type).toBe('project.settings.result');
    expect(get.payload).toMatchObject({
      rootPath: 'C:\\repo',
      isDefault: true,
      autoVerify: { enabled: false },
    });
    const set = await chat.handleCommand(
      cmd('project.settings.set', { rootPath: 'C:\\repo', autoVerify: CONFIG }),
    );
    expect(set.payload).toEqual({ rootPath: 'C:\\repo', autoVerify: CONFIG, isDefault: false });
    const again = await chat.handleCommand(cmd('project.settings.get', { rootPath: 'C:\\repo' }));
    expect(again.payload).toEqual({ rootPath: 'C:\\repo', autoVerify: CONFIG, isDefault: false });
  });
});

describe('ProjectSettingsStore (SQLite, migration v34)', () => {
  test('defaults, validated saves, and corrupt-row fallback', () => {
    const db = new Database(':memory:');
    runMigrations(db, MIGRATIONS);
    const store = createProjectSettingsStore(db, () => 42);
    expect(store.getSettings({ rootPath: ROOT })).toMatchObject({
      isDefault: true,
      autoVerify: { enabled: false },
    });
    expect(store.saveSettings({ rootPath: ROOT, autoVerify: CONFIG })).toEqual({
      rootPath: ROOT,
      autoVerify: CONFIG,
      isDefault: false,
    });
    expect(store.getSettings({ rootPath: ROOT }).autoVerify).toEqual(CONFIG);
    expect(() =>
      store.saveSettings({ rootPath: ROOT, autoVerify: { ...CONFIG, maxRetries: 9 } }),
    ).toThrow();
    expect(store.getSettings({ rootPath: ROOT }).autoVerify).toEqual(CONFIG);
    db.run(`UPDATE project_settings SET auto_verify_json = '{bad' WHERE root_path = ?1`, [ROOT]);
    expect(store.getSettings({ rootPath: ROOT })).toMatchObject({
      isDefault: false,
      autoVerify: { enabled: false },
    });
    db.close();
  });
});
