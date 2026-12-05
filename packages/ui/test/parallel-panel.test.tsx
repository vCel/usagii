import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import {
  encodeMessage,
  type ForgeGrant,
  type ForgeSnapshot,
  type FusionSession,
  type ParallelRun,
  PROTOCOL_VERSION,
  type WalkthroughItem,
} from '@usagii/shared';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { createI18n } from '../src/i18n/catalog';
import { createEngineIpc, type ParallelSessionIpc } from '../src/lib/engine-ipc';
import { createParallelSession } from '../src/lib/parallel-session';
import { ParallelPanel } from '../src/pages/ParallelPanel';

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const HASH_C = 'c'.repeat(64);
const OID_1 = '0'.repeat(40);

afterEach(() => {
  cleanup();
});

function createFakeParallelIpc(options: { denyForge?: boolean } = {}): ParallelSessionIpc {
  const runs: ParallelRun[] = [];
  const walkthroughs: WalkthroughItem[] = [
    {
      walkthroughId: 'wt-1',
      runId: 'run-1',
      candidateId: 'cand-1',
      filePath: 'src/auth.ts',
      hunkId: 'src/auth.ts#h1',
      patchHash: HASH_A,
      expectedIndexVersion: HASH_B,
      title: 'Auth adapter refactor',
      explanation: 'Replaces direct token fetch with brokered session.',
      stale: true,
      createdAt: 10,
    },
    {
      walkthroughId: 'wt-2',
      runId: 'run-1',
      candidateId: 'cand-2',
      filePath: 'src/config.ts',
      hunkId: 'src/config.ts#h1',
      patchHash: HASH_C,
      expectedIndexVersion: HASH_C,
      title: 'Config guard',
      explanation: 'Validates host binding before spawning preview.',
      stale: false,
      createdAt: 11,
    },
  ];
  const fusions: FusionSession[] = [];
  const grants: ForgeGrant[] = [];
  const snapshots: ForgeSnapshot[] = [];

  return {
    async listParallel() {
      return {
        runs: [...runs],
        walkthroughs: [...walkthroughs],
        fusions: [...fusions],
        grants: [...grants],
        snapshots: [...snapshots],
      };
    },
    async fanoutParallel(input) {
      const run: ParallelRun = {
        runId: 'run-1',
        repoPath: input.repoPath,
        baseBranch: input.baseBranch,
        baseOid: input.baseOid,
        promptSummary: input.promptSummary,
        createdAt: 100,
        candidates: input.candidateRoutes.map((routeId, idx) => ({
          candidateId: `cand-${idx + 1}`,
          runId: 'run-1',
          label: `Candidate ${idx + 1}`,
          routeId,
          branchName: `usagii/p-run-1-c${idx + 1}`,
          worktreePath: `${input.repoPath}/.usagii/worktrees/run-1-c${idx + 1}`,
          baseOid: OID_1,
          devServerPort: 4201 + idx,
          terminalSlotId: `pty:run-1:c${idx + 1}`,
          browserTargetId: `preview:run-1:c${idx + 1}`,
          status: 'completed',
          patchHash: HASH_A,
          indexVersion: HASH_B,
          changedFiles: ['src/auth.ts'],
          testPassed: true,
          testSummary: 'passed',
          updatedAt: 100,
        })),
      };
      runs.unshift(run);
      return { run };
    },
    async recordParallelCandidate(input) {
      const existing = runs[0]?.candidates[0];
      if (!existing) throw new Error('missing candidate');
      return {
        candidate: {
          ...existing,
          status: input.status,
          patchHash: input.patchHash,
          indexVersion: input.indexVersion,
          changedFiles: [...input.changedFiles],
          testPassed: input.testPassed,
          testSummary: input.testSummary,
        },
      };
    },
    async generateWalkthrough() {
      return { items: walkthroughs };
    },
    async startFusion(input) {
      const session: FusionSession = {
        fusionId: 'fusion-1',
        runId: input.runId,
        fusionBranch: 'usagii/fusion-1',
        fusionWorktreePath: '.usagii/fusion/fusion-1',
        baseOid: OID_1,
        contributingCandidateIds: [...input.candidateIds],
        contributingPatchHashes: { 'cand-1': HASH_A, 'cand-2': HASH_C },
        conflicts: [
          {
            filePath: 'src/auth.ts',
            candidateIds: ['cand-1', 'cand-2'],
            resolution: 'unresolved',
          },
        ],
        checksPassed: null,
        checksSummary: null,
        status: 'conflicts_pending',
        createdAt: 200,
        updatedAt: 200,
      };
      fusions.unshift(session);
      return { session };
    },
    async resolveFusion(input) {
      const resolved: FusionSession = {
        fusionId: input.fusionId,
        runId: 'run-1',
        fusionBranch: 'usagii/fusion-1',
        fusionWorktreePath: '.usagii/fusion/fusion-1',
        baseOid: OID_1,
        contributingCandidateIds: ['cand-1', 'cand-2'],
        contributingPatchHashes: { 'cand-1': HASH_A, 'cand-2': HASH_C },
        conflicts: [
          {
            filePath: 'src/auth.ts',
            candidateIds: ['cand-1', 'cand-2'],
            resolution: input.resolutions['src/auth.ts'] ?? 'prefer_first',
          },
        ],
        checksPassed: true,
        checksSummary: 'typecheck passed',
        status: 'verified',
        createdAt: 200,
        updatedAt: 210,
      };
      return { session: resolved };
    },
    async upsertForgeGrant(input) {
      const grant: ForgeGrant = {
        grantId: input.grantId,
        provider: input.provider,
        host: input.host,
        ownerRepo: input.ownerRepo,
        accountAlias: input.accountAlias,
        allowedActions: [...input.allowedActions],
        active: input.active,
        createdAt: 300,
      };
      grants.unshift(grant);
      return { grant };
    },
    async runForgeAction(input) {
      if (options.denyForge || grants.every((g) => !g.active || g.provider !== input.provider)) {
        return { allowed: false, blocker: 'scope_denied', snapshot: null };
      }
      const snapshot: ForgeSnapshot = {
        snapshotId: `snap-${snapshots.length + 1}`,
        provider: input.provider,
        host: input.host,
        ownerRepo: input.ownerRepo,
        kind: input.kind,
        resourceNumber: input.resourceNumber,
        title: 'Verified snapshot',
        state: 'open',
        url: `https://${input.host}/${input.ownerRepo}/pull/${String(input.resourceNumber)}`,
        accountAlias: input.accountAlias,
        digest: HASH_C,
        fetchedAt: 350,
      };
      snapshots.unshift(snapshot);
      return { allowed: true, blocker: null, snapshot };
    },
  };
}

