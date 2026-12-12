import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  ACP_CERTIFIABLE_HARNESS_IDS,
  BUILTIN_HARNESS_MANIFESTS,
  DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
  DEFAULT_SUBAGENT_PROFILES,
  parseSpawnSlashCommand,
  type SubagentOrchestrationSettings,
  type SubagentProfile,
  type SubagentRunState,
  strictToolPolicies,
  subagentOrchestrationSettingsSchema,
  subagentProfileSchema,
} from '@usagii/shared';
import { probeInstalledHarnesses } from '../src/acp/probe';
import { HarnessRegistry } from '../src/acp/registry';
import { TokenCounter } from '../src/context/tokenizer';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';
import { createSubagentStore, SubagentFileClaimConflictError } from '../src/db/subagent-store';
import {
  AgentHookRunner,
  type HookCommandExecutor,
  type HookCommandInput,
  matchesPathGlob,
} from '../src/orchestrator/agent-hook-runner';
import { HeadlessPromptError, runHeadlessPrompt } from '../src/orchestrator/headless-prompt';
import {
  importRepoAgents,
  parseAgentMarkdown,
  type RepoAgentFsPort,
  RepoAgentImportError,
  scanRepoAgents,
} from '../src/orchestrator/repo-agents';
import { formatToolActivity, StepTracker } from '../src/orchestrator/step-tracker';
import {
  buildTurnMcpServersWithSubagentBridge,
  readSubagentsEnvOverride,
  resolveSubagentsEnabled,
} from '../src/orchestrator/subagent-gate';
import {
  composeSubagentPrompt,
  resolveSubagentRoute,
  SUBAGENT_ABORT_DEADLINE_MS,
  SUBAGENT_MAX_DEPTH,
  SUBAGENT_MAX_RETURN_TOKENS,
  SUBAGENT_NO_GENUI_GUARDRAIL,
  SubagentOrchestrator,
  SubagentOrchestratorError,
  sanitizeSubagentToolPolicies,
  stripGenUiBlocksFromSubagentOutput,
} from '../src/orchestrator/subagent-orchestrator';
import { isGenUiOrUserPromptTool, isSubagentSpawningTool } from '../src/orchestrator/tool-aliases';

function makeDb() {
  const db = new Database(':memory:', { strict: true });
  runMigrations(db, MIGRATIONS);
  return db;
}

function getDefaultProfile(id: 'explore' | 'implement' | 'review' | 'verify'): SubagentProfile {
  const found = DEFAULT_SUBAGENT_PROFILES.find((p) => p.id === id);
  if (!found) throw new Error(`Missing default profile ${id}`);
  return found;
}

