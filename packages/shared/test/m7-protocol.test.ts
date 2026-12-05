import { describe, expect, test } from 'bun:test';
import { decodeMessage, encodeMessage, M7_MESSAGE_TYPES, ProtocolError } from '../src';

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);

describe('M7 parallel worktrees, walkthroughs, Fusion & scoped forge protocol v1', () => {
  test('exports all 15 M7 message types and round-trips every payload cleanly', () => {
    expect(M7_MESSAGE_TYPES).toHaveLength(15);

    const candidate = {
      candidateId: 'cand-1',
      runId: 'run-1',
      label: 'Candidate 1',
      routeId: 'direct-api::openai::gpt-4.1-mini',
      branchName: 'usagii-cand-run-1-1',
      worktreePath: 'C:/work/.usagii-wt/run-1-1',
      baseOid: HASH_A,
      devServerPort: 4201,
      terminalSlotId: 'pty-run-1-1',
      browserTargetId: 'browser-run-1-1',
      status: 'completed' as const,
      patchHash: HASH_B,
      indexVersion: HASH_A,
      changedFiles: ['src/app.ts'],
      testPassed: true,
      testSummary: '12 passed',
      updatedAt: 1000,
    };
    const run = {
      runId: 'run-1',
      repoPath: 'C:/work/repo',
      baseBranch: 'main',
      baseOid: HASH_A,
      promptSummary: 'Implement feature',
      createdAt: 1000,
      candidates: [candidate],
    };
    const walkthrough = {
      walkthroughId: 'wt-1',
      runId: 'run-1',
      candidateId: 'cand-1',
      filePath: 'src/app.ts',
      hunkId: 'hunk-1',
      patchHash: HASH_B,
      expectedIndexVersion: HASH_A,
      title: 'Added handler',
      explanation: 'Handles edge case safely',
      stale: false,
      createdAt: 1001,
    };
    const fusion = {
      fusionId: 'fus-1',
      runId: 'run-1',
      fusionBranch: 'usagii-fusion-fus-1',
      fusionWorktreePath: 'C:/work/.usagii-wt/fusion-fus-1',
      baseOid: HASH_A,
      contributingCandidateIds: ['cand-1'],
      contributingPatchHashes: { 'cand-1': HASH_B },
      conflicts: [],
      checksPassed: true,
      checksSummary: '8 gates passed',
      status: 'verified' as const,
      createdAt: 1002,
      updatedAt: 1003,
    };
    const grant = {
      grantId: 'grant-1',
      provider: 'github' as const,
      host: 'github.com',
      ownerRepo: 'acme/app',
      accountAlias: 'dev-work',
      allowedActions: ['attach_read' as const, 'comment' as const],
      active: true,
      createdAt: 1000,
    };
    const snapshot = {
      snapshotId: 'snap-1',
      provider: 'github' as const,
      host: 'github.com',
      ownerRepo: 'acme/app',
      kind: 'pr' as const,
      resourceNumber: 42,
      title: 'Fix race',
      state: 'open',
      url: 'https://github.com/acme/app/pull/42',
      accountAlias: 'dev-work',
      digest: HASH_A,
      fetchedAt: 1005,
    };

    const frames = [
      { v: 1, id: 'm7-1', type: 'parallel.list', payload: {} },
      {
        v: 1,
        id: 'm7-2',
        type: 'parallel.list.result',
        payload: {
          runs: [run],
          walkthroughs: [walkthrough],
          fusions: [fusion],
          grants: [grant],
          snapshots: [snapshot],
        },
      },
      {
        v: 1,
        id: 'm7-3',
        type: 'parallel.fanout',
        payload: {
          repoPath: 'C:/work/repo',
          baseBranch: 'main',
          baseOid: HASH_A,
          promptSummary: 'Compare routes',
          candidateRoutes: [
            'direct-api::openai::gpt-4.1-mini',
            'direct-api::anthropic::claude-sonnet-4-5',
          ],
        },
      },
      { v: 1, id: 'm7-4', type: 'parallel.fanout.result', payload: { run } },
      {
        v: 1,
        id: 'm7-5',
        type: 'parallel.candidate.record',
        payload: {
          candidateId: 'cand-1',
          status: 'completed',
          patchHash: HASH_B,
          indexVersion: HASH_A,
          changedFiles: ['src/app.ts'],
          testPassed: true,
          testSummary: 'pass',
        },
      },
      { v: 1, id: 'm7-6', type: 'parallel.candidate.result', payload: { candidate } },
      {
        v: 1,
        id: 'm7-7',
        type: 'walkthrough.generate',
        payload: {
          runId: 'run-1',
          candidateId: 'cand-1',
          hunks: [
            { filePath: 'src/app.ts', hunkId: 'hunk-1', title: 'Handler', explanation: 'Ok' },
          ],
          currentPatchHash: HASH_B,
          currentIndexVersion: HASH_A,
        },
      },
      { v: 1, id: 'm7-8', type: 'walkthrough.result', payload: { items: [walkthrough] } },
      {
        v: 1,
        id: 'm7-9',
        type: 'fusion.start',
        payload: { runId: 'run-1', candidateIds: ['cand-1'] },
      },
      {
        v: 1,
        id: 'm7-10',
        type: 'fusion.resolve',
        payload: {
          fusionId: 'fus-1',
          resolutions: { 'src/app.ts': 'prefer_first' },
          runChecks: true,
        },
      },
      { v: 1, id: 'm7-11', type: 'fusion.result', payload: { session: fusion } },
      {
        v: 1,
        id: 'm7-12',
        type: 'forge.grant.upsert',
        payload: {
          grantId: 'grant-1',
          provider: 'github',
          host: 'github.com',
          ownerRepo: 'acme/app',
          accountAlias: 'dev-work',
          allowedActions: ['attach_read'],
          active: true,
        },
      },
      { v: 1, id: 'm7-13', type: 'forge.grant.result', payload: { grant } },
      {
        v: 1,
        id: 'm7-14',
        type: 'forge.action.run',
        payload: {
          provider: 'github',
          host: 'github.com',
          ownerRepo: 'acme/app',
          accountAlias: 'dev-work',
          action: 'attach_read',
          kind: 'pr',
          resourceNumber: 42,
        },
      },
      {
        v: 1,
        id: 'm7-15',
        type: 'forge.action.result',
        payload: { allowed: true, blocker: null, snapshot },
      },
    ] as const;

    for (const raw of frames) {
      const decoded = decodeMessage(raw);
      expect(decodeMessage(encodeMessage(decoded))).toEqual(decoded);
    }

    // Rejects >6 candidates on fan-out and rejects secret smuggling.
    expect(() =>
      decodeMessage({
        v: 1,
        id: 'm7-too-many',
        type: 'parallel.fanout',
        payload: {
          repoPath: 'C:/work/repo',
          baseBranch: 'main',
          baseOid: HASH_A,
          promptSummary: 'Too many',
          candidateRoutes: ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7'],
        },
      }),
    ).toThrow(ProtocolError);

    expect(() =>
      decodeMessage({
        v: 1,
        id: 'm7-secret',
        type: 'forge.action.run',
        payload: {
          provider: 'github',
          host: 'github.com',
          ownerRepo: 'acme/app',
          accountAlias: 'dev-work',
          action: 'comment',
          kind: 'pr',
          resourceNumber: 42,
          apiKey: 'ghp_secret',
        },
      }),
    ).toThrow(ProtocolError);
  });
});
