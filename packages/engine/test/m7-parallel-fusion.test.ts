import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { PROTOCOL_VERSION } from '@usagii/shared';
import { openProfileDb } from '../src/db/open';
import { SqliteWorkerClient } from '../src/db/worker-client';
import { executeScopedForgeAction } from '../src/parallel/forge';
import { resolveFusionConflicts, startFusionPlan } from '../src/parallel/fusion';
import { ParallelFusionService } from '../src/parallel/service';
import { assertHunkNotStale } from '../src/parallel/walkthrough';
import {
  createIsolatedWorktree,
  planIsolatedCandidates,
  verifyCandidateIsolation,
} from '../src/parallel/worktrees';

const scratchRoot = join(import.meta.dir, '..', '.tmp-test');
mkdirSync(scratchRoot, { recursive: true });
const dir = mkdtempSync(join(scratchRoot, 'm7-parallel-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const HASH_1 = '1'.repeat(64);
const HASH_2 = '2'.repeat(64);
const HASH_3 = '3'.repeat(64);

describe('M7 parallel worktrees, walkthroughs, disjoint Fusion, and scoped forge actions', () => {
  test('fans out 6 isolated candidates with disjoint worktrees/ports/slots and routes WSL git via wsl.exe', async () => {
    const candidates = planIsolatedCandidates({
      runId: 'run-6x',
      repoPath: 'C:\\repos\\app',
      baseOid: HASH_1,
      candidateRoutes: ['r1', 'r2', 'r3', 'r4', 'r5', 'r6'],
      now: () => 1000,
    });
    expect(candidates).toHaveLength(6);
    verifyCandidateIsolation(candidates);

    expect(() =>
      planIsolatedCandidates({
        runId: 'run-7x',
        repoPath: 'C:\\repos\\app',
        baseOid: HASH_1,
        candidateRoutes: ['1', '2', '3', '4', '5', '6', '7'],
        now: () => 1000,
      }),
    ).toThrow();

    const capturedArgv: string[][] = [];
    await createIsolatedWorktree({
      repoPath: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\app',
      worktreePath: '/home/dev/.usagii-worktrees/run-1-1',
      branchName: 'usagii-cand-run-1-1',
      baseOid: HASH_1,
      distro: 'Ubuntu',
      runner: async (argv) => {
        capturedArgv.push([...argv]);
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    });
    expect(capturedArgv[0]?.[0]?.toLowerCase()).toBe('wsl.exe');
    expect(capturedArgv[0]).toContain('Ubuntu');
    expect(capturedArgv[0]).toContain('--exec');
    expect(capturedArgv[0]).toContain('git');
  });

  test('enforces scoped GitHub/GitLab grants and rejects cross-repo, cross-account, and revoked writes', async () => {
    const grants = [
      {
        grantId: 'g-gh-1',
        provider: 'github' as const,
        host: 'github.com',
        ownerRepo: 'acme/app',
        accountAlias: 'dev-work',
        allowedActions: ['attach_read' as const, 'comment' as const],
        active: true,
        createdAt: 1000,
      },
      {
        grantId: 'g-gl-revoked',
        provider: 'gitlab' as const,
        host: 'gitlab.example.com',
        ownerRepo: 'team/core',
        accountAlias: 'dev-work',
        allowedActions: ['attach_read' as const, 'create_pr' as const],
        active: false,
        createdAt: 1000,
      },
    ];

    const readOk = await executeScopedForgeAction({
      request: {
        provider: 'github',
        host: 'github.com',
        ownerRepo: 'acme/app',
        accountAlias: 'dev-work',
        action: 'attach_read',
        kind: 'pr',
        resourceNumber: 42,
      },
      grants,
      now: () => 2000,
    });
    expect(readOk.allowed).toBe(true);
    expect(readOk.snapshot?.url).toBe('https://github.com/acme/app/pull/42');

    const crossRepoDenied = await executeScopedForgeAction({
      request: {
        provider: 'github',
        host: 'github.com',
        ownerRepo: 'other/repo',
        accountAlias: 'dev-work',
        action: 'comment',
        kind: 'issue',
        resourceNumber: 9,
      },
      grants,
    });
    expect(crossRepoDenied.allowed).toBe(false);
    expect(crossRepoDenied.blocker).toBe('scope_denied');

    const ungrantedCreatePr = await executeScopedForgeAction({
      request: {
        provider: 'github',
        host: 'github.com',
        ownerRepo: 'acme/app',
        accountAlias: 'dev-work',
        action: 'create_pr',
        kind: 'pr',
        resourceNumber: 43,
      },
      grants,
    });
    expect(ungrantedCreatePr.blocker).toBe('scope_denied');

    const revokedDenied = await executeScopedForgeAction({
      request: {
        provider: 'gitlab',
        host: 'gitlab.example.com',
        ownerRepo: 'team/core',
        accountAlias: 'dev-work',
        action: 'attach_read',
        kind: 'mr',
        resourceNumber: 7,
      },
      grants,
    });
    expect(revokedDenied.blocker).toBe('scope_denied');
  });

  test('links walkthroughs to patchHash, marks stale on drift, rejects stale hunk staging, and completes disjoint Fusion', async () => {
    const worker = new SqliteWorkerClient();
    await worker.open(join(dir, 'm7.db'));
    try {
      const service = new ParallelFusionService({
        worker,
        runChecks: async () => ({ passed: true, summary: 'All 8 gates passed' }),
      });

      const fanoutReply = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: '1',
        type: 'parallel.fanout',
        payload: {
          repoPath: 'C:/work/repo',
          baseBranch: 'main',
          baseOid: HASH_1,
          promptSummary: 'Build feature safely',
          candidateRoutes: [
            'direct-api::openai::gpt-4.1-mini',
            'direct-api::anthropic::claude-sonnet-4-5',
          ],
        },
      });
      expect(fanoutReply.type).toBe('parallel.fanout.result');
      if (fanoutReply.type !== 'parallel.fanout.result') throw new Error('expected fanout');
      const [c1, c2] = fanoutReply.payload.run.candidates;
      if (!c1 || !c2) throw new Error('expected 2 candidates');

      // Mutate c1 and c2 independently with an overlapping file (`src/shared.ts`).
      await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: '2',
        type: 'parallel.candidate.record',
        payload: {
          candidateId: c1.candidateId,
          status: 'completed',
          patchHash: HASH_2,
          indexVersion: HASH_1,
          changedFiles: ['src/shared.ts', 'src/only-c1.ts'],
          testPassed: true,
          testSummary: 'c1 pass',
        },
      });
      await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: '3',
        type: 'parallel.candidate.record',
        payload: {
          candidateId: c2.candidateId,
          status: 'completed',
          patchHash: HASH_3,
          indexVersion: HASH_2,
          changedFiles: ['src/shared.ts', 'src/only-c2.ts'],
          testPassed: true,
          testSummary: 'c2 pass',
        },
      });

      // Generate patch-linked walkthrough for c1.
      const wtReply = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: '4',
        type: 'walkthrough.generate',
        payload: {
          runId: fanoutReply.payload.run.runId,
          candidateId: c1.candidateId,
          hunks: [
            {
              filePath: 'src/shared.ts',
              hunkId: 'hunk-1',
              title: 'Update shared util',
              explanation: 'Adds safe bounds check',
            },
          ],
          currentPatchHash: HASH_2,
          currentIndexVersion: HASH_1,
        },
      });
      expect(wtReply.type).toBe('walkthrough.result');
      if (wtReply.type !== 'walkthrough.result') throw new Error('expected walkthrough');
      const initialItem = wtReply.payload.items[0];
      if (!initialItem) throw new Error('expected walkthrough item');
      expect(() => assertHunkNotStale(initialItem, HASH_1)).not.toThrow();

      // Mutate c1 again (patchHash drifts to HASH_3) -> walkthrough becomes stale and rejects hunk staging.
      await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: '5',
        type: 'parallel.candidate.record',
        payload: {
          candidateId: c1.candidateId,
          status: 'completed',
          patchHash: HASH_3,
          indexVersion: HASH_3,
          changedFiles: ['src/shared.ts', 'src/only-c1.ts'],
          testPassed: true,
          testSummary: 'c1 updated',
        },
      });

      // Start disjoint Fusion combining c1 & c2.
      const fusStart = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: '6',
        type: 'fusion.start',
        payload: {
          runId: fanoutReply.payload.run.runId,
          candidateIds: [c1.candidateId, c2.candidateId],
        },
      });
      expect(fusStart.type).toBe('fusion.result');
      if (fusStart.type !== 'fusion.result') throw new Error('expected fusion.result');
      expect(fusStart.payload.session.fusionWorktreePath).not.toBe(c1.worktreePath);
      expect(fusStart.payload.session.fusionWorktreePath).not.toBe(c2.worktreePath);
      expect(fusStart.payload.session.status).toBe('conflicts_pending');
      expect(fusStart.payload.session.conflicts[0]?.filePath).toBe('src/shared.ts');

      const fusResolved = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: '7',
        type: 'fusion.resolve',
        payload: {
          fusionId: fusStart.payload.session.fusionId,
          resolutions: { 'src/shared.ts': 'prefer_second' },
          runChecks: true,
        },
      });
      expect(fusResolved.type).toBe('fusion.result');
      if (fusResolved.type === 'fusion.result') {
        expect(fusResolved.payload.session.status).toBe('verified');
        expect(fusResolved.payload.session.checksPassed).toBe(true);
      }

      // Grant + scoped forge action persists in SQLite v9.
      await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: '8',
        type: 'forge.grant.upsert',
        payload: {
          grantId: 'g-1',
          provider: 'github',
          host: 'github.com',
          ownerRepo: 'acme/app',
          accountAlias: 'dev',
          allowedActions: ['attach_read'],
          active: true,
        },
      });
      await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: '9',
        type: 'forge.action.run',
        payload: {
          provider: 'github',
          host: 'github.com',
          ownerRepo: 'acme/app',
          accountAlias: 'dev',
          action: 'attach_read',
          kind: 'issue',
          resourceNumber: 77,
        },
      });

      const listReply = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: '10',
        type: 'parallel.list',
        payload: {},
      });
      expect(listReply.type).toBe('parallel.list.result');
      if (listReply.type === 'parallel.list.result') {
        const firstWalkthrough = listReply.payload.walkthroughs[0];
        expect(firstWalkthrough?.stale).toBe(true);
        if (firstWalkthrough) {
          expect(() => assertHunkNotStale(firstWalkthrough, HASH_1)).toThrow();
        }
        expect(listReply.payload.snapshots).toHaveLength(1);
      }

      // Also verify pure Fusion helper rejection on unknown candidate and rollback of 0009.
      expect(() =>
        startFusionPlan({
          fusionId: 'bad',
          run: fanoutReply.payload.run,
          candidateIds: ['missing'],
          now: () => 1,
        }),
      ).toThrow();
      const plainResolved = await resolveFusionConflicts({
        session: fusStart.payload.session,
        resolutions: { 'src/shared.ts': 'manual_resolved' },
        now: () => 2,
      });
      expect(plainResolved.status).toBe('draft');
    } finally {
      await worker.close();
    }

    const opened = openProfileDb(join(dir, 'v9-rb.db'));
    try {
      const { m0009ParallelFusion } = await import('../src/db/migrations/0009-parallel-fusion');
      m0009ParallelFusion.down(opened.db);
      expect(
        opened.db
          .query<{ name: string }, []>(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'parallel_run'",
          )
          .get(),
      ).toBeNull();
    } finally {
      opened.db.close();
    }
  });
});