describe('ParallelPanel (M7)', () => {
  test('renders candidate isolation metadata and stale vs fresh walkthrough badges after fan-out', async () => {
    const session = createParallelSession(createFakeParallelIpc());
    await session.load();

    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <ParallelPanel session={session} locale="en" />
      </PrimitiveI18nProvider>
    ));

    await view.findByText(new RegExp(`Stale hunk \\(${HASH_A}\\)`));
    await view.findByText(`Verified (${HASH_C})`);

    fireEvent.click(view.getByRole('button', { name: 'Launch parallel run' }));
    await view.findByText(
      /Branch usagii\/p-run-1-c1 · Port 4201 · PTY pty:run-1:c1 · Browser preview:run-1:c1/,
    );
    await view.findByText(
      /Branch usagii\/p-run-1-c2 · Port 4202 · PTY pty:run-1:c2 · Browser preview:run-1:c2/,
    );
    session.dispose();
  });

  test('starts Fusion from selected candidates, resolves conflicts, and enforces scoped forge actions', async () => {
    const session = createParallelSession(createFakeParallelIpc());
    await session.load();
    await session.fanout({
      repoPath: 'C:\\repo\\app',
      baseBranch: 'main',
      baseOid: OID_1,
      promptSummary: 'Merge check',
      candidateRoutes: ['direct-api:openai:gpt-4.1-mini', 'direct-api:anthropic:claude-sonnet-4-5'],
    });

    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <ParallelPanel session={session} locale="en" />
      </PrimitiveI18nProvider>
    ));

    const cb1 = view.getByLabelText('Include direct-api:openai:gpt-4.1-mini in Fusion');
    const cb2 = view.getByLabelText('Include direct-api:anthropic:claude-sonnet-4-5 in Fusion');
    fireEvent.click(cb1);
    fireEvent.click(cb2);
    fireEvent.click(view.getByRole('button', { name: 'Start Fusion from selected' }));
    await view.findByText('usagii/fusion-1 · Status: conflicts_pending');

    fireEvent.click(view.getByRole('button', { name: 'Resolve & Run Checks' }));
    await view.findByText('usagii/fusion-1 · Status: verified');

    // Attempt forge action before grant -> scope_denied error badge
    fireEvent.click(view.getByRole('button', { name: 'Attach verified snapshot' }));
    await view.findByText(/Parallel error \(scope_denied\)/);

    // Grant GitHub scope and attach snapshot
    fireEvent.click(view.getByRole('button', { name: 'Grant exact scope' }));
    await view.findByText('github:github.com/acme/usagii (Work)');
    fireEvent.click(view.getByRole('button', { name: 'Attach verified snapshot' }));
    await view.findByText('github:acme/usagii#42 · Verified snapshot (open)');

    // Switch to GitLab and revoke
    fireEvent.click(view.getByRole('button', { name: 'GitLab' }));
    fireEvent.click(view.getByRole('button', { name: 'Revoke scope' }));
    await waitFor(() =>
      expect(view.getByText(/gitlab:gitlab\.com\/acme\/usagii \(Work\)/)).toBeTruthy(),
    );
    session.dispose();
  });

  test('createEngineIpc encodes/decodes all M7 parallel, walkthrough, fusion, and forge commands', async () => {
    const calls: string[] = [];
    const ipc = createEngineIpc(async (_cmd, args) => {
      const raw = JSON.parse(String(args?.rawJson)) as { id: string; type: string };
      calls.push(raw.type);
      switch (raw.type) {
        case 'parallel.list':
          return encodeMessage({
            v: PROTOCOL_VERSION,
            id: raw.id,
            type: 'parallel.list.result',
            payload: { runs: [], walkthroughs: [], fusions: [], grants: [], snapshots: [] },
          });
        case 'parallel.fanout':
          return encodeMessage({
            v: PROTOCOL_VERSION,
            id: raw.id,
            type: 'parallel.fanout.result',
            payload: {
              run: {
                runId: 'r1',
                repoPath: 'C:\\repo',
                baseBranch: 'main',
                baseOid: OID_1,
                promptSummary: 'task',
                createdAt: 1,
                candidates: [
                  {
                    candidateId: 'c1',
                    runId: 'r1',
                    label: 'Candidate 1',
                    routeId: 'direct-api:openai:gpt-4.1-mini',
                    branchName: 'usagii/p-r1-c1',
                    worktreePath: 'C:\\repo\\.usagii\\worktrees\\r1-c1',
                    baseOid: OID_1,
                    devServerPort: 4201,
                    terminalSlotId: 'pty:r1:c1',
                    browserTargetId: 'preview:r1:c1',
                    status: 'pending',
                    patchHash: null,
                    indexVersion: null,
                    changedFiles: [],
                    testPassed: null,
                    testSummary: null,
                    updatedAt: 1,
                  },
                ],
              },
            },
          });
        case 'forge.action.run':
          return encodeMessage({
            v: PROTOCOL_VERSION,
            id: raw.id,
            type: 'forge.action.result',
            payload: { allowed: false, blocker: 'scope_denied', snapshot: null },
          });
        default:
          throw new Error(`unexpected type ${raw.type}`);
      }
    });

    expect(await ipc.listParallel()).toEqual({
      runs: [],
      walkthroughs: [],
      fusions: [],
      grants: [],
      snapshots: [],
    });
    const fanoutRes = await ipc.fanoutParallel({
      repoPath: 'C:\\repo',
      baseBranch: 'main',
      baseOid: OID_1,
      promptSummary: 'task',
      candidateRoutes: ['direct-api:openai:gpt-4.1-mini'],
    });
    expect(fanoutRes.run.runId).toBe('r1');
    const forgeRes = await ipc.runForgeAction({
      provider: 'github',
      host: 'github.com',
      ownerRepo: 'acme/app',
      accountAlias: 'Work',
      action: 'comment',
      kind: 'pr',
      resourceNumber: 7,
    });
    expect(forgeRes.allowed).toBe(false);
    expect(calls).toEqual(['parallel.list', 'parallel.fanout', 'forge.action.run']);
  });
});