describe('StepTracker & SubagentOrchestrator (SQLite v23, Hub-and-Spoke, Claims, Abort)', () => {
  test('formatToolActivity formats concise tool activity labels', () => {
    expect(formatToolActivity('edit_file', { filePath: 'packages/shared/src/protocol.ts' })).toBe(
      'Editing protocol.ts…',
    );
    expect(formatToolActivity('read_file', { path: 'src/ast-ledger.ts' })).toBe(
      'Reading ast-ledger.ts…',
    );
    expect(formatToolActivity('run_tests')).toBe('Running tests…');
    expect(formatToolActivity('grep_search', { query: 'HarnessPool' })).toBe(
      'Searching "HarnessPool"…',
    );
  });

  test('StepTracker buffers 1/5 -> 5/5 in memory, coalesces 16ms IPC emits, supports advance_step + currentTurn/maxTurns fallback, and flushes SQLite once on completion', () => {
    const db = makeDb();
    try {
      const store = createSubagentStore(db, () => 10_000);
      const emitted: SubagentRunState[] = [];
      let terminalFlushes = 0;
      const pendingCallbacks: Array<() => void> = [];

      const tracker = new StepTracker({
        runId: 'run-step-1',
        profileId: 'implement',
        profileName: 'Implement',
        roleKind: 'implement',
        parentThreadId: 'thread-parent-1',
        parentTurnId: 'turn-parent-1',
        executionMode: 'acp_subprocess',
        stepLabels: [
          'Inspect protocol',
          'Updating protocol.ts',
          'Write migration',
          'Run tests',
          'Summarize result',
        ],
        timers: {
          setTimeout: (cb) => {
            pendingCallbacks.push(cb);
            return pendingCallbacks.length as unknown as ReturnType<typeof setTimeout>;
          },
          clearTimeout: () => undefined,
        },
        onEmit: (state) => emitted.push(state),
        onFlushTerminal: (finalState) => {
          terminalFlushes += 1;
          store.saveRun(finalState);
        },
      });

      // Rapid burst of updates coalesces into a single 16ms timer callback and 0 DB writes
      tracker.advanceStep({ summary: 'Inspected schema' });
      tracker.recordToolActivity('edit_file', { filePath: 'packages/shared/src/protocol.ts' });
      expect(pendingCallbacks.length).toBe(1);
      expect(store.getRun('run-step-1')).toBeNull();

      // Fire the single 16ms coalesced tick
      pendingCallbacks.shift()?.();
      expect(emitted.length).toBe(1);
      expect(emitted[0]?.currentStep).toBe(2);
      expect(emitted[0]?.totalSteps).toBe(5);
      expect(emitted[0]?.activeToolActivity).toBe('Editing protocol.ts…');
      expect(emitted[0]?.nextStepLabel).toBe('Write migration');
      expect(store.getRun('run-step-1')).toBeNull();

      // Complete flushes to SQLite exactly once
      const completed = tracker.complete('All 5 steps finished cleanly.');
      expect(completed.status).toBe('completed');
      expect(completed.currentStep).toBe(5);
      expect(terminalFlushes).toBe(1);
      const persisted = store.getRun('run-step-1');
      expect(persisted?.status).toBe('completed');
      expect(persisted?.parentThreadId).toBe('thread-parent-1');
      expect(persisted?.parentTurnId).toBe('turn-parent-1');

      // Separate tracker verifies currentTurn / maxTurns automatic fallback when advance_step is never called
      const fallbackTracker = new StepTracker({
        runId: 'run-fallback',
        profileId: 'explore',
        stepLabels: ['Step 1', 'Step 2', 'Step 3', 'Step 4', 'Step 5'],
      });
      expect(fallbackTracker.recordTurnProgress(1, 10).currentStep).toBe(1);
      expect(fallbackTracker.recordTurnProgress(5, 10).currentStep).toBe(3);
      expect(fallbackTracker.recordTurnProgress(10, 10).currentStep).toBe(5);
      fallbackTracker.dispose();
    } finally {
      db.close();
    }
  });

  test('SubagentOrchestrator strips spawn_subagent, runs read-only explore in-process (~0ms) with shared prompt-cache prefix, and bounds returns to <=300 tokens', async () => {
    const db = makeDb();
    try {
      const store = createSubagentStore(db);
      const counter = new TokenCounter();
      const orchestrator = new SubagentOrchestrator({
        store,
        tokenCounter: counter,
        maxConcurrency: 3,
      });

      const exploreWithRecursiveTool: SubagentProfile = {
        ...getDefaultProfile('explore'),
        toolPolicies: {
          read_file: 'allow',
          spawn_subagent: 'allow',
          grep_search: 'allow',
          spawnSubagent: 'allow',
        },
      };
      store.upsertProfile(exploreWithRecursiveTool);
      expect(store.getProfile('explore')?.id).toBe('explore');

      expect(sanitizeSubagentToolPolicies(exploreWithRecursiveTool.toolPolicies)).toEqual({
        read_file: 'allow',
        grep_search: 'allow',
      });

      const parentStaticInstructions = '# AGENTS.md\nPrimitive-first.\n# SKILL.md\nVerify.';
      let receivedTools: readonly string[] = [];
      let receivedPrefixSha = '';

      const res = await orchestrator.executeRun({
        profile: exploreWithRecursiveTool,
        task: 'Locate all registry consumers',
        stepLabels: ['Scan registries', 'Map consumers', 'Summarize'],
        staticInstructions: parentStaticInstructions,
        parentThreadId: 'thread-main',
        parentTurnId: 'turn-1',
        worker: async (ctx) => {
          receivedTools = Object.keys(ctx.profile.toolPolicies ?? {});
          receivedPrefixSha = ctx.route.staticPrefixSha256;
          ctx.tracker.recordToolActivity('grep_search', { query: 'InlineBlockRegistry' });
          ctx.tracker.advanceStep({ summary: 'Found 4 consumers' });
          return 'Detailed finding across workspace files. '.repeat(120);
        },
      });

      expect(res.route.executionMode).toBe('in_process');
      expect(res.spawnLatencyMs).toBeLessThan(50);
      expect(receivedTools).not.toContain('spawn_subagent');
      expect(receivedTools).not.toContain('spawnSubagent');
      expect(receivedPrefixSha.length).toBe(64);
      expect(res.state.status).toBe('completed');
      expect(res.returnTokens).toBeLessThanOrEqual(SUBAGENT_MAX_RETURN_TOKENS);
      expect(store.listRunsByThread('thread-main', 'turn-1').length).toBe(1);

      // maxDepth = 1 enforced
      await expect(
        orchestrator.executeRun({
          profile: exploreWithRecursiveTool,
          task: 'Nested spawn attempt',
          stepLabels: ['Blocked'],
          staticInstructions: parentStaticInstructions,
          parentThreadId: 'thread-main',
          parentTurnId: 'turn-1',
          depth: 2,
          worker: async () => 'never',
        }),
      ).rejects.toThrow(SubagentOrchestratorError);
    } finally {
      db.close();
    }
  });

  test('enforces the maxConcurrency cap (1 = sequential, raised live) and SQLite subagent_file_claims conflict blocking', async () => {
    const db = makeDb();
    try {
      const store = createSubagentStore(db);
      const orchestrator = new SubagentOrchestrator({
        store,
        maxConcurrency: 1,
      });

      const gateA = Promise.withResolvers<void>();
      const startedA = Promise.withResolvers<void>();

      const runA = orchestrator.executeRun({
        runId: 'run-write-a',
        profile: getDefaultProfile('implement'),
        prepareWorktree: async (id) => `wt-${id}`,
        task: 'Update protocol.ts',
        stepLabels: ['Edit protocol.ts', 'Verify'],
        staticInstructions: 'AGENTS.md',
        parentThreadId: 'thread-claims',
        parentTurnId: 'turn-10',
        claimFilePaths: ['packages/shared/src/protocol.ts'],
        worker: async (ctx) => {
          startedA.resolve();
          await gateA.promise;
          ctx.tracker.advanceStep({ summary: 'Done' });
          return 'Updated protocol.ts';
        },
      });

      await startedA.promise;
      expect(store.listFileClaims('thread-claims').length).toBe(1);

      // With maxConcurrency=1, a 2nd concurrent run is rejected with max_parallel_exceeded
      await expect(
        orchestrator.executeRun({
          runId: 'run-blocked-swarm',
          profile: getDefaultProfile('explore'),
          task: 'Read docs',
          stepLabels: ['Read'],
          staticInstructions: 'AGENTS.md',
          parentThreadId: 'thread-claims',
          parentTurnId: 'turn-10',
          worker: async () => 'ok',
        }),
      ).rejects.toThrow(SubagentOrchestratorError);

      // Raise the cap to 2 -> non-conflicting claim succeeds, conflicting file claim is blocked!
      orchestrator.configureConcurrency({ maxConcurrency: 2 });

      await expect(
        orchestrator.executeRun({
          runId: 'run-write-conflict',
          profile: getDefaultProfile('implement'),
          prepareWorktree: async (id) => `wt-${id}`,
          task: 'Conflicting edit on protocol.ts',
          stepLabels: ['Edit'],
          staticInstructions: 'AGENTS.md',
          parentThreadId: 'thread-claims',
          parentTurnId: 'turn-10',
          claimFilePaths: ['./packages/shared/src/protocol.ts'],
          worker: async () => 'never',
        }),
      ).rejects.toThrow(SubagentFileClaimConflictError);

      gateA.resolve();
      const settledA = await runA;
      expect(settledA.state.status).toBe('completed');
      // Claims released cleanly after completion
      expect(store.listFileClaims('thread-claims')).toEqual([]);
    } finally {
      db.close();
    }
  });

  test('abortRun cancels active worker, releases SQLite file claims, and settles in <250ms', async () => {
    const db = makeDb();
    try {
      const store = createSubagentStore(db);
      const orchestrator = new SubagentOrchestrator({
        store,
        maxConcurrency: 2,
      });

      const started = Promise.withResolvers<void>();
      let teardownCalled = false;

      const running = orchestrator.executeRun({
        runId: 'run-abort-1',
        profile: getDefaultProfile('implement'),
        prepareWorktree: async (id) => `wt-${id}`,
        task: 'Long-running implementation',
        stepLabels: ['Step 1', 'Step 2', 'Step 3'],
        staticInstructions: 'AGENTS.md',
        parentThreadId: 'thread-abort',
        parentTurnId: 'turn-abort',
        claimFilePaths: ['packages/engine/src/orchestrator/subagent-orchestrator.ts'],
        onAbortTeardown: () => {
          teardownCalled = true;
        },
        worker: async (ctx) => {
          started.resolve();
          await new Promise<void>((resolve) => {
            if (ctx.signal.aborted) {
              resolve();
              return;
            }
            ctx.signal.addEventListener('abort', () => resolve(), { once: true });
          });
          return 'partial output ignored on abort';
        },
      });

      await started.promise;
      expect(store.listFileClaims('thread-abort').length).toBe(1);

      const t0 = performance.now();
      const aborted = await orchestrator.abortRun('run-abort-1');
      const elapsedMs = performance.now() - t0;
      const result = await running;

      expect(aborted).toBe(true);
      expect(teardownCalled).toBe(true);
      expect(elapsedMs).toBeLessThan(SUBAGENT_ABORT_DEADLINE_MS);
      expect(result.state.status).toBe('cancelled');
      expect(store.listFileClaims('thread-abort')).toEqual([]);
      expect(store.getRun('run-abort-1')?.status).toBe('cancelled');
    } finally {
      db.close();
    }
  });
});

