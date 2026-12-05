import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_SUBAGENT_PROFILES, type SubagentRunState } from '@usagii/shared';
import {
  createWorkerSubagentStore,
  SubagentClaimPathError,
  SubagentFileClaimConflictError,
} from '../src/db/subagent-store';
import { SqliteWorkerClient } from '../src/db/worker-client';
import { SubagentOrchestrator } from '../src/orchestrator/subagent-orchestrator';
import { cleanupIsolatedWorktree } from '../src/parallel/worktrees';

const THREAD_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TURN_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

describe('Worker-backed SubagentStore & worktree cleanup (R5, R9)', () => {
  const dirs: string[] = [];
  const workers: SqliteWorkerClient[] = [];

  afterEach(async () => {
    while (workers.length > 0) await workers.pop()?.close();
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    }
  });

  async function openWorker() {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-subagent-worker-'));
    dirs.push(dir);
    const worker = new SqliteWorkerClient();
    await worker.open(join(dir, 'profile.sqlite'));
    workers.push(worker);
    return { worker, store: createWorkerSubagentStore(worker) };
  }

  test('round-trips profiles, runs, claims, and rehydrates claim errors across the SQLite worker', async () => {
    const { store } = await openWorker();
    const implement = DEFAULT_SUBAGENT_PROFILES.find((p) => p.id === 'implement');
    if (!implement) throw new Error('missing implement profile');

    await store.upsertProfile(implement);
    expect((await store.getProfile('implement'))?.id).toBe('implement');
    expect((await store.listProfiles()).map((p) => p.id)).toContain('implement');

    const claims = await store.acquireFileClaims({
      runId: 'run-1',
      parentThreadId: THREAD_ID,
      filePaths: ['src/a.ts'],
    });
    expect(claims).toHaveLength(1);

    let conflictErr: unknown;
    try {
      await store.acquireFileClaims({
        runId: 'run-2',
        parentThreadId: THREAD_ID,
        filePaths: ['SRC\\A.ts'],
      });
    } catch (err) {
      conflictErr = err;
    }
    expect(conflictErr).toBeInstanceOf(SubagentFileClaimConflictError);
    expect((conflictErr as SubagentFileClaimConflictError).conflictingRunId).toBe('run-1');

    let pathErr: unknown;
    try {
      await store.acquireFileClaims({
        runId: 'run-3',
        parentThreadId: THREAD_ID,
        filePaths: ['../escape.ts'],
      });
    } catch (err) {
      pathErr = err;
    }
    expect(pathErr).toBeInstanceOf(SubagentClaimPathError);

    expect(await store.releaseFileClaims('run-1')).toBe(1);
    expect(await store.listFileClaims(THREAD_ID)).toHaveLength(0);
  });

  test('SubagentOrchestrator persists terminal run and startupMaintenance sweeps orphans & prunes old runs', async () => {
    const { store } = await openWorker();
    const implement = DEFAULT_SUBAGENT_PROFILES.find((p) => p.id === 'implement');
    if (!implement) throw new Error('missing implement profile');

    // Seed an orphaned claim and an old terminal run (> 30 days old).
    await store.acquireFileClaims({
      runId: 'orphan-run',
      parentThreadId: THREAD_ID,
      filePaths: ['src/orphan.ts'],
    });
    const oldRun: SubagentRunState = {
      runId: 'old-run',
      profileId: 'explore',
      parentThreadId: THREAD_ID,
      parentTurnId: TURN_ID,
      status: 'completed',
      currentStep: 1,
      totalSteps: 1,
      steps: [{ index: 1, label: 'Done', status: 'completed' }],
      startedAt: 1_000,
      finishedAt: 2_000,
    };
    await store.saveRun(oldRun);

    const orch = new SubagentOrchestrator({ store, releaseOrphanedClaims: false });
    const maint = await orch.startupMaintenance(30 * 24 * 60 * 60 * 1000);
    expect(maint.releasedClaims).toBe(1);
    expect(maint.prunedRuns).toBe(1);

    const res = await orch.executeRun({
      profile: implement,
      task: 'Modify src/orphan.ts',
      stepLabels: ['Read', 'Edit'],
      staticInstructions: 'Be concise.',
      parentThreadId: THREAD_ID,
      parentTurnId: TURN_ID,
      claimFilePaths: ['src/orphan.ts'],
      prepareWorktree: async () => 'C:/tmp/wt-sub',
      cleanupWorktree: async () => undefined,
      worker: async (ctx) => {
        ctx.tracker.advanceStep({ summary: 'Edited' });
        return 'Updated src/orphan.ts';
      },
    });

    expect(res.state.status).toBe('completed');
    const persisted = await store.getRun(res.state.runId);
    expect(persisted?.status).toBe('completed');
    expect(persisted?.returnEnvelope).toContain('Updated src/orphan.ts');
    expect(await store.listFileClaims(THREAD_ID)).toHaveLength(0);

    const listed = await orch.listRunsForThread(THREAD_ID);
    expect(listed.map((r) => r.runId)).toEqual([res.state.runId]);
  });

  test('cleanupIsolatedWorktree removes worktree and branch via argv without shell', async () => {
    const calls: string[][] = [];
    const res = await cleanupIsolatedWorktree({
      repoPath: 'C:/work/repo',
      worktreePath: 'C:/work/.usagii-worktrees/sub-1',
      branchName: 'usagii-sub-1',
      runner: async (argv) => {
        calls.push([...argv]);
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    });
    expect(res).toEqual({ worktreeRemoved: true, branchDeleted: true });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain('worktree');
    expect(calls[0]).toContain('remove');
    expect(calls[0]).toContain('--force');
    expect(calls[1]).toContain('branch');
    expect(calls[1]).toContain('-D');
    expect(calls[1]).toContain('usagii-sub-1');
  });
});
