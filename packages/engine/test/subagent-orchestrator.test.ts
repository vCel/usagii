import { describe, expect, test } from 'bun:test';
import type { SubagentProfile } from '@usagii/shared';
import {
  resolveSubagentModelTier,
  resolveSubagentRoute,
  SUBAGENT_MAX_RETURN_CHARS,
  SubagentOrchestrator,
  SubagentOrchestratorError,
} from '../src/orchestrator/subagent-orchestrator';

function makeProfile(overrides: Partial<SubagentProfile> = {}): SubagentProfile {
  return {
    id: 'sub-1',
    name: 'explorer',
    role: 'Explore codebase',
    harnessId: 'opencode',
    providerId: 'openai',
    modelId: 'gpt-5',
    reasoningEffort: 'medium',
    workspaceMode: 'read_only',
    toolPolicies: { read_file: 'allow', grep_search: 'allow' },
    maxTurns: 8,
    ...overrides,
  };
}

describe('SubagentOrchestrator two-tier routing & prefix cache parity', () => {
  test('routes explore/verify to lightweight tier and implement/review to flagship tier with identical static prefix hash', () => {
    expect(resolveSubagentModelTier('explore')).toBe('lightweight');
    expect(resolveSubagentModelTier('verify')).toBe('lightweight');
    expect(resolveSubagentModelTier('implement')).toBe('flagship');
    expect(resolveSubagentModelTier('review')).toBe('flagship');

    const staticInstructions =
      '# AGENTS.md\nAlways follow primitive-first rules.\n# SKILL.md\nVerify with tests.';
    const orchestrator = new SubagentOrchestrator({});

    const exploreRoute = orchestrator.planRun({
      profile: makeProfile({ roleKind: 'explore', workspaceMode: 'read_only' }),
      staticInstructions,
      routing: { flagshipModelId: 'gpt-5', lightweightModelId: 'gpt-4.1-mini' },
    });
    const verifyRoute = orchestrator.planRun({
      profile: makeProfile({ roleKind: 'verify', workspaceMode: 'read_only' }),
      staticInstructions,
      routing: { flagshipModelId: 'gpt-5', lightweightModelId: 'gpt-4.1-mini' },
    });
    const implementRoute = orchestrator.planRun({
      profile: makeProfile({ roleKind: 'implement', workspaceMode: 'worktree' }),
      staticInstructions,
      routing: { flagshipModelId: 'gpt-5', lightweightModelId: 'gpt-4.1-mini' },
    });
    const reviewRoute = orchestrator.planRun({
      profile: makeProfile({ roleKind: 'review', workspaceMode: 'read_only' }),
      staticInstructions,
      routing: { flagshipModelId: 'gpt-5', lightweightModelId: 'gpt-4.1-mini' },
    });

    expect(exploreRoute.modelTier).toBe('lightweight');
    expect(exploreRoute.modelId).toBe('gpt-4.1-mini');
    expect(exploreRoute.sandboxPolicy).toBe('read-only');

    expect(verifyRoute.modelTier).toBe('lightweight');
    expect(verifyRoute.modelId).toBe('gpt-4.1-mini');

    expect(implementRoute.modelTier).toBe('flagship');
    expect(implementRoute.modelId).toBe('gpt-5');
    expect(implementRoute.sandboxPolicy).toBe('workspace');

    expect(reviewRoute.modelTier).toBe('flagship');
    expect(reviewRoute.modelId).toBe('gpt-5');

    // Static AGENTS.md + SKILL.md prefix hash stays identical across tiers for prompt-cache hits.
    expect(exploreRoute.staticPrefixSha256).toBe(implementRoute.staticPrefixSha256);
    expect(verifyRoute.staticPrefixSha256).toBe(reviewRoute.staticPrefixSha256);
    expect(
      resolveSubagentRoute(makeProfile({ roleKind: 'explore' }), staticInstructions)
        .staticPrefixText,
    ).toBe(implementRoute.staticPrefixText);
  });

  test('enforces maxDepth=1, maxParallel=4, and <=1200-char return envelopes', () => {
    const orchestrator = new SubagentOrchestrator({});
    expect(() => orchestrator.assertSpawnAllowed(2)).toThrow(SubagentOrchestratorError);

    for (let i = 0; i < 4; i += 1) {
      orchestrator.trackRun({
        runId: `run-${i}`,
        profileId: 'sub-1',
        status: 'running',
        currentStep: 1,
        totalSteps: 5,
        steps: [{ index: 1, label: 'Explore', status: 'running' }],
      });
    }
    expect(() => orchestrator.assertSpawnAllowed(1)).toThrow(SubagentOrchestratorError);

    const longText = 'a'.repeat(2000);
    const bounded = orchestrator.formatReturnEnvelope(longText);
    expect(bounded.length).toBe(SUBAGENT_MAX_RETURN_CHARS);
    expect(bounded.endsWith('...')).toBe(true);

    // Surrogate-safe cut: an emoji straddling the boundary is dropped whole.
    const emoji = `${'a'.repeat(SUBAGENT_MAX_RETURN_CHARS - 4)}😀${'b'.repeat(10)}`;
    const cut = orchestrator.formatReturnEnvelope(emoji);
    expect(cut.endsWith('a...')).toBe(true);
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(cut)).toBe(false);
  });

  test('planRun reserves parallel slots; tracking consumes, release frees, TTL expires', () => {
    let now = 0;
    const orchestrator = new SubagentOrchestrator({ now: () => now });
    const plan = () =>
      orchestrator.planRun({
        profile: makeProfile({ roleKind: 'explore' }),
        staticInstructions: 'x',
      });
    const reservations = [plan(), plan(), plan(), plan()];
    expect(() => plan()).toThrow(SubagentOrchestratorError);

    orchestrator.releaseReservation(reservations[0]?.reservationId ?? '');
    plan();
    expect(() => plan()).toThrow(SubagentOrchestratorError);

    // Tracking alone frees no reservation (executeRun releases its own); r1 adds a 5th claim on the 4 slots.
    orchestrator.trackRun({
      runId: 'r1',
      profileId: 'sub-1',
      status: 'running',
      currentStep: 1,
      totalSteps: 1,
      steps: [{ index: 1, label: 'x', status: 'running' }],
    });
    expect(() => plan()).toThrow(SubagentOrchestratorError);

    now += 121_000;
    // Reservations expired; only r1 is active.
    plan();
    plan();
    plan();
    expect(() => plan()).toThrow(SubagentOrchestratorError);
  });

  test('review role defaults to read-only sandbox and terminal runs are evicted', () => {
    const route = resolveSubagentRoute(
      makeProfile({ roleKind: 'review', workspaceMode: 'worktree' }),
      'x',
    );
    expect(route.sandboxPolicy).toBe('read-only');

    const orchestrator = new SubagentOrchestrator();
    for (let i = 0; i < 100; i += 1) {
      orchestrator.trackRun({
        runId: `done-${String(i)}`,
        profileId: 'sub-1',
        status: 'completed',
        currentStep: 1,
        totalSteps: 1,
        steps: [{ index: 1, label: 'x', status: 'completed' }],
      });
    }
    const runs = orchestrator.listRuns();
    expect(runs.length).toBe(64);
    expect(runs[runs.length - 1]?.runId).toBe('done-99');
  });

  test('resolveSubagentRoute honors configured profile.modelId for lightweight roles instead of forcing acp flash', () => {
    const exploreAcp = resolveSubagentRoute(
      makeProfile({
        roleKind: 'explore',
        harnessId: 'claude-code',
        providerId: 'acp',
        modelId: 'claude-haiku-4-5',
      }),
      'x',
    );
    expect(exploreAcp.modelTier).toBe('lightweight');
    expect(exploreAcp.modelId).toBe('claude-haiku-4-5');

    const verifyOpenAi = resolveSubagentRoute(
      makeProfile({
        roleKind: 'verify',
        providerId: 'openai',
        modelId: 'gpt-5-mini',
      }),
      'x',
    );
    expect(verifyOpenAi.modelId).toBe('gpt-5-mini');
  });

  test('abortRunsForTurn cancels a run while awaiting prepareWorktree and cleans up without launching worker', async () => {
    const orchestrator = new SubagentOrchestrator();
    let releasePrepare: ((path: string) => void) | undefined;
    const cleaned: string[] = [];
    let workerStarted = false;

    const runPromise = orchestrator.executeRun({
      profile: makeProfile({ roleKind: 'explore', workspaceMode: 'worktree' }),
      task: 'explore worktree',
      stepLabels: ['Explore'],
      staticInstructions: 'x',
      parentThreadId: 'thread-abort-setup',
      parentTurnId: 'turn-abort-setup',
      prepareWorktree: () =>
        new Promise<string>((resolve) => {
          releasePrepare = resolve;
        }),
      cleanupWorktree: async (wt) => {
        cleaned.push(wt);
      },
      worker: async () => {
        workerStarted = true;
        return 'should not run';
      },
    });

    await Promise.resolve();
    expect(await orchestrator.abortRunsForTurn('thread-abort-setup', 'turn-abort-setup')).toBe(1);
    releasePrepare?.('/tmp/wt-aborted');

    await expect(runPromise).rejects.toThrow('aborted during worktree setup');
    expect(workerStarted).toBe(false);
    expect(cleaned).toEqual(['/tmp/wt-aborted']);
  });
});
