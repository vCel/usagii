import { afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Message } from '@usagii/shared';
import { hydrateStoredHandoffPacket } from '../src/acp/handoff';
import { HarnessRegistry } from '../src/acp/registry';
import type { AdapterContract, AdapterEvent, UsageReport } from '../src/adapters/contract';
import { DiskBlobStore } from '../src/blobs/disk-store';
import type { StoredHandoffPacket } from '../src/db/acp-store';
import { SqliteWorkerClient } from '../src/db/worker-client';
import type { GitService } from '../src/git/service';
import { DurableChatService, type DurableInboundMessage } from '../src/turns/durable-chat';
import { type WorkspaceInboundMessage, WorkspaceService } from '../src/workspace/service';

const THREAD_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

class SimpleAcpAdapter implements AdapterContract {
  readonly sessionId = 'sess-opencode-1';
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
    yield { kind: 'text', text: 'Completed edit', tokenIndex: 0 };
  }
  async requestStop() {
    return { stopped: true, reason: 'requested' as const };
  }
  async settle() {
    const usage: UsageReport = { inputTokens: 8, outputTokens: 8, provenance: 'reported' };
    return { outcome: 'completed' as const, observedEffects: [], usage };
  }
}

function cmd<T extends DurableInboundMessage['type']>(
  type: T,
  payload: Extract<DurableInboundMessage, { type: T }>['payload'],
): DurableInboundMessage {
  return { v: 1, id: randomUUID(), type, payload } as unknown as DurableInboundMessage;
}

async function waitIdle(chat: DurableChatService): Promise<void> {
  const internals = chat as unknown as { activeTurns: Map<string, unknown> };
  const start = Date.now();
  while (internals.activeTurns.size > 0) {
    if (Date.now() - start > 5_000) throw new Error('waitIdle timed out');
    await Bun.sleep(10);
  }
}