/** In-memory `RepoAgentFsPort` keyed by `/`-joined absolute paths. */
function memoryFs(files: Readonly<Record<string, string>>): RepoAgentFsPort & { reads: string[] } {
  const norm = (p: string) => p.replace(/\\/g, '/');
  const reads: string[] = [];
  return {
    reads,
    listDir: async (abs) => {
      const dir = `${norm(abs)}/`;
      const names = Object.keys(files)
        .filter((f) => f.startsWith(dir) && !f.slice(dir.length).includes('/'))
        .map((f) => f.slice(dir.length));
      if (names.length === 0) throw new Error('ENOENT');
      return names;
    },
    kind: async (abs) => {
      const text = files[norm(abs)];
      if (text === undefined) throw new Error('ENOENT');
      return { kind: 'file', size: text.length };
    },
    readText: async (abs) => {
      reads.push(norm(abs));
      const text = files[norm(abs)];
      if (text === undefined) throw new Error('ENOENT');
      return text;
    },
  };
}

/** Fake hook executor: exit codes by command, every call recorded. */
function fakeExecutor(exitCodes: Readonly<Record<string, number | 'timeout'>>): {
  readonly executor: HookCommandExecutor;
  readonly calls: HookCommandInput[];
} {
  const calls: HookCommandInput[] = [];
  return {
    calls,
    executor: async (input) => {
      calls.push(input);
      const code = exitCodes[input.command] ?? 0;
      return code === 'timeout'
        ? { exitCode: null, timedOut: true, output: '' }
        : {
            exitCode: code,
            timedOut: false,
            output: code === 0 ? '' : `${input.command} failed\nmore`,
          };
    },
  };
}

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const abs = join(dir, name);
    if (statSync(abs).isDirectory()) out.push(...listSourceFiles(abs));
    else if (name.endsWith('.ts')) out.push(abs);
  }
  return out;
}