describe('Thread-scoped hunk revert recording (R4, D8, D9)', () => {
  const dirs: string[] = [];
  const workers: SqliteWorkerClient[] = [];

  afterEach(async () => {
    while (workers.length > 0) await workers.pop()?.close();
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    }
  });

  test('WorkspaceService invokes onHunkReverted only for successful, non-stale revert_hunk with threadId', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-ws-revert-'));
    dirs.push(dir);
    const worker = new SqliteWorkerClient();
    await worker.open(join(dir, 'profile.sqlite'));
    workers.push(worker);

    let nextResult = { applied: true, stale: false, indexVersion: 'v2' };
    const stubGit = {
      applyHunk: async () => nextResult,
    } as unknown as GitService;

    const calls: Array<{ threadId: string; filePath: string; header?: string }> = [];
    let shouldThrow = false;

    const ws = new WorkspaceService({
      worker,
      git: stubGit,
      ...({
        onHunkReverted: async (input: { threadId: string; filePath: string; header?: string }) => {
          calls.push(input);
          if (shouldThrow) throw new Error('journal boom');
        },
      } as Record<string, unknown>),
    });

    const hunkMsg = (overrides: Record<string, unknown>): WorkspaceInboundMessage =>
      ({
        v: 1,
        id: randomUUID(),
        type: 'git.hunk.apply',
        payload: {
          repoPath: dir,
          mode: 'revert_hunk',
          filePath: 'src/a.ts',
          hunkPatch: '@@ -1,2 +1,2 @@\n-a\n+b\n',
          expectedIndexVersion: 'v1',
          ...overrides,
        },
      }) as unknown as WorkspaceInboundMessage;

    // 1. revert_hunk with threadId -> calls spy once with parsed header
    const okRes = await ws.handleCommand(hunkMsg({ threadId: THREAD_ID }));
    expect(okRes.type).toBe('git.mutation.result');
    expect(calls).toEqual([
      { threadId: THREAD_ID, filePath: 'src/a.ts', header: '@@ -1,2 +1,2 @@' },
    ]);

    // 2. No threadId -> no call
    await ws.handleCommand(hunkMsg({}));
    expect(calls).toHaveLength(1);

    // 3. stage_hunk with threadId -> no call
    await ws.handleCommand(hunkMsg({ mode: 'stage_hunk', threadId: THREAD_ID }));
    expect(calls).toHaveLength(1);

    // 4. Stale git result -> no call
    nextResult = { applied: false, stale: true, indexVersion: 'v3' };
    await ws.handleCommand(hunkMsg({ threadId: THREAD_ID }));
    expect(calls).toHaveLength(1);

    // 5. Failed (applied: false) -> no call
    nextResult = { applied: false, stale: false, indexVersion: 'v3' };
    await ws.handleCommand(hunkMsg({ threadId: THREAD_ID }));
    expect(calls).toHaveLength(1);

    // 6. Throwing spy still returns normal git.mutation.result
    nextResult = { applied: true, stale: false, indexVersion: 'v4' };
    shouldThrow = true;
    const errSwallowed = await ws.handleCommand(hunkMsg({ threadId: THREAD_ID }));
    expect(errSwallowed.type).toBe('git.mutation.result');
    expect((errSwallowed.payload as { indexVersion: string }).indexVersion).toBe('v4');
    expect(calls).toHaveLength(2);
  });

  test('DurableChatService.recordHunkReverted appends diff.hunk_reverted and surfaces in Do Not Retry', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-chat-revert-'));
    dirs.push(dir);
    const worker = new SqliteWorkerClient();
    await worker.open(join(dir, 'profile.sqlite'));
    workers.push(worker);

    const registry = new HarnessRegistry();
    const cert = {
      state: 'available' as const,
      blocker: null,
      verifiedVersion: '2.1.0',
      capabilityTestDate: '2026-12-02',
    };
    registry.setCertification('opencode', cert, 'C:\\Tools\\opencode.exe');
    registry.setCertification('gemini-cli', cert, 'C:\\Tools\\gemini.cmd');

    const chat = new DurableChatService({
      worker,
      blobStore: new DiskBlobStore(join(dir, 'blobs')),
      principalId: 'principal-revert-test',
      profileId: 'profile-revert-test',
      flushIntervalMs: 20,
      registry,
      defaultWorktreeRoot: dir,
      acpAdapterFactory: () => new SimpleAcpAdapter(),
    });

    const created = await chat.handleCommand(cmd('thread.create', { title: 'Revert thread' }));
    const threadId = (created as Extract<Message, { type: 'thread.accepted' }>).payload.threadId;

    const record = (
      chat as unknown as {
        recordHunkReverted?: (i: {
          threadId: string;
          filePath: string;
          header?: string;
        }) => Promise<void>;
      }
    ).recordHunkReverted;
    expect(typeof record).toBe('function');

    // Thread with no turns -> no-op, does not throw
    await record?.call(chat, { threadId, filePath: 'src/empty.ts' });
    const beforePage = await worker.threadOp<{
      readonly rows: ReadonlyArray<{ readonly kind: string; readonly payloadJson: string }>;
    }>('openThreadFull', {
      principalId: 'principal-revert-test',
      threadId,
      afterSeq: null,
      limit: 100,
    });
    expect(beforePage.rows.filter((e) => e.kind === 'diff.hunk_reverted')).toHaveLength(0);

    // Complete one turn, then record a revert
    await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'edit src/reverted-file.ts',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'opencode',
      }),
    );
    await waitIdle(chat);

    await record?.call(chat, {
      threadId,
      filePath: 'src/reverted-file.ts',
      header: '@@ -1,2 +1,2 @@',
    });

    const allAfterRows: Array<{ readonly kind: string; readonly payloadJson: string }> = [];
    let afterSeq: string | null = null;
    for (;;) {
      const page: {
        readonly rows: ReadonlyArray<{ readonly kind: string; readonly payloadJson: string }>;
        readonly nextAfterSeq: string | null;
      } = await worker.threadOp('openThreadFull', {
        principalId: 'principal-revert-test',
        threadId,
        afterSeq,
        limit: 16,
      });
      allAfterRows.push(...page.rows);
      if (!page.nextAfterSeq || page.rows.length === 0) break;
      afterSeq = page.nextAfterSeq;
    }
    const revertRows = allAfterRows
      .filter((e) => e.kind === 'diff.hunk_reverted')
      .map((e) => JSON.parse(e.payloadJson) as { filePath?: string; header?: string });
    expect(revertRows).toHaveLength(1);
    expect(revertRows[0]?.filePath).toBe('src/reverted-file.ts');
    expect(revertRows[0]?.header).toBe('@@ -1,2 +1,2 @@');

    // Cross-provider switch compiles semantic snapshot with Do Not Retry
    await chat.handleCommand(
      cmd('harness.switch', { threadId, targetRoute: 'acp', targetHarnessId: 'gemini-cli' }),
    );
    const pending = await worker.acpOp<StoredHandoffPacket | null>('getLatestPendingHandoff', {
      threadId,
    });
    expect(pending).not.toBeNull();
    if (!pending) throw new Error('expected pending handoff');
    const hydrated = hydrateStoredHandoffPacket(pending.packetJson);
    expect(hydrated.renderedReplay).toContain('Do Not Retry');
    expect(hydrated.renderedReplay).toContain('src/reverted-file.ts');
  });
});