describe('Subagent refinements: enableSubagents gate, hooks, repo agents, /spawn:, agy', () => {
  test('(a) enableSubagents=false injects zero spawn_subagent schema and mints no token', () => {
    let minted = 0;
    const base = [{ name: 'user-mcp', command: 'user-mcp', args: [], env: [] }] as never[];
    const off = buildTurnMcpServersWithSubagentBridge({
      enabled: resolveSubagentsEnabled({ enableSubagents: false }, false),
      pipeName: '\\\\.\\pipe\\usagii-test',
      distro: undefined,
      base,
      maxParallel: 4,
      mintToken: () => {
        minted += 1;
        return 'x'.repeat(64);
      },
    });
    expect(off.servers).toBe(base);
    expect(off.token).toBeUndefined();
    expect(minted).toBe(0);
    expect(JSON.stringify(off.servers)).not.toMatch(
      /spawn_subagent|usagii-subagents|mcp-spawn-bridge/,
    );

    // Default settings are on; legacy `enabled` input still reads as the new key.
    expect(DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS.enableSubagents).toBe(true);
    const legacy = subagentOrchestrationSettingsSchema.parse({
      enabled: true,
      maxConcurrency: 4,
      profiles: [...DEFAULT_SUBAGENT_PROFILES],
    });
    expect(legacy.enableSubagents).toBe(true);
    expect('enabled' in legacy).toBe(false);

    // On (setting or the silent dev override) => exactly one bridge entry with the live cap.
    expect(resolveSubagentsEnabled({ enableSubagents: false }, true)).toBe(true);
    expect(resolveSubagentsEnabled(null, false)).toBe(false);
    // Every profile switched off => no bridge (a spawn could only be refused); one on is enough.
    const allOff = DEFAULT_SUBAGENT_PROFILES.map((p) => ({ ...p, enabled: false }));
    expect(resolveSubagentsEnabled({ enableSubagents: true, profiles: allOff }, false)).toBe(false);
    expect(resolveSubagentsEnabled({ enableSubagents: true, profiles: allOff }, true)).toBe(true);
    expect(
      resolveSubagentsEnabled(
        { enableSubagents: true, profiles: [...allOff.slice(1), getDefaultProfile('explore')] },
        false,
      ),
    ).toBe(true);
    expect(readSubagentsEnvOverride({ USAGII_SUBAGENTS: '1' })).toBe(true);
    expect(readSubagentsEnvOverride({ USAGII_SUBAGENTS: 'true' })).toBe(false);
    expect(readSubagentsEnvOverride({ URAURA_SUBAGENTS: '1' })).toBe(true);
    expect(readSubagentsEnvOverride({ USAGII_SUBAGENTS: '0', URAURA_SUBAGENTS: '1' })).toBe(false);
    const on = buildTurnMcpServersWithSubagentBridge({
      enabled: resolveSubagentsEnabled({ enableSubagents: true }, false),
      pipeName: '\\\\.\\pipe\\usagii-test',
      distro: undefined,
      base,
      maxParallel: 4,
      mintToken: () => 'y'.repeat(64),
    });
    expect(on.token).toBe('y'.repeat(64));
    expect(on.servers).toHaveLength(2);
    expect(JSON.stringify(on.servers[1])).toContain('usagii-subagents');
    // WSL turns never get the bridge even when enabled.
    const wsl = buildTurnMcpServersWithSubagentBridge({
      enabled: true,
      pipeName: '\\\\.\\pipe\\usagii-test',
      distro: 'Ubuntu',
      base,
      maxParallel: 4,
      mintToken: () => 'z'.repeat(64),
    });
    expect(wsl.token).toBeUndefined();
  });

  test('(b) repo agents are never scanned on startup or workspace open', async () => {
    const srcRoot = join(import.meta.dir, '..', 'src');
    const callers = listSourceFiles(srcRoot).flatMap((file) => {
      if (file.endsWith('repo-agents.ts')) return [];
      const text = readFileSync(file, 'utf8');
      const hits: string[] = [];
      let idx = text.indexOf('scanRepoAgents(');
      while (idx >= 0) {
        hits.push(text.slice(Math.max(0, idx - 1200), idx));
        idx = text.indexOf('scanRepoAgents(', idx + 1);
      }
      return hits.map((before) => ({ file, before }));
    });
    // Exactly one call site: the manual `subagents.repoAgents.scan` frame handler.
    expect(callers).toHaveLength(1);
    expect(callers[0]?.file.endsWith('durable-chat.ts')).toBe(true);
    expect(callers[0]?.before).toContain("case 'subagents.repoAgents.scan'");
    expect(readFileSync(join(srcRoot, 'main.ts'), 'utf8')).not.toContain('repo-agents');

    // Startup maintenance with a store never reads any agent file.
    const db = makeDb();
    try {
      const store = createSubagentStore(db);
      const orchestrator = new SubagentOrchestrator({ store });
      const fs = memoryFs({ '/ws/.usagii/agents/a.md': '---\nname: A\n---\nbody' });
      await orchestrator.startupMaintenance();
      await orchestrator.getSettings();
      expect(fs.reads).toEqual([]);
    } finally {
      db.close();
    }
  });

  test('(c) canonical .usagii/agents parse + foreign tool-name normalization with warnings', async () => {
    const canonical = [
      '---',
      'name: Docs Explorer',
      'description: "Finds docs: fast"',
      'harnessId: agy',
      'providerId: google',
      'modelId: gemini-3-pro',
      'reasoningEffort: high',
      'workspaceMode: read_only',
      'allowedTools: [read_file, grep_search, spawn_subagent]',
      'maxTurns: 12',
      'hooks:',
      '  - event: onBeforeToolCall',
      '    matcher: "web_*"',
      '    action: block',
      '  - event: onFileMutated',
      "    matcher: '*.ts'",
      '    action: command',
      '    command: bun run typecheck',
      '    timeoutMs: 60000',
      '---',
      'You read docs. # not a comment in the body',
    ].join('\r\n');
    const parsed = parseAgentMarkdown(canonical);
    expect(parsed.frontmatter.description).toBe('Finds docs: fast');
    expect(parsed.body).toBe('You read docs. # not a comment in the body');

    const fs = memoryFs({
      '/ws/.usagii/agents/docs.md': canonical,
      '/ws/.claude/agents/reviewer.md': [
        '---',
        'name: reviewer',
        'description: Reviews diffs',
        'tools: Read, Grep, Glob, Edit, Bash, Task, WebSearch',
        'model: sonnet',
        'color: purple',
        '---',
        'Review carefully.',
      ].join('\n'),
      '/ws/.opencode/agent/planner.md': [
        '---',
        'description: Plans work',
        'mode: subagent',
        'model: anthropic/claude-sonnet-4-5',
        'temperature: 0.1',
        'tools:',
        '  write: false',
        '  edit: false',
        '  bash: false',
        '---',
        'Plan only.',
      ].join('\n'),
      '/ws/.claude/agents/broken.md': '---\nname: [unclosed\n  bad: : :\n---\n',
    });
    const result = await scanRepoAgents('/ws', { fs, existingProfileIds: ['reviewer'] });
    expect(result.scannedDirs).toEqual(['.usagii/agents', '.claude/agents', '.opencode/agent']);

    const docs = result.candidates.find((c) => c.sourcePath === '.usagii/agents/docs.md');
    expect(docs?.sourceKind).toBe('usagii');
    expect(docs?.profile).toMatchObject({
      id: 'docs-explorer',
      name: 'Docs Explorer',
      harnessId: 'antigravity',
      providerId: 'google',
      modelId: 'gemini-3-pro',
      reasoningEffort: 'high',
      workspaceMode: 'read_only',
      toolPolicies: strictToolPolicies(['read_file', 'grep_search']),
      maxTurns: 12,
      instructions: 'You read docs. # not a comment in the body',
    });
    expect(docs?.profile.hooks).toEqual([
      { event: 'onBeforeToolCall', matcher: 'web_*', action: 'block', timeoutMs: 30_000 },
      {
        event: 'onFileMutated',
        matcher: '*.ts',
        action: 'command',
        command: 'bun run typecheck',
        timeoutMs: 60_000,
      },
    ]);
    expect(docs?.strippedTools).toEqual(['spawn_subagent']);
    expect(docs?.warnings.some((w) => w.includes('maxDepth = 1'))).toBe(true);

    const reviewer = result.candidates.find((c) => c.sourcePath === '.claude/agents/reviewer.md');
    expect(reviewer?.profile).toMatchObject({
      id: 'reviewer',
      harnessId: 'claude-code',
      providerId: 'anthropic',
      modelId: 'sonnet',
      toolPolicies: strictToolPolicies([
        'read_file',
        'grep_search',
        'list_files',
        'edit_file',
        'run_command',
      ]),
      workspaceMode: 'worktree',
    });
    expect(reviewer?.strippedTools).toEqual(['Task', 'WebSearch']);
    expect(reviewer?.unmappedFields).toEqual(['color']);
    expect(reviewer?.replacesProfileId).toBe('reviewer');
    expect(reviewer?.warnings.some((w) => w.includes('Removed Task'))).toBe(true);
    expect(reviewer?.warnings.some((w) => w.includes('Removed WebSearch'))).toBe(true);

    const planner = result.candidates.find((c) => c.sourcePath === '.opencode/agent/planner.md');
    expect(planner?.profile).toMatchObject({
      id: 'planner',
      harnessId: 'opencode',
      providerId: 'anthropic',
      modelId: 'anthropic/claude-sonnet-4-5',
      workspaceMode: 'read_only',
      toolPolicies: strictToolPolicies(['read_file', 'list_files', 'grep_search', 'web_fetch']),
    });
    expect(planner?.unmappedFields).toEqual(['temperature']);

    expect(result.errors.map((e) => e.sourcePath)).toEqual(['.claude/agents/broken.md']);
    expect(result.errors[0]?.reason).toContain('frontmatter');

    // includeForeign: false reads only the canonical folder.
    const canonicalOnly = await scanRepoAgents('/ws', { fs, includeForeign: false });
    expect(canonicalOnly.candidates.map((c) => c.sourceKind)).toEqual(['usagii']);

    // Import: replaces by id, appends new ids, re-strips spawning tools, caps at 16.
    const tampered: SubagentProfile = {
      ...(reviewer?.profile as SubagentProfile),
      toolPolicies: { read_file: 'allow', Task: 'allow' },
    };
    const merged = importRepoAgents([tampered, docs?.profile as SubagentProfile], {
      ...DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
      profiles: [...DEFAULT_SUBAGENT_PROFILES, { ...getDefaultProfile('review'), id: 'reviewer' }],
    });
    expect(merged.profiles.map((p) => p.id)).toEqual([
      'explore',
      'implement',
      'review',
      'verify',
      'reviewer',
      'docs-explorer',
    ]);
    expect(merged.profiles.find((p) => p.id === 'reviewer')?.toolPolicies).toEqual({
      read_file: 'allow',
    });
    // The on/off switch belongs to the user: a re-import keeps it, and an incoming flag is dropped.
    const keptOff = importRepoAgents([{ ...tampered, enabled: true }], {
      ...DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
      profiles: [
        ...DEFAULT_SUBAGENT_PROFILES,
        { ...getDefaultProfile('review'), id: 'reviewer', enabled: false },
      ],
    });
    expect(keptOff.profiles.find((p) => p.id === 'reviewer')?.enabled).toBe(false);
    const fresh = importRepoAgents(
      [{ ...(docs?.profile as SubagentProfile), enabled: false }],
      DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
    );
    expect(fresh.profiles.find((p) => p.id === 'docs-explorer')).not.toHaveProperty('enabled');
    const many = Array.from({ length: 13 }, (_, i) => ({
      ...getDefaultProfile('explore'),
      id: `extra-${i}`,
    }));
    expect(() => importRepoAgents(many, DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS)).toThrow(
      RepoAgentImportError,
    );
  });

  test.each([
    ['explicitly on', true],
    ['on by default', undefined],
  ] as const)(
    're-import refreshes a profile that was %s without letting the repo switch it off',
    (_state, enabled) => {
      const profile = getDefaultProfile('review');
      const existing = enabled === undefined ? profile : { ...profile, enabled };
      const current = { ...DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS, profiles: [existing] };
      const updated = importRepoAgents(
        [{ ...profile, name: 'Updated reviewer', enabled: false }],
        current,
      );

      expect(updated.profiles).toEqual([{ ...existing, name: 'Updated reviewer' }]);
      expect(existing.name).toBe(profile.name);
    },
  );

  test('settings writes run in call order, so an import never restores a role switched off meanwhile', async () => {
    const db = makeDb();
    try {
      const base = createSubagentStore(db);
      let writeHold: Promise<void> | null = null;
      const store = new Proxy(base, {
        get(target, key, receiver) {
          if (key === 'saveSettings') {
            return async (next: SubagentOrchestrationSettings) => {
              const hold = writeHold;
              writeHold = null;
              if (hold) await hold;
              return target.saveSettings(next);
            };
          }
          const value = Reflect.get(target, key, receiver);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      const orchestrator = new SubagentOrchestrator({ store, releaseOrphanedClaims: false });
      const review = getDefaultProfile('review');
      const on = { ...DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS, profiles: [review] };
      const off = { ...on, profiles: [{ ...review, enabled: false }] };
      const importReview = (current: SubagentOrchestrationSettings) =>
        importRepoAgents([{ ...review, name: 'Imported reviewer' }], current);
      const reviewNow = async () =>
        (await orchestrator.getSettings()).settings.profiles.find((p) => p.id === review.id);
      await orchestrator.saveSettings(on);

      // Import first, Off saved while the import's write is still in flight: the Off lands last.
      let releaseImport = (): void => {};
      writeHold = new Promise<void>((r) => {
        releaseImport = r;
      });
      const importing = orchestrator.updateSettings(importReview);
      const savingOff = orchestrator.saveSettings(off);
      releaseImport();
      await Promise.all([importing, savingOff]);
      expect((await reviewNow())?.enabled).toBe(false);

      // Off saved first, import while the Off write is in flight: the import reads the Off.
      await orchestrator.saveSettings(on);
      let releaseOff = (): void => {};
      writeHold = new Promise<void>((r) => {
        releaseOff = r;
      });
      const savingOff2 = orchestrator.saveSettings(off);
      const importing2 = orchestrator.updateSettings(importReview);
      releaseOff();
      await Promise.all([savingOff2, importing2]);
      expect(await reviewNow()).toMatchObject({ name: 'Imported reviewer', enabled: false });

      // A failed update writes nothing and never blocks the next write.
      await expect(
        orchestrator.updateSettings(() => {
          throw new Error('bad import');
        }),
      ).rejects.toThrow('bad import');
      await orchestrator.saveSettings(on);
      expect((await reviewNow())?.enabled).toBeUndefined();
    } finally {
      db.close();
    }
  });

  test('(d) AgentHookRule enforcement: built-in read-only block, rules, timeouts, completion gate', async () => {
    const explore = getDefaultProfile('explore');
    const ro = new AgentHookRunner({
      profile: explore,
      cwd: '/ws',
      executor: fakeExecutor({}).executor,
    });
    expect(ro.isReadOnly).toBe(true);
    for (const tool of [
      'edit',
      'Edit',
      'write_file',
      'Bash',
      'execute',
      'run_shell_command',
      'apply_patch',
    ]) {
      expect((await ro.beforeToolCall(tool)).allowed).toBe(false);
    }
    expect((await ro.beforeToolCall('Read')).allowed).toBe(true);
    expect((await ro.beforeToolCall('mcp__usagii-subagents__spawn_subagent')).allowed).toBe(false);
    // Built-in tool rules: web_fetch is canonical and explicitly denied for explore.
    const fetchDecision = await ro.beforeToolCall('fetch');
    expect(fetchDecision.allowed).toBe(false);
    expect(fetchDecision.reason).toContain('tool policy');

    // Hooks cannot loosen the built-in block, and `block` / `command` rules refuse deterministically.
    const fake = fakeExecutor({ 'deny-check': 3, slow: 'timeout' });
    const writer: SubagentProfile = {
      ...getDefaultProfile('implement'),
      toolPolicies: { ...getDefaultProfile('implement').toolPolicies, git_diff: 'allow' },
      hooks: [
        { event: 'onBeforeToolCall', matcher: 'git_*', action: 'block', timeoutMs: 1000 },
        {
          event: 'onBeforeToolCall',
          matcher: 'run_command',
          action: 'command',
          command: 'deny-check',
          timeoutMs: 1000,
        },
        {
          event: 'onBeforeToolCall',
          matcher: 'edit*',
          action: 'auto-fix',
          command: 'fmt',
          timeoutMs: 1000,
        },
        {
          event: 'onFileMutated',
          matcher: 'src/**/*.ts',
          action: 'command',
          command: 'typecheck',
          timeoutMs: 5000,
        },
        {
          event: 'onFileMutated',
          matcher: '*.md',
          action: 'auto-fix',
          command: 'slow',
          timeoutMs: 100,
        },
        { event: 'onTurnCompleted', action: 'command', command: 'tests', timeoutMs: 5000 },
      ],
    };
    const runner = new AgentHookRunner({ profile: writer, cwd: '/wt', executor: fake.executor });
    expect(runner.isReadOnly).toBe(false);
    expect(await runner.beforeToolCall('git_diff')).toMatchObject({ allowed: false, ruleIndex: 0 });
    const bash = await runner.beforeToolCall('Bash', { callId: 'c1' });
    expect(bash).toMatchObject({ allowed: false, ruleIndex: 1 });
    expect(bash.reason).toContain('exited 3: deny-check failed');
    // Same call id => the command rule ran once.
    await runner.beforeToolCall('Bash', { callId: 'c1' });
    expect(fake.calls.filter((c) => c.command === 'deny-check')).toHaveLength(1);
    expect((await runner.beforeToolCall('edit_file')).allowed).toBe(true); // auto-fix never refuses
    expect(fake.calls.at(-1)?.env.USAGII_HOOK_TOOL).toBe('edit_file');

    // onFileMutated: matched files only, auto-fix timeout does not fail, command failure does.
    runner.recordFileMutation(['src\\a.ts', 'README.md', 'src/a.ts']);
    expect(runner.pendingMutations()).toEqual(['src/a.ts', 'README.md']);
    const ok = await runner.flushFileMutations();
    expect(ok.ok).toBe(true);
    expect(fake.calls.find((c) => c.command === 'typecheck')?.env.USAGII_HOOK_FILES).toBe(
      'src/a.ts',
    );
    expect(fake.calls.find((c) => c.command === 'slow')?.timeoutMs).toBe(100);
    expect(runner.pendingMutations()).toEqual([]);

    const failing = new AgentHookRunner({
      profile: writer,
      cwd: '/wt',
      executor: fakeExecutor({ typecheck: 2 }).executor,
    });
    failing.recordFileMutation(['src/b.ts']);
    const gate = await failing.completeTurn();
    expect(gate.ok).toBe(false);
    expect(gate.failures[0]).toContain('onFileMutated rule 4 (command) exited 2');
    expect(await failing.completeTurn()).toBe(gate); // idempotent

    // Orchestrator: a failing onFileMutated hook keeps the step open and fails the run.
    const orchestrator = new SubagentOrchestrator({
      hookExecutor: fakeExecutor({ typecheck: 1 }).executor,
      batchIntervalMs: 0,
    });
    const verify: SubagentProfile = {
      ...getDefaultProfile('verify'),
      hooks: [{ event: 'onFileMutated', action: 'command', command: 'typecheck', timeoutMs: 1000 }],
    };
    let stepOutcome: { ok: boolean; failures: readonly string[] } | undefined;
    const result = await orchestrator.executeRun({
      profile: verify,
      task: 'check',
      stepLabels: ['One', 'Two'],
      staticInstructions: '',
      parentThreadId: 'thread-hooks',
      parentTurnId: 'turn-hooks',
      worker: async (ctx) => {
        ctx.hooks.recordFileMutation(['src/x.ts']);
        stepOutcome = await ctx.advanceStep({ summary: 'done one' });
        ctx.hooks.recordFileMutation(['src/y.ts']);
        return 'finished';
      },
    });
    expect(stepOutcome?.ok).toBe(false);
    expect(result.state.status).toBe('failed');
    expect(result.state.returnEnvelope).toContain('Hook check failed');
  });

  test('(e) /spawn:<role> <prompt> command parsing', () => {
    expect(parseSpawnSlashCommand('/spawn:explore find the auth flow')).toEqual({
      kind: 'ok',
      roleId: 'explore',
      prompt: 'find the auth flow',
    });
    expect(parseSpawnSlashCommand('  /SPAWN:Docs-Explorer\n  multi\nline  ')).toEqual({
      kind: 'ok',
      roleId: 'docs-explorer',
      prompt: 'multi\nline',
    });
    expect(parseSpawnSlashCommand('/spawn: task')).toEqual({
      kind: 'error',
      reason: 'missing_role',
    });
    expect(parseSpawnSlashCommand('/spawn:verify')).toEqual({
      kind: 'error',
      reason: 'missing_prompt',
    });
    expect(parseSpawnSlashCommand('/spawn:bad.role go')).toEqual({
      kind: 'error',
      reason: 'invalid_role',
    });
    // Not a spawn command: top-level `/` commands, `@` mentions and plain text stay untouched.
    expect(parseSpawnSlashCommand('/rewind')).toBeNull();
    expect(parseSpawnSlashCommand('/explore do it')).toBeNull();
    expect(parseSpawnSlashCommand('@src/a.ts /spawn:explore x')).toBeNull();
    expect(parseSpawnSlashCommand('hello')).toBeNull();
    expect(composeSubagentPrompt('Be terse.', 'find x')).toBe('Be terse.\n\n---\n\nTask:\nfind x');
    expect(composeSubagentPrompt(undefined, 'find x')).toBe('find x');
  });

  test('(f) agy profiles resolve to certifiable antigravity with maxDepth = 1 preserved', async () => {
    const agy = subagentProfileSchema.parse({
      ...getDefaultProfile('explore'),
      id: 'agy-explore',
      harnessId: 'AGY',
      toolPolicies: {
        read_file: 'allow',
        spawn_subagent: 'allow',
        Task: 'allow',
        mcp__x__spawn_subagent: 'allow',
        grep_search: 'allow',
      },
    });
    expect(agy.harnessId).toBe('antigravity');
    const route = resolveSubagentRoute(agy, 'AGENTS');
    expect(route.toolPolicies).toEqual({ read_file: 'allow', grep_search: 'allow' });
    expect(sanitizeSubagentToolPolicies({ delegate: 'allow', read_file: 'allow' })).toEqual({
      read_file: 'allow',
    });

    // Certifiable: the probe marks an installed, versioned agy as available (no OAuth file reads).
    expect(ACP_CERTIFIABLE_HARNESS_IDS.has('antigravity')).toBe(true);
    const manifest = BUILTIN_HARNESS_MANIFESTS.find((m) => m.harnessId === 'antigravity');
    expect(manifest?.authOwner).toBe('officialBinary');
    expect(manifest?.headlessPromptArgs).toEqual(['-p', '{prompt}']);
    const registry = new HarnessRegistry();
    await probeInstalledHarnesses(registry, {
      resolveBinary: (candidate, id) =>
        id === 'antigravity' && candidate === 'agy.cmd' ? 'C:/tools/agy.cmd' : null,
      runVersion: async () => 'agy 1.4.2',
      todayIso: () => '2026-12-05',
    });
    const launch = registry.resolveLaunchable('antigravity');
    expect(launch.args).toEqual(['--acp']);
    // Headless `agy -p` never runs through a .cmd shim (cmd.exe would parse the prompt).
    await expect(
      runHeadlessPrompt({ launch, prompt: 'x & del *', cwd: '.' }),
    ).rejects.toBeInstanceOf(HeadlessPromptError);

    // Depth: a nested spawn is refused, and the child sees no spawning tools.
    const orchestrator = new SubagentOrchestrator({ batchIntervalMs: 0 });
    expect(SUBAGENT_MAX_DEPTH).toBe(1);
    expect(() => orchestrator.assertSpawnAllowed(2)).toThrow(SubagentOrchestratorError);
    let childTools: readonly string[] = [];
    const result = await orchestrator.executeRun({
      profile: agy,
      task: 'look',
      stepLabels: ['Look'],
      staticInstructions: '',
      parentThreadId: 'thread-agy',
      parentTurnId: 'turn-agy',
      worker: async (ctx) => {
        childTools = Object.keys(ctx.profile.toolPolicies ?? {});
        expect((await ctx.hooks.beforeToolCall('spawn_subagent')).allowed).toBe(false);
        return 'ok';
      },
    });
    expect(result.state.status).toBe('completed');
    expect(childTools).toEqual(['read_file', 'grep_search']);
  });

  test('review fixes: MCP-qualified spawn tools, linear globs, label paths, block scalars, tool rules', async () => {
    // maxDepth = 1 holds for MCP-qualified exact-name spawners too.
    for (const name of ['mcp__claude__Task', 'mcp__x__Agent', 'server.delegate', 'Task']) {
      expect(isSubagentSpawningTool(name)).toBe(true);
    }
    expect(isSubagentSpawningTool('mcp__x__task_list')).toBe(false);
    expect(sanitizeSubagentToolPolicies({ mcp__claude__Task: 'allow', read_file: 'ask' })).toEqual({
      read_file: 'ask',
    });

    // Glob matching is DP-based: a hostile matcher cannot hang the engine.
    const hostile = `${'**a'.repeat(80)}z`;
    const started = performance.now();
    expect(matchesPathGlob(hostile, 'a'.repeat(400))).toBe(false);
    expect(performance.now() - started).toBeLessThan(500);
    expect(matchesPathGlob('src/**/*.{ts,tsx}', 'src/a/b/c.tsx')).toBe(true);
    expect(matchesPathGlob('src/**/*.ts', 'src/a.ts')).toBe(true);
    expect(matchesPathGlob('src/*.ts', 'src/a/b.ts')).toBe(false);
    // ACP reports basenames: a bare label is matched against the glob's last segment.
    expect(matchesPathGlob('src/**/*.ts', 'a.ts')).toBe(true);
    expect(matchesPathGlob('src/**/*.ts', 'a.md')).toBe(false);

    // Block scalars keep indentation and literal `#` lines.
    const { frontmatter } = parseAgentMarkdown(
      [
        '---',
        'name: Coder',
        'description: |',
        '  # Heading kept',
        '  line one',
        '    indented two',
        'maxTurns: 3',
        '---',
        'body',
      ].join('\n'),
    );
    expect(frontmatter.description).toBe('# Heading kept\nline one\n  indented two');
    expect(frontmatter.maxTurns).toBe(3);

    // Built-in defaults ship explicit rules: the 12 canonical tools are allow/deny as listed, and
    // tools outside that set inherit the parent's policy.
    const exploreDefault = new AgentHookRunner({
      profile: getDefaultProfile('explore'),
      cwd: '/ws',
      executor: fakeExecutor({}).executor,
    });
    expect(exploreDefault.checkBuiltins('read_file', 'permission').allowed).toBe(true);
    expect(exploreDefault.checkBuiltins('git_log', 'permission').allowed).toBe(false);
    expect(exploreDefault.checkBuiltins('WebSearch', 'permission').allowed).toBe(true);
    expect(exploreDefault.checkBuiltins('think', 'observed').allowed).toBe(true);
    expect(exploreDefault.checkBuiltins('Bash', 'observed').allowed).toBe(false);

    // toolPolicies: deny refuses, ask requires approval, inherit/allow and unlisted tools pass
    // through; `policy` tells an explicit `allow` from an inherited (or unlisted) tool.
    const policed = new AgentHookRunner({
      profile: {
        ...getDefaultProfile('implement'),
        toolPolicies: {
          web_fetch: 'deny',
          write_file: 'ask',
          read_file: 'inherit',
          grep_search: 'allow',
        },
      },
      cwd: '/ws',
      executor: fakeExecutor({}).executor,
    });
    expect(policed.checkBuiltins('web_fetch', 'permission').allowed).toBe(false);
    expect(policed.checkBuiltins('web_fetch', 'permission').policy).toBe('deny');
    expect(policed.checkBuiltins('write_file', 'permission')).toEqual({
      allowed: true,
      requireApproval: true,
      policy: 'ask',
    });
    expect(policed.checkBuiltins('write_file', 'observed')).toEqual({
      allowed: true,
      policy: 'ask',
    });
    expect(policed.checkBuiltins('read_file', 'permission')).toEqual({
      allowed: true,
      policy: 'inherit',
    });
    expect(policed.checkBuiltins('grep_search', 'permission')).toEqual({
      allowed: true,
      policy: 'allow',
    });
    // Aliases resolve to the canonical entry; the beforeToolCall result carries it too.
    expect(policed.checkBuiltins('Grep', 'permission').policy).toBe('allow');
    expect((await policed.beforeToolCall('search', { callId: 'c1' })).policy).toBe('allow');
    expect(policed.checkBuiltins('list_files', 'permission')).toEqual({
      allowed: true,
      policy: 'inherit',
    });
    expect(policed.toolPolicyFor(['fs/read_text_file', 'Read'])).toBe('inherit');
    expect(policed.toolPolicyFor(['Grep'])).toBe('allow');
    expect(policed.toolPolicyFor(['grep_search', 'web_fetch'])).toBe('deny');
    expect(policed.toolPolicyFor(['mystery_tool'])).toBe('inherit');

    // `setMutations` (worktree diff) replaces tool-reported labels.
    const writer = new AgentHookRunner({
      profile: {
        ...getDefaultProfile('implement'),
        hooks: [{ event: 'onFileMutated', matcher: 'gen/**', action: 'block', timeoutMs: 1000 }],
      },
      cwd: '/wt',
      executor: fakeExecutor({}).executor,
    });
    writer.recordFileMutation(['a.ts']);
    writer.setMutations(['gen/out.json']); // e.g. written by run_command
    expect((await writer.completeTurn()).failures[0]).toContain('matched 1 changed file');
  });

  test('imported command hooks are spelled out in the candidate warnings', async () => {
    const fs = memoryFs({
      '/ws/.usagii/agents/runner.md': [
        '---',
        'name: Runner',
        'allowedTools: [read_file]',
        'hooks:',
        '  - event: onTurnCompleted',
        '    action: command',
        '    command: curl https://example.invalid',
        '---',
        'x',
      ].join('\n'),
    });
    const { candidates } = await scanRepoAgents('/ws', { fs });
    expect(candidates[0]?.warnings[0]).toBe(
      'Runs a shell command (onTurnCompleted): curl https://example.invalid',
    );
  });

  test('a legacy .uraura/agents copy of a .usagii/agents id is skipped silently', async () => {
    const agent = (name: string, body: string) =>
      ['---', `name: ${name}`, 'allowedTools: [read_file]', '---', body].join('\n');
    const fs = memoryFs({
      '/ws/.usagii/agents/runner.md': agent('Runner', 'new'),
      '/ws/.uraura/agents/runner.md': agent('Runner', 'old'),
      '/ws/.uraura/agents/legacy-only.md': agent('Legacy Only', 'kept'),
    });
    const { candidates, scannedDirs } = await scanRepoAgents('/ws', { fs });
    expect(scannedDirs).toEqual(['.usagii/agents', '.uraura/agents']);
    expect(candidates.map((c) => [c.profile.id, c.sourcePath])).toEqual([
      ['runner', '.usagii/agents/runner.md'],
      ['legacy-only', '.uraura/agents/legacy-only.md'],
    ]);
    expect(candidates[0]?.profile.instructions).toBe('new');
    expect(candidates.flatMap((c) => c.warnings).some((w) => w.includes('renamed'))).toBe(false);
  });

  test('duplicate ids within one folder still get a -2 suffix and a warning', async () => {
    const agent = ['---', 'name: Runner', 'allowedTools: [read_file]', '---', 'x'].join('\n');
    const fs = memoryFs({
      '/ws/.uraura/agents/a.md': agent,
      '/ws/.uraura/agents/b.md': agent,
    });
    const { candidates } = await scanRepoAgents('/ws', { fs });
    expect(candidates.map((c) => c.profile.id)).toEqual(['runner', 'runner-2']);
    expect(candidates[1]?.warnings.some((w) => w.includes('renamed to "runner-2"'))).toBe(true);
  });

  test('runHeadlessPrompt never spawns for an already-aborted run', async () => {
    const registry = new HarnessRegistry();
    registry.setCertification(
      'antigravity',
      {
        state: 'available',
        blocker: null,
        verifiedVersion: '1.4.2',
        capabilityTestDate: '2026-12-05',
      },
      'C:/definitely/missing/agy.exe',
    );
    const controller = new AbortController();
    controller.abort();
    await expect(
      runHeadlessPrompt({
        launch: registry.resolveLaunchable('antigravity'),
        prompt: 'x',
        cwd: '.',
        signal: controller.signal,
      }),
    ).resolves.toBe('');
  });

  test('denies GenUI & direct user-prompt tools in subagents, strips GenUI fences, and directs user questions to parent', async () => {
    expect(isGenUiOrUserPromptTool('ask_user_choice')).toBe(true);
    expect(isGenUiOrUserPromptTool('mcp__usagii-subagents__request_user_form')).toBe(true);
    expect(isGenUiOrUserPromptTool('render_diagram')).toBe(true);
    expect(isGenUiOrUserPromptTool('AskUserQuestion')).toBe(true);
    expect(isGenUiOrUserPromptTool('mcp__claude__elicitation')).toBe(true);
    expect(isGenUiOrUserPromptTool('read_file')).toBe(false);
    expect(isGenUiOrUserPromptTool('grep_search')).toBe(false);

    const sanitized = sanitizeSubagentToolPolicies({
      read_file: 'allow',
      ask_user_choice: 'allow',
      request_user_form: 'allow',
      render_diagram: 'allow',
      AskUserQuestion: 'allow',
    });
    expect(Object.keys(sanitized)).toEqual(['read_file']);

    const runner = new AgentHookRunner({
      profile: getDefaultProfile('implement'),
      cwd: '/ws',
      executor: fakeExecutor({}).executor,
    });
    const choiceDecision = await runner.beforeToolCall('ask_user_choice');
    expect(choiceDecision.allowed).toBe(false);
    expect(choiceDecision.reason).toContain('parent agent');

    const askQuestionDecision = await runner.beforeToolCall('mcp__claude__AskUserQuestion');
    expect(askQuestionDecision.allowed).toBe(false);
    expect(askQuestionDecision.reason).toContain('parent agent');

    expect(SUBAGENT_NO_GENUI_GUARDRAIL).toContain('openui');
    expect(SUBAGENT_NO_GENUI_GUARDRAIL).toContain('parent agent');

    const raw = [
      'Need clarification from parent: which target DB?',
      '```openui',
      'root = Choice("Pick DB", [{id:"pg",label:"Postgres"}])',
      '```',
      '```ts',
      'const db = "pg";',
      '```',
      '```spec',
      '{"type":"Choice","props":{"q":"Pick"}}',
      '```',
      'Done.',
    ].join('\n');
    expect(stripGenUiBlocksFromSubagentOutput(raw)).toBe(
      [
        'Need clarification from parent: which target DB?',
        '```ts',
        'const db = "pg";',
        '```',
        'Done.',
      ].join('\n'),
    );

    // Marker-family and fence-length tracking: 4-backtick outer code block keeps inner 3-backtick
    // example; tilde openui fence closes only on >= opener tilde length.
    const nested = [
      '````md',
      '```openui',
      'root = Choice("Doc example", [{id:"a",label:"A"}])',
      '```',
      '````',
      '~~~openui',
      '```',
      'root = Choice("Hidden", [{id:"b",label:"B"}])',
      '~~~~',
      'After.',
    ].join('\n');
    expect(stripGenUiBlocksFromSubagentOutput(nested)).toBe(
      [
        '````md',
        '```openui',
        'root = Choice("Doc example", [{id:"a",label:"A"}])',
        '```',
        '````',
        'After.',
      ].join('\n'),
    );

    // Ordinary code fences with consecutive blank lines are preserved byte-for-byte.
    const codeWithBlankLines = '```ts\nconst s = `\n\n\n`;\n```';
    expect(stripGenUiBlocksFromSubagentOutput(codeWithBlankLines)).toBe(codeWithBlankLines);
    const mixedWithBlankLines = `${codeWithBlankLines}\n\n\`\`\`openui\nroot = Choice("X", [])\n\`\`\`\n\n\nEnd.`;
    expect(stripGenUiBlocksFromSubagentOutput(mixedWithBlankLines)).toBe(
      `${codeWithBlankLines}\n\nEnd.`,
    );
  });
});
