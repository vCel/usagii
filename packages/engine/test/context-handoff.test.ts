import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import type { ChildProcess, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import {
  ANTHROPIC_1H_CACHE_TTL_MS,
  ANTHROPIC_5M_CACHE_TTL_MS,
  BUILTIN_PROVIDERS,
  type ContextPin,
  contextSettingsSchema,
  DEEPSEEK_CACHE_TTL_MS,
  DEFAULT_CONTEXT_SETTINGS,
  GEMINI_CACHE_TTL_MS,
  OPENAI_CACHE_TTL_MS,
  OPENAI_EXTENDED_CACHE_TTL_MS,
  OPENROUTER_STICKY_CACHE_TTL_MS,
  resolveProviderCachePolicy,
  SemanticSnapshotSchema,
  type TaskProgressRunSnapshot,
} from '@usagii/shared';
import { AcpAdapter } from '../src/acp/adapter';
import { ApprovalPolicyEngine } from '../src/acp/approvals';
import { OPENCODE_ACP_DIALECT } from '../src/acp/dialects';
import type { HandoffSourceRow } from '../src/acp/handoff';
import { HarnessRegistry } from '../src/acp/registry';
import {
  createOpenRouterAdapter,
  type OpenRouterFetchResponse,
} from '../src/adapters/openrouter/adapter';
import { THINKING_EXHAUSTION_NUDGE_PROMPT } from '../src/adapters/thinking-nudge';
import { createDirectStoreCacheBackend, LocalCache } from '../src/cache/local-cache';
import { AstWorkingSetLedger } from '../src/context/ast-ledger';
import {
  BackgroundCompactor,
  pruneHistoryDeterministic,
} from '../src/context/background-compactor';
import { HandoffCompiler } from '../src/context/handoff-compiler';
import { HarnessPool } from '../src/context/harness-pool';
import { TokenCounter } from '../src/context/tokenizer';
import { createContextStore } from '../src/db/context-store';
import { SqliteEventJournal } from '../src/db/event-journal';
import {
  detectAutoPin,
  EXACT_TOKENIZE_MAX_CHARS,
  estimateEventTokens,
  MAX_AUTO_PIN_PAYLOAD_CHARS,
} from '../src/db/event-metadata';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';
import type { SqliteWorkerClient } from '../src/db/worker-client';
import { compileGenUiCatalogBundle } from '../src/genui/catalog-compiler';
import { ProviderKeyStore } from '../src/providers/key-store';
import { collapsePassingCheckOutput, stripAnsiSafe } from '../src/tools/output-collapser';
import { hashContent, SessionReadHashTracker } from '../src/tools/read-hashes';
import {
  buildSafeFtsQuery,
  escapeLikePattern,
  RECALL_THREAD_HISTORY_MAX_TOKENS,
  RECALL_THREAD_HISTORY_TOOL_NAME,
  RecallHistoryRegistry,
  recallThreadHistory,
} from '../src/tools/recall-history';

const threadId = 'handoff-thread';
const pin: ContextPin = {
  id: 'pin-1',
  threadId,
  kind: 'message',
  target: 'turn:turn-1:user',
  tokenCount: 6,
  createdAt: 1,
};

function fixtures() {
  const tokenCounter = new TokenCounter();
  const astLedger = new AstWorkingSetLedger({ tokenCounter });
  const handoffCompiler = new HandoffCompiler({ tokenCounter, astLedger });
  const rows: HandoffSourceRow[] = [];
  for (let index = 0; index < 6; index += 1) {
    const turnId = `turn-${index + 1}`;
    rows.push({
      seq: String(rows.length + 1),
      turnId,
      presetId: 'builder',
      kind: 'turn.started',
      payloadJson: JSON.stringify({
        prompt: index === 0 ? 'Keep this exact pinned instruction.' : `Work item ${index}`,
      }),
    });
    rows.push({
      seq: String(rows.length + 1),
      turnId,
      presetId: 'builder',
      kind: 'tool.call',
      payloadJson: JSON.stringify({
        toolCallId: `tool-${index + 1}`,
        title: `fs_read src/index.ts (${index + 1})`,
      }),
    });
    rows.push({
      seq: String(rows.length + 1),
      turnId,
      presetId: 'builder',
      kind: 'tool.update',
      payloadJson: JSON.stringify({
        toolCallId: `tool-${index + 1}`,
        status: 'completed',
        summary: `Read ${index + 1} symbols`,
      }),
    });
  }
  return { tokenCounter, astLedger, handoffCompiler, rows };
}

test('warm prefix freezes the rules, selected skills, GenUI block and schema order', () => {
  const { handoffCompiler } = fixtures();
  const bundle = compileGenUiCatalogBundle('guided-tools', 'auto', {
    routeSupportsSemanticTools: true,
  });
  const first = handoffCompiler.compileStaticPrefix(
    ['AGENTS.md', 'Harness rules'],
    ['SKILL.md'],
    bundle,
  );
  const second = handoffCompiler.compileStaticPrefix(['AGENTS.md', 'Harness rules'], ['SKILL.md'], {
    ...bundle,
    tools: [...bundle.tools].reverse(),
  });
  expect(Buffer.from(first.serialized)).toEqual(Buffer.from(second.serialized));
  expect(first.instructions).toBe(
    `AGENTS.md\n\nHarness rules\n\nSKILL.md\n\n${bundle.systemBlock}`,
  );
  expect(first.tools.map((tool) => tool.function.name)).toEqual(
    bundle.tools.map((tool) => tool.function.name).sort(),
  );
});

test('Claude Code to Codex caps the replay and keeps pinned history and symbol ranges', async () => {
  const { tokenCounter, astLedger, handoffCompiler, rows } = fixtures();
  await astLedger.recordFileTouch({
    threadId,
    filePath: 'src/index.ts',
    content: 'export function run(value: string) {\n  return value;\n}\n',
  });
  const result = await handoffCompiler.compile({
    packetId: 'packet',
    threadId,
    rows,
    pins: [pin],
    source: { route: 'acp', harnessId: 'claude-code' },
    target: { route: 'acp', harnessId: 'codex' },
  });
  const replay = result.packet?.renderedReplay ?? '';
  expect(result.transitionKind).toBe('cross_provider');
  expect(replay).toContain('Keep this exact pinned instruction.');
  expect(replay).toContain('src/index.ts');
  expect(replay).toMatch(/\[L1-3\]/);
  expect(replay).toContain('Work item 5');
  expect(replay).toContain('fs_read src/index.ts (6)');
  expect(replay).toContain('Read 6 symbols');
  expect(replay).toContain('[tool output archived]');
  expect(result.estimatedTokens).toBe(tokenCounter.countTokens(replay));
  expect(result.estimatedTokens).toBeLessThan(2_000);
  const snapshot = SemanticSnapshotSchema.parse(result.snapshot);
  expect(snapshot.totalTokens).toBe(tokenCounter.countTokens(JSON.stringify(snapshot)));
  expect(snapshot.pinnedItems).toEqual([pin]);

  const oversizedPin = { ...pin, kind: 'file' as const, target: 'pinned-file/'.repeat(2_000) };
  const overflow = await handoffCompiler.compile({
    packetId: 'overflow',
    threadId,
    rows,
    pins: [oversizedPin],
    source: { route: 'acp', harnessId: 'claude-code' },
    target: { route: 'acp', harnessId: 'codex' },
  });
  expect(overflow.packet?.renderedReplay).toContain(oversizedPin.target);
  expect(overflow.overflowTokens).toBe(overflow.estimatedTokens - 1_999);
  expect(overflow.snapshot?.totalTokens).toBeLessThan(2_000);
});

test('an oversized recent turn does not suppress smaller older turns from replay', async () => {
  const { astLedger, handoffCompiler, rows } = fixtures();
  const huge = rows.map((row) =>
    row.turnId === 'turn-6' && row.kind === 'tool.update'
      ? {
          ...row,
          payloadJson: JSON.stringify({
            toolCallId: 'tool-6',
            status: 'completed',
            summary: 'verbose '.repeat(2_000),
          }),
        }
      : row,
  );
  const result = await handoffCompiler.compile({
    packetId: 'verbose',
    threadId,
    rows: huge,
    source: { route: 'acp', harnessId: 'claude-code' },
    target: { route: 'acp', harnessId: 'codex' },
  });
  const replay = result.packet?.renderedReplay ?? '';
  expect(replay).not.toContain('verbose verbose');
  expect(replay).toContain('Work item 4');
  expect(replay).toContain('fs_read src/index.ts (5)');
  expect(result.estimatedTokens).toBeLessThan(2_000);
  expect(astLedger.getFileCount(threadId)).toBe(0);
});

test('threshold-triggered compaction archives stale tool output off the caller path and keeps pins', async () => {
  const { tokenCounter, astLedger, handoffCompiler, rows } = fixtures();
  const db = new Database(':memory:');
  try {
    runMigrations(db, MIGRATIONS);
    const store = createContextStore(db);
    store.saveContextPin(pin);
    expect(store.getContextSettings()).toEqual(DEFAULT_CONTEXT_SETTINGS);
    const stale = 'STALE_TOOL_PAYLOAD '.repeat(1_000);
    const source = [
      ...rows,
      {
        seq: '7',
        turnId: 'turn-1',
        presetId: 'builder',
        kind: 'tool.call',
        payloadJson: JSON.stringify({ toolCallId: 'tool', title: 'fs_read src/index.ts' }),
      },
      {
        seq: '8',
        turnId: 'turn-1',
        presetId: 'builder',
        kind: 'tool.update',
        payloadJson: JSON.stringify({ toolCallId: 'tool', status: 'completed', summary: stale }),
      },
    ];
    const worker = {
      async contextOp(op: keyof typeof store, input: unknown) {
        return (store[op] as (arg: unknown) => unknown)(input);
      },
    } as unknown as SqliteWorkerClient;
    const gate = Promise.withResolvers<void>();
    const compactor = new BackgroundCompactor({
      worker,
      tokenCounter,
      astLedger,
      handoffCompiler,
      keyStore: new ProviderKeyStore(),
      localCache: new LocalCache({ backend: createDirectStoreCacheBackend(store) }),
      readThreadRows: async () => {
        await gate.promise;
        return source;
      },
      getWorktreeRoot: async () => undefined,
    });
    const scheduled = compactor.maybeCompact(threadId, {
      contextTokens: 8_000,
      contextWindow: 10_000,
    });
    expect(store.getLatestCompactionCheckpoint({ threadId })).toBeNull();
    gate.resolve();
    expect((await scheduled).compacted).toBe(true);
    const checkpoint = store.getLatestCompactionCheckpoint({ threadId });
    expect(checkpoint?.summaryMd).toContain('fs_read src/index.ts');
    expect(checkpoint?.summaryMd).not.toContain('STALE_TOOL_PAYLOAD');
    expect(source.at(-1)?.payloadJson).toContain('STALE_TOOL_PAYLOAD');
    expect(store.listContextPins({ threadId })).toEqual([pin]);
    expect(store.getSemanticSnapshot({ threadId, turnId: 'turn-2' })?.pinnedItems).toEqual([pin]);
  } finally {
    db.close();
  }
});

test('per-provider CachePolicy TTLs and UsageEvent cacheReadTokens===0 self-correction', () => {
  expect(resolveProviderCachePolicy({ providerId: 'anthropic' }).ttlMs).toBe(
    ANTHROPIC_5M_CACHE_TTL_MS,
  );
  expect(resolveProviderCachePolicy({ providerId: 'anthropic', extendedCache: true }).ttlMs).toBe(
    ANTHROPIC_1H_CACHE_TTL_MS,
  );
  expect(resolveProviderCachePolicy({ providerId: 'openai' }).ttlMs).toBe(OPENAI_CACHE_TTL_MS);
  expect(resolveProviderCachePolicy({ providerId: 'openai', extendedCache: true }).ttlMs).toBe(
    OPENAI_EXTENDED_CACHE_TTL_MS,
  );
  expect(resolveProviderCachePolicy({ providerId: 'google' }).ttlMs).toBe(GEMINI_CACHE_TTL_MS);
  expect(resolveProviderCachePolicy({ providerId: 'deepseek' }).ttlMs).toBe(DEEPSEEK_CACHE_TTL_MS);
  const orPolicy = resolveProviderCachePolicy({ providerId: 'openrouter' });
  expect(orPolicy.ttlMs).toBe(OPENROUTER_STICKY_CACHE_TTL_MS);
  expect(orPolicy.stickyRoutingRequired).toBe(true);
  expect(BUILTIN_PROVIDERS.find((p) => p.providerId === 'anthropic')?.cachePolicy?.ttlMs).toBe(
    ANTHROPIC_5M_CACHE_TTL_MS,
  );

  // Schema parse defaults compactionModel to 'auto' when omitted.
  const parsedDefaults = contextSettingsSchema.parse({
    switchReplayMode: 'lean',
    switchBudgetTokens: 12_000,
    compactionThresholdTokens: 45_000,
  });
  expect(parsedDefaults.compactionModel).toBe('auto');

  let clock = 1_000_000;
  const tokenCounter = new TokenCounter();
  const astLedger = new AstWorkingSetLedger({ tokenCounter });
  const compiler = new HandoffCompiler({ tokenCounter, astLedger, now: () => clock });
  const endpoint = {
    route: 'acp' as const,
    harnessId: 'claude-code',
    providerId: 'anthropic',
    modelId: 'claude-sonnet-4-5',
  };

  const sent = compiler.recordPromptPrefixSent({
    threadId,
    endpoint,
    prefixHash: 'abc123',
  });
  expect(sent.cacheWarm).toBe(true);
  expect(compiler.isPromptCacheWarm({ threadId, endpoint, prefixHash: 'abc123' })).toBe(true);

  // Post-turn UsageEvent with cacheReadTokens === 0 flips cacheWarm -> false.
  const missed = compiler.reconcileUsageEvent({
    threadId,
    endpoint,
    cacheReadTokens: 0,
    inputTokens: 4_000,
  });
  expect(missed.cacheWarm).toBe(false);
  expect(compiler.isPromptCacheWarm({ threadId, endpoint, prefixHash: 'abc123' })).toBe(false);

  // Subsequent cache hit restores cacheWarm = true until TTL expires (4m 15s).
  const hit = compiler.reconcileUsageEvent({
    threadId,
    endpoint,
    cacheReadTokens: 3_500,
    inputTokens: 4_000,
  });
  expect(hit.cacheWarm).toBe(true);
  expect(compiler.isPromptCacheWarm({ threadId, endpoint, prefixHash: 'abc123' })).toBe(true);

  clock += ANTHROPIC_5M_CACHE_TTL_MS + 1;
  expect(compiler.isPromptCacheWarm({ threadId, endpoint, prefixHash: 'abc123' })).toBe(false);
});

test('cold cross-harness switch A->B includes incomplete task_progress_runs and round-trip A->B->A injects warm_session_delta', async () => {
  const tokenCounter = new TokenCounter();
  const astLedger = new AstWorkingSetLedger({ tokenCounter });
  const harnessPool = new HarnessPool({ maxWarm: 2 });
  const switchThreads: string[] = [];
  const compiler = new HandoffCompiler({
    tokenCounter,
    astLedger,
    harnessPool,
    onCrossHarnessSwitch: (tid) => switchThreads.push(tid),
  });
  const { rows } = fixtures();

  const taskRuns: TaskProgressRunSnapshot[] = [
    {
      id: 'run-active',
      label: 'Auth Refactor Roadmap',
      currentStep: 2,
      totalSteps: 5,
      status: 'running',
      nextStepLabel: 'Wire refresh tokens',
      summary: 'JWT middleware updated',
    },
    {
      id: 'run-done',
      label: 'Completed Lint Pass',
      currentStep: 3,
      totalSteps: 3,
      status: 'completed',
    },
  ];

  // Cold switch A -> B
  const switchAB = await compiler.compile({
    packetId: 'pkt-ab',
    threadId,
    rows,
    checklistItems: [{ itemId: 'chk-1', label: 'Ship prompt cache', checked: false, revision: 1 }],
    taskProgressRuns: taskRuns,
    source: { route: 'acp', harnessId: 'claude-code' },
    target: { route: 'acp', harnessId: 'codex' },
    sourceSessionId: 'sess-claude-1',
    preSwitchSha: '1234567890abcdef',
  });

  expect(switchAB.strategy).toBe('lean-snapshot-replay');
  expect(switchAB.warmSessionReused).toBe(false);
  expect(switchAB.estimatedTokens).toBeLessThan(2_000);
  expect(switchAB.packet?.renderedReplay).toContain('Auth Refactor Roadmap (2/5, running)');
  expect(switchAB.packet?.renderedReplay).not.toContain('Completed Lint Pass');
  expect(switchAB.snapshot?.taskProgressRuns).toHaveLength(1);
  expect(switchAB.snapshot?.taskProgressRuns?.[0]?.id).toBe('run-active');
  expect(switchThreads).toEqual([threadId]);

  // Warm round-trip return A -> B -> A
  const switchBA = await compiler.compile({
    packetId: 'pkt-ba',
    threadId,
    rows,
    source: { route: 'acp', harnessId: 'codex' },
    target: { route: 'acp', harnessId: 'claude-code' },
    sourceSummary: 'Implemented token refresh and added unit tests. '.repeat(25),
    deltaDiffText: 'diff --git a/src/auth.ts b/src/auth.ts\n+export const refreshed = true;',
  });

  expect(switchBA.strategy).toBe('warm-session-delta');
  expect(switchBA.warmSessionReused).toBe(true);
  expect(switchBA.preSwitchSha).toBe('1234567890abcdef');
  expect(switchBA.packet?.renderedReplay).toContain('<warm_session_delta');
  expect(switchBA.packet?.renderedReplay).toContain('+export const refreshed = true;');
  expect(switchBA.estimatedTokens).toBeLessThan(2_000);
});

test('compaction immunity preserves Plan-mode turns, PLAN.md writes, user pins, live checklists, and incomplete task_progress_runs', async () => {
  const db = new Database(':memory:');
  try {
    runMigrations(db, MIGRATIONS);
    const journal = new SqliteEventJournal(db, () => 1_700_000_000_000);
    const store = createContextStore(db);

    // Append Plan-mode turn (auto-pinned is_pinned=1, pin_kind='plan')
    const planRes = journal.appendEvent({
      eventId: 'ev-plan-1',
      threadId,
      turnId: 'turn-plan',
      kind: 'turn.started',
      actorId: 'u1',
      idempotencyKey: 'k-plan-1',
      approvalMode: 'plan',
      providerFamily: 'anthropic',
      payload: { prompt: 'ARCHITECTURE PLAN: keep zero-spike context invariant verbatim' },
    });
    expect(planRes.isPinned).toBe(true);
    expect(planRes.pinKind).toBe('plan');
    expect(planRes.tokenCount).toBeGreaterThan(0);

    // Append write to docs/SPEC.md (auto-pinned is_pinned=1, pin_kind='plan')
    const docWriteRes = journal.appendEvent({
      eventId: 'ev-doc-1',
      threadId,
      turnId: 'turn-doc',
      kind: 'tool.call',
      actorId: 'u1',
      idempotencyKey: 'k-doc-1',
      payload: {
        toolCallId: 'tc-doc',
        toolName: 'fs_write',
        path: 'docs/SPEC.md',
        title: 'fs_write docs/SPEC.md',
      },
    });
    expect(docWriteRes.isPinned).toBe(true);
    expect(docWriteRes.pinKind).toBe('plan');

    // Append unpinned noisy fs_read event
    const noisyRes = journal.appendEvent({
      eventId: 'ev-read-1',
      threadId,
      turnId: 'turn-noisy',
      kind: 'tool.update',
      actorId: 'u1',
      idempotencyKey: 'k-read-1',
      payload: {
        toolCallId: 'tc-read',
        title: 'fs_read src/huge.ts',
        status: 'completed',
        summary: 'NOISY_BLOB_DATA '.repeat(800),
      },
    });
    expect(noisyRes.isPinned).toBe(false);
    expect(noisyRes.pinKind).toBeNull();

    // Verify Stage 1 deterministic pruning keeps Plan-mode turn & docs/SPEC.md verbatim while stubbing noisy fs_read with event_id.
    const tokenCounter = new TokenCounter();
    const synthRows: HandoffSourceRow[] = [
      {
        seq: '1',
        turnId: 'turn-1',
        presetId: 'builder',
        kind: 'turn.started',
        payloadJson: JSON.stringify({ prompt: 'Turn 1 original user objective' }),
      },
      {
        seq: '2',
        turnId: 'turn-2',
        presetId: 'builder',
        kind: 'turn.started',
        isPinned: true,
        pinKind: 'plan',
        payloadJson: JSON.stringify({
          approvalMode: 'plan',
          prompt: 'PINNED_PLAN_DECISION: never drop this architecture constraint',
        }),
      },
      {
        seq: '3',
        turnId: 'turn-3',
        presetId: 'builder',
        kind: 'turn.started',
        payloadJson: JSON.stringify({ prompt: 'Inspect huge file' }),
      },
      {
        seq: '4',
        turnId: 'turn-3',
        presetId: 'builder',
        kind: 'tool.call',
        payloadJson: JSON.stringify({ toolCallId: 'tc-big', title: 'fs_read src/huge.ts' }),
      },
      {
        seq: '5',
        turnId: 'turn-3',
        presetId: 'builder',
        kind: 'tool.update',
        payloadJson: JSON.stringify({
          toolCallId: 'tc-big',
          status: 'completed',
          summary: 'NOISY_FS_READ_CONTENT '.repeat(500),
        }),
      },
      ...['turn-4', 'turn-5', 'turn-6', 'turn-7'].map((tid, idx) => ({
        seq: String(6 + idx),
        turnId: tid,
        presetId: 'builder',
        kind: 'turn.started',
        payloadJson: JSON.stringify({ prompt: `Recent turn ${idx + 4}` }),
      })),
    ];

    const pruned = pruneHistoryDeterministic({
      rows: synthRows,
      pins: [
        {
          id: 'pin-user-1',
          threadId,
          kind: 'user',
          pinKind: 'user',
          target: 'turn:turn-1:user',
          tokenCount: 10,
          createdAt: 1,
        },
      ],
      tokenCounter,
      keepRecentTurns: 4,
    });

    expect(pruned.prunedToolCount).toBe(1);
    expect(pruned.prunedText).toContain('Turn 1 original user objective');
    expect(pruned.prunedText).toContain(
      'PINNED_PLAN_DECISION: never drop this architecture constraint',
    );
    expect(pruned.prunedText).not.toContain('NOISY_FS_READ_CONTENT');
    expect(pruned.prunedText).toContain('event_id=5');
    expect(pruned.prunedText).toContain('recall_thread_history(eventId=5)');

    // Cache-sensitive deferral until ceiling on Anthropic/Claude.
    const astLedger = new AstWorkingSetLedger({ tokenCounter });
    const handoffCompiler = new HandoffCompiler({ tokenCounter, astLedger });
    const worker = {
      async contextOp(op: keyof typeof store, input: unknown) {
        return (store[op] as (arg: unknown) => unknown)(input);
      },
    } as unknown as SqliteWorkerClient;
    const compactor = new BackgroundCompactor({
      worker,
      tokenCounter,
      astLedger,
      handoffCompiler,
      keyStore: new ProviderKeyStore(),
      localCache: new LocalCache({ backend: createDirectStoreCacheBackend(store) }),
      readThreadRows: async () => synthRows,
      readChecklist: async () => [
        { itemId: 'chk-live', label: 'Must survive compaction', checked: false, revision: 1 },
      ],
      readTaskProgressRuns: async () => [
        {
          id: 'tp-1',
          label: 'Migration Roadmap',
          currentStep: 3,
          totalSteps: 5,
          status: 'running',
        },
      ],
      getWorktreeRoot: async () => undefined,
    });

    const deferred = await compactor.maybeCompact(threadId, {
      contextTokens: 50_000,
      contextWindow: 200_000,
      providerId: 'anthropic',
      modelId: 'claude-sonnet-4-5',
    });
    expect(deferred.compacted).toBe(false);
    expect(deferred.deferredForCache).toBe(true);
    expect(deferred.reason).toBe('deferred_cache_sensitive');

    // Once context ceiling is reached, compaction runs and keeps Plan turn, live checklist, and incomplete task run intact.
    const cut = await compactor.maybeCompact(threadId, {
      contextTokens: 170_000,
      contextWindow: 200_000,
      providerId: 'anthropic',
      modelId: 'claude-sonnet-4-5',
    });
    expect(cut.compacted).toBe(true);
    const saved = store.getLatestCompactionCheckpoint({ threadId });
    expect(saved?.summaryMd).toContain('PINNED_PLAN_DECISION');
    expect(saved?.summaryMd).toContain('Must survive compaction');
    expect(saved?.summaryMd).toContain('Migration Roadmap (3/5, running)');
    expect(saved?.summaryMd).not.toContain('NOISY_FS_READ_CONTENT');
  } finally {
    db.close();
  }
});

test('lazy recall_thread_history activates only after compaction/switch and queries SQLite FTS5 <=800 tokens', () => {
  const registry = new RecallHistoryRegistry();
  const baseTools = compileGenUiCatalogBundle('guided-tools', 'auto', {
    routeSupportsSemanticTools: true,
  }).tools;

  // Fresh thread: recall_thread_history is absent (0 extra tokens).
  expect(registry.isRegistered('fresh-thread')).toBe(false);
  expect(registry.getToolSchemasForThread('fresh-thread', baseTools)).toEqual(baseTools);

  // After compaction cut: recall_thread_history is dynamically registered and sorted.
  registry.markCompacted('fresh-thread');
  expect(registry.isRegistered('fresh-thread')).toBe(true);
  const afterCut = registry.getToolSchemasForThread('fresh-thread', baseTools);
  expect(afterCut.some((t) => t.function.name === RECALL_THREAD_HISTORY_TOOL_NAME)).toBe(true);

  // Cross-harness switch also activates recall_thread_history on a fresh thread.
  expect(registry.isRegistered('switch-thread')).toBe(false);
  registry.markCrossHarnessSwitch('switch-thread');
  expect(registry.isRegistered('switch-thread')).toBe(true);

  // SQLite FTS5 & exact eventId lookup capped at <=800 tokens.
  const db = new Database(':memory:');
  try {
    runMigrations(db, MIGRATIONS);
    const journal = new SqliteEventJournal(db, () => 1_700_000_000_000);
    const inserted = journal.appendEvent({
      eventId: 'ev-fts-1',
      threadId: 'fresh-thread',
      turnId: 'turn-1',
      kind: 'tool.update',
      actorId: 'u1',
      idempotencyKey: 'k-fts-1',
      payload: {
        title: 'fs_read src/quantum-cache.ts',
        summary: `UNIQUE_QUASAR_SENTINEL ${'token payload detail '.repeat(600)}`,
      },
    });
    journal.appendEvent({
      eventId: 'ev-other-thread',
      threadId: 'other-thread',
      turnId: 'turn-1',
      kind: 'tool.update',
      actorId: 'u1',
      idempotencyKey: 'k-other-1',
      payload: { summary: 'UNIQUE_QUASAR_SENTINEL from another thread must never leak' },
    });

    const byQuery = recallThreadHistory({
      db,
      threadId: 'fresh-thread',
      query: 'UNIQUE_QUASAR_SENTINEL',
    });
    expect(byQuery.ok).toBe(true);
    expect(byQuery.hits.length).toBe(1);
    expect(byQuery.content).toContain('UNIQUE_QUASAR_SENTINEL');
    expect(byQuery.content).not.toContain('another thread must never leak');
    expect(byQuery.tokens).toBeLessThanOrEqual(RECALL_THREAD_HISTORY_MAX_TOKENS);
    expect(byQuery.truncated).toBe(true);
    expect(byQuery.elapsedMs).toBeLessThan(50);

    const byEventId = recallThreadHistory({
      db,
      threadId: 'fresh-thread',
      eventId: Number(inserted.seq),
    });
    expect(byEventId.ok).toBe(true);
    expect(byEventId.hits[0]?.eventId).toBe(Number(inserted.seq));
    expect(byEventId.tokens).toBeLessThanOrEqual(RECALL_THREAD_HISTORY_MAX_TOKENS);
  } finally {
    db.close();
  }
});

test('thinking-budget exhaustion triggers a single low-effort recovery nudge, read_hashes tracks deltas, and exitCode===0 collapses checks', async () => {
  // 1. Thinking-budget exhaustion single low-effort recovery nudge in OpenRouterAdapter
  const bodies: Array<Record<string, unknown>> = [];
  const sseStream = (frames: string[]): ReadableStream<Uint8Array> =>
    new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder();
        for (const frame of frames) {
          controller.enqueue(encoder.encode(`data: ${frame}\n\n`));
        }
        controller.close();
      },
    });

  let callCount = 0;
  const adapter = createOpenRouterAdapter({
    apiKey: 'sk-test-nudge',
    model: 'openai/o3-mini',
    effort: 'high',
    fetchImpl: async (_url, init): Promise<OpenRouterFetchResponse> => {
      callCount += 1;
      bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      if (callCount === 1) {
        return {
          ok: true,
          status: 200,
          body: sseStream([
            JSON.stringify({
              choices: [
                { delta: { reasoning: 'deep internal chain of thought...' }, finish_reason: null },
              ],
            }),
            JSON.stringify({
              choices: [{ delta: {}, finish_reason: 'length' }],
              usage: { prompt_tokens: 100, completion_tokens: 4000 },
            }),
            '[DONE]',
          ]),
        };
      }
      return {
        ok: true,
        status: 200,
        body: sseStream([
          JSON.stringify({
            choices: [{ delta: { content: 'Concise recovered answer.' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 120, completion_tokens: 12 },
          }),
          '[DONE]',
        ]),
      };
    },
  });

  let visible = '';
  for await (const ev of adapter.start(
    { turnId: 'turn-nudge', prompt: 'Solve this' },
    { mode: 'build', maxTokens: 4000 },
  )) {
    if (ev.kind === 'text') visible += ev.text;
  }
  const settled = await adapter.settle();
  expect(settled.outcome).toBe('completed');
  expect(callCount).toBe(2);
  expect(visible).toBe('Concise recovered answer.');
  expect(bodies[0]?.reasoning).toEqual({ effort: 'high' });
  expect(bodies[1]?.reasoning).toEqual({ effort: 'low' });
  const secondMessages = bodies[1]?.messages as Array<{ role: string; content: string }>;
  expect(secondMessages.at(-1)?.content).toBe(THINKING_EXHAUSTION_NUDGE_PROMPT);

  // 2. Session read_hashes delta tracking + reset on compaction
  const tracker = new SessionReadHashTracker();
  const baseLines = Array.from({ length: 40 }, (_, i) => `export const line_${i} = ${i};`);
  const v1 = baseLines.join('\n');
  const r1 = tracker.processRead({ sessionKey: threadId, filePath: 'src/big.ts', content: v1 });
  expect(r1.kind).toBe('full');
  expect(r1.content).toBe(v1);

  const r2 = tracker.processRead({ sessionKey: threadId, filePath: 'src/big.ts', content: v1 });
  expect(r2.kind).toBe('unchanged');
  expect(r2.content).toContain('[fs_read unchanged: src/big.ts');
  expect(r2.savedChars).toBeGreaterThan(0);

  const v2Lines = [...baseLines];
  v2Lines[20] = 'export const line_20 = 999;';
  const v2 = v2Lines.join('\n');
  const r3 = tracker.processRead({ sessionKey: threadId, filePath: 'src/big.ts', content: v2 });
  expect(r3.kind).toBe('diff');
  expect(r3.content).toContain('-export const line_20 = 20;');
  expect(r3.content).toContain('+export const line_20 = 999;');
  expect(r3.content.length).toBeLessThan(v2.length * 0.5);

  tracker.resetSession(threadId);
  const r4 = tracker.processRead({ sessionKey: threadId, filePath: 'src/big.ts', content: v2 });
  expect(r4.kind).toBe('full');
  expect(r4.content).toBe(v2);

  // 3. Passing check collapsing (exitCode === 0) vs verbatim errors (exitCode !== 0)
  const ansiPassOutput =
    '\x1b[32m✓\x1b[0m test A\n\x1b[32m✓\x1b[0m test B\n 42 pass\n 0 fail\nRan 42 tests across 3 files. [120.00ms]\n';
  const collapsed = collapsePassingCheckOutput({
    command: 'bun',
    args: ['test'],
    exitCode: 0,
    output: ansiPassOutput,
  });
  expect(collapsed.collapsed).toBe(true);
  expect(collapsed.output).not.toContain('\x1b[');
  expect(collapsed.output).toContain('[check passed (exit 0): bun test');
  expect(collapsed.output).toContain('42 pass');

  const failingOutput = '\x1b[31mFAIL\x1b[0m src/app.test.ts: expected 1 to be 2\n  at line 42';
  const failed = collapsePassingCheckOutput({
    command: 'bun',
    args: ['test'],
    exitCode: 1,
    output: failingOutput,
  });
  expect(failed.collapsed).toBe(false);
  expect(failed.output).toBe(failingOutput);
});

test('event_log_fts syncs on UPDATE/DELETE, indexes extracted text only, supports Unicode, and blocks FTS5/LIKE query breakout', () => {
  const db = new Database(':memory:');
  try {
    runMigrations(db, MIGRATIONS);
    const journal = new SqliteEventJournal(db, () => 1_700_000_000_000);

    const row1 = journal.appendEvent({
      eventId: 'ev-sync-1',
      threadId: 'thread-fts',
      turnId: 'turn-1',
      kind: 'tool.update',
      actorId: 'u1',
      idempotencyKey: 'k-sync-1',
      payload: {
        toolCallId: 'JSONKEY_NOISE_999',
        imageData: 'BASE64_BLOB_SENTINEL_XYZ',
        title: 'fs_read src/cache.ts',
        summary: 'ORIGINAL_ALPHA_TERM 100%_literal',
      },
    });
    journal.appendEvent({
      eventId: 'ev-unicode-1',
      threadId: 'thread-fts',
      turnId: 'turn-2',
      kind: 'text.range',
      actorId: 'u1',
      idempotencyKey: 'k-unicode-1',
      payload: {
        text: 'キャッシュ設定 кэширование работают отлично',
      },
    });
    journal.appendEvent({
      eventId: 'ev-secret-other',
      threadId: 'thread-secret',
      turnId: 'turn-1',
      kind: 'text.range',
      actorId: 'u1',
      idempotencyKey: 'k-secret-1',
      payload: {
        text: 'ORIGINAL_ALPHA_TERM SECRET_CROSS_THREAD_PAYLOAD',
      },
    });

    // 1. Extracted text fields match; JSON keys and non-text/binary fields are NOT indexed.
    expect(
      recallThreadHistory({ db, threadId: 'thread-fts', query: 'ORIGINAL_ALPHA_TERM' }).hits.length,
    ).toBe(1);
    expect(
      recallThreadHistory({ db, threadId: 'thread-fts', query: 'JSONKEY_NOISE_999' }).hits.length,
    ).toBe(0);
    expect(
      recallThreadHistory({ db, threadId: 'thread-fts', query: 'BASE64_BLOB_SENTINEL_XYZ' }).hits
        .length,
    ).toBe(0);
    expect(
      recallThreadHistory({ db, threadId: 'thread-fts', query: 'toolCallId' }).hits.length,
    ).toBe(0);

    // 2. Non-Latin Unicode queries work through buildSafeFtsQuery and FTS5.
    expect(buildSafeFtsQuery('キャッシュ設定')).toBe('"キャッシュ設定"');
    expect(
      recallThreadHistory({ db, threadId: 'thread-fts', query: 'キャッシュ設定' }).hits.length,
    ).toBe(1);
    expect(
      recallThreadHistory({ db, threadId: 'thread-fts', query: 'кэширование' }).hits.length,
    ).toBe(1);

    // 3. Hostile FTS5 breakout / SQL injection queries never throw and never leak cross-thread data.
    const hostileQueries = [
      '"ORIGINAL_ALPHA_TERM" OR 1=1',
      'thread_id:thread-secret',
      'NEAR(ORIGINAL_ALPHA_TERM SECRET_CROSS_THREAD_PAYLOAD)',
      '***',
      '"; DROP TABLE event_log; --',
      'unmatched "quote (paren) NOT OR',
      'SECRET_CROSS_THREAD_PAYLOAD',
    ];
    for (const query of hostileQueries) {
      const res = recallThreadHistory({ db, threadId: 'thread-fts', query });
      expect(res.ok).toBe(true);
      expect(res.content).not.toContain('SECRET_CROSS_THREAD_PAYLOAD');
    }

    // 4. UPDATE and DELETE keep event_log_fts synchronized (drop append-only guard in scratch DB to simulate maintenance).
    db.exec(
      'DROP TRIGGER IF EXISTS event_log_no_update; DROP TRIGGER IF EXISTS event_log_no_delete;',
    );
    db.run('UPDATE event_log SET payload_json = ?1 WHERE seq = ?2', [
      JSON.stringify({ summary: 'REPLACED_OMEGA_TERM 100%_literal' }),
      Number(row1.seq),
    ]);
    expect(
      recallThreadHistory({ db, threadId: 'thread-fts', query: 'ORIGINAL_ALPHA_TERM' }).hits.length,
    ).toBe(0);
    expect(
      recallThreadHistory({ db, threadId: 'thread-fts', query: 'REPLACED_OMEGA_TERM' }).hits.length,
    ).toBe(1);

    db.run('DELETE FROM event_log WHERE seq = ?1', [Number(row1.seq)]);
    expect(
      recallThreadHistory({ db, threadId: 'thread-fts', query: 'REPLACED_OMEGA_TERM' }).hits.length,
    ).toBe(0);

    // 5. LIKE fallback escapes `%`, `_`, and `\` literally so wildcards cannot match arbitrary rows.
    const literalRow = journal.appendEvent({
      eventId: 'ev-like-1',
      threadId: 'thread-fts',
      turnId: 'turn-3',
      kind: 'text.range',
      actorId: 'u1',
      idempotencyKey: 'k-like-1',
      payload: { text: 'exact 100%_literal\\match' },
    });
    expect(escapeLikePattern('100%_literal\\match')).toBe('100\\%\\_literal\\\\match');

    db.exec(
      'DROP TRIGGER IF EXISTS event_log_fts_ai; DROP TRIGGER IF EXISTS event_log_fts_au; DROP TRIGGER IF EXISTS event_log_fts_ad; DROP TABLE IF EXISTS event_log_fts;',
    );
    const wildcardOnly = recallThreadHistory({ db, threadId: 'thread-fts', query: '%' });
    expect(wildcardOnly.ok).toBe(true);
    expect(wildcardOnly.hits.length).toBe(1);
    expect(wildcardOnly.hits[0]?.eventId).toBe(Number(literalRow.seq));

    const underscoreOnly = recallThreadHistory({ db, threadId: 'thread-fts', query: '_' });
    expect(underscoreOnly.ok).toBe(true);
    expect(underscoreOnly.hits.length).toBe(1);
    expect(underscoreOnly.hits[0]?.eventId).toBe(Number(literalRow.seq));

    const noMatchWildcard = recallThreadHistory({
      db,
      threadId: 'thread-fts',
      query: '%_NOMATCH_%',
    });
    expect(noMatchWildcard.ok).toBe(true);
    expect(noMatchWildcard.hits.length).toBe(0);
  } finally {
    db.close();
  }
});

test('estimateEventTokens uses O(1) fast path (is_estimated=1) for large payloads and exact tokenizer (is_estimated=0) for small payloads', () => {
  const smallPayload = { text: 'Compact event payload for exact tokenization.' };
  const smallEst = estimateEventTokens(smallPayload);
  expect(smallEst.isEstimated).toBe(false);
  expect(smallEst.tokenCount).toBeGreaterThan(0);

  const largeString = 'x'.repeat(500_000);
  expect(largeString.length).toBeGreaterThan(EXACT_TOKENIZE_MAX_CHARS);
  const startedAt = performance.now();
  const largeEst = estimateEventTokens({ text: largeString });
  const elapsedMs = performance.now() - startedAt;
  expect(largeEst.isEstimated).toBe(true);
  expect(elapsedMs).toBeLessThan(50);
  expect(largeEst.tokenCount).toBe(Math.ceil(JSON.stringify({ text: largeString }).length / 4));

  const largeClaudeEst = estimateEventTokens({ text: largeString }, 'anthropic');
  expect(largeClaudeEst.isEstimated).toBe(true);
  expect(largeClaudeEst.tokenCount).toBe(Math.ceil(largeEst.tokenCount * 1.15));

  // Verify SqliteEventJournal persists is_estimated = 0 for small events and 1 for large events.
  const db = new Database(':memory:');
  try {
    runMigrations(db, MIGRATIONS);
    const journal = new SqliteEventJournal(db, () => 1_700_000_000_000);
    const smallRes = journal.appendEvent({
      eventId: 'ev-tok-small',
      threadId: 'thread-tok',
      turnId: 'turn-1',
      kind: 'text.range',
      actorId: 'u1',
      idempotencyKey: 'k-tok-small',
      payload: smallPayload,
    });
    const largeRes = journal.appendEvent({
      eventId: 'ev-tok-large',
      threadId: 'thread-tok',
      turnId: 'turn-1',
      kind: 'tool.update',
      actorId: 'u1',
      idempotencyKey: 'k-tok-large',
      payload: { summary: 'a'.repeat(EXACT_TOKENIZE_MAX_CHARS + 512) },
    });
    expect(smallRes.isEstimated).toBe(false);
    expect(largeRes.isEstimated).toBe(true);

    const rows = db
      .query<{ event_id: string; is_estimated: number }, [string]>(
        'SELECT event_id, is_estimated FROM event_log WHERE thread_id = ?1 ORDER BY seq ASC',
      )
      .all('thread-tok');
    expect(rows).toEqual([
      { event_id: 'ev-tok-small', is_estimated: 0 },
      { event_id: 'ev-tok-large', is_estimated: 1 },
    ]);
  } finally {
    db.close();
  }
});

test('detectAutoPin narrows Plan-mode/subagent auto-pinning and pruneHistoryDeterministic enforces auto-pin token cap', () => {
  // High-signal Plan-mode turn IS pinned; noisy read-only tool output and thought are NOT pinned.
  expect(
    detectAutoPin({
      kind: 'turn.started',
      approvalMode: 'plan',
      payload: { prompt: 'Design the storage layer' },
    }),
  ).toEqual({ isPinned: 1, pinKind: 'plan' });

  expect(
    detectAutoPin({
      kind: 'tool.update',
      approvalMode: 'plan',
      payload: { toolName: 'fs_read', path: 'src/app.ts', summary: 'read file contents' },
    }),
  ).toEqual({ isPinned: 0, pinKind: null });

  expect(
    detectAutoPin({
      kind: 'thought.range',
      approvalMode: 'plan',
      payload: { text: 'internal reasoning scratchpad' },
    }),
  ).toEqual({ isPinned: 0, pinKind: null });

  // Oversized Plan-mode text is not auto-pinned; explicit docs/SPEC.md mutation IS pinned.
  expect(
    detectAutoPin({
      kind: 'text.range',
      approvalMode: 'plan',
      payload: { text: 'p'.repeat(MAX_AUTO_PIN_PAYLOAD_CHARS + 10) },
    }),
  ).toEqual({ isPinned: 0, pinKind: null });

  expect(
    detectAutoPin({
      kind: 'tool.call',
      approvalMode: 'build',
      payload: { toolName: 'fs_write', path: 'docs/SPEC.md' },
    }),
  ).toEqual({ isPinned: 1, pinKind: 'plan' });

  // Intermediate subagent heartbeat is NOT pinned; roadmap milestone IS pinned.
  expect(
    detectAutoPin({
      kind: 'subagent_update',
      payload: { status: 'running', currentStep: 1, totalSteps: 5, summary: 'still working' },
    }),
  ).toEqual({ isPinned: 0, pinKind: null });

  expect(
    detectAutoPin({
      kind: 'subagent_update',
      payload: { status: 'completed', currentStep: 5, totalSteps: 5, summary: 'milestone done' },
    }),
  ).toEqual({ isPinned: 1, pinKind: 'plan' });

  // Auto-pin token cap bounds auto-pinned plan items while preserving explicit user pins and newest plan items.
  const tokenCounter = new TokenCounter();
  const pruned = pruneHistoryDeterministic({
    rows: [
      {
        seq: '1',
        turnId: 'turn-1',
        presetId: 'builder',
        kind: 'turn.started',
        payloadJson: JSON.stringify({ prompt: 'Turn 1 root objective' }),
        isPinned: false,
      },
      {
        seq: '2',
        turnId: 'turn-2',
        presetId: 'builder',
        kind: 'turn.started',
        payloadJson: JSON.stringify({ prompt: `OLD_PLAN_BLOB ${'alpha '.repeat(200)}` }),
        isPinned: true,
        pinKind: 'plan',
      },
      {
        seq: '3',
        turnId: 'turn-3',
        presetId: 'builder',
        kind: 'turn.started',
        payloadJson: JSON.stringify({ prompt: 'EXPLICIT_USER_PIN_DECISION must survive cap' }),
        isPinned: true,
        pinKind: 'user',
      },
      {
        seq: '4',
        turnId: 'turn-4',
        presetId: 'builder',
        kind: 'turn.started',
        payloadJson: JSON.stringify({ prompt: 'NEWEST_PLAN_DECISION stays inside cap' }),
        isPinned: true,
        pinKind: 'plan',
      },
      {
        seq: '5',
        turnId: 'turn-5',
        presetId: 'builder',
        kind: 'turn.started',
        payloadJson: JSON.stringify({ prompt: 'Recent trailing turn' }),
        isPinned: false,
      },
    ],
    tokenCounter,
    keepRecentTurns: 1,
    maxAutoPinnedTokens: 30,
  });

  const preservedTexts = pruned.preservedPinnedItems.map((item) => item.text);
  expect(preservedTexts.some((t) => t.includes('EXPLICIT_USER_PIN_DECISION'))).toBe(true);
  expect(preservedTexts.some((t) => t.includes('NEWEST_PLAN_DECISION'))).toBe(true);
  expect(preservedTexts.some((t) => t.includes('OLD_PLAN_BLOB'))).toBe(false);
  expect(pruned.unpinnedPrunedTokens).toBeGreaterThan(100);
});

test('thinking-budget exhaustion nudge fires at most once in both OpenRouterAdapter and AcpAdapter', async () => {
  // 1. OpenRouterAdapter: even when the recovery turn also exhausts thinking with finish_reason='length',
  //    it stops after exactly 1 nudge (2 total calls, never looping).
  const sseStream = (frames: string[]): ReadableStream<Uint8Array> =>
    new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder();
        for (const frame of frames) {
          controller.enqueue(encoder.encode(`data: ${frame}\n\n`));
        }
        controller.close();
      },
    });

  let orCalls = 0;
  const orAdapter = createOpenRouterAdapter({
    apiKey: 'sk-test-once',
    model: 'openai/o3-mini',
    effort: 'high',
    fetchImpl: async (): Promise<OpenRouterFetchResponse> => {
      orCalls += 1;
      return {
        ok: true,
        status: 200,
        body: sseStream([
          JSON.stringify({
            choices: [{ delta: { reasoning: `thinking attempt ${orCalls}` }, finish_reason: null }],
          }),
          JSON.stringify({
            choices: [{ delta: {}, finish_reason: 'length' }],
            usage: { prompt_tokens: 50, completion_tokens: 1000 },
          }),
          '[DONE]',
        ]),
      };
    },
  });

  for await (const _ev of orAdapter.start(
    { turnId: 'turn-or-once', prompt: 'Hard reasoning task' },
    { mode: 'build', maxTokens: 1000 },
  )) {
    // Drain stream
  }
  const orSettled = await orAdapter.settle();
  expect(orSettled.outcome).toBe('completed');
  expect(orCalls).toBe(2);

  // 2. AcpAdapter: mocked in-memory JSON-RPC child tests both recovery AND once-only nudge cap.
  const runAcpNudgeScenario = async (secondReplyRecovers: boolean) => {
    const promptRequests: Array<Record<string, unknown>> = [];
    const spawnMock: typeof spawn = (() => {
      const proc = new EventEmitter() as unknown as ChildProcess & {
        stdin: PassThrough;
        stdout: PassThrough;
        stderr: PassThrough;
        exitCode: number | null;
        pid: number;
        kill: () => boolean;
      };
      proc.stdin = new PassThrough();
      proc.stdout = new PassThrough();
      proc.stderr = new PassThrough();
      proc.exitCode = null;
      proc.pid = 0;
      proc.kill = () => {
        proc.exitCode = 0;
        proc.emit('exit', 0, null);
        return true;
      };

      let buffer = '';
      proc.stdin.on('data', (chunk: Buffer | string) => {
        buffer += chunk.toString();
        for (;;) {
          const nl = buffer.indexOf('\n');
          if (nl < 0) break;
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (!line) continue;
          const req = JSON.parse(line) as {
            id?: number;
            method?: string;
            params?: Record<string, unknown>;
          };
          if (req.method === 'initialize') {
            proc.stdout.write(
              `${JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: 1 } })}\n`,
            );
          } else if (req.method === 'session/new') {
            proc.stdout.write(
              `${JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { sessionId: 'sess-nudge-1' } })}\n`,
            );
          } else if (req.method === 'session/prompt') {
            promptRequests.push(req.params ?? {});
            const callIdx = promptRequests.length;
            if (callIdx === 1 || !secondReplyRecovers) {
              proc.stdout.write(
                `${JSON.stringify({
                  jsonrpc: '2.0',
                  method: 'session/update',
                  params: {
                    sessionId: 'sess-nudge-1',
                    update: {
                      sessionUpdate: 'agent_thought_chunk',
                      content: { type: 'text', text: `ACP deep thought #${callIdx}` },
                    },
                  },
                })}\n`,
              );
              proc.stdout.write(
                `${JSON.stringify({
                  jsonrpc: '2.0',
                  id: req.id,
                  result: {
                    stopReason: 'max_tokens',
                    usage: { inputTokens: 80, outputTokens: 2000 },
                  },
                })}\n`,
              );
            } else {
              proc.stdout.write(
                `${JSON.stringify({
                  jsonrpc: '2.0',
                  method: 'session/update',
                  params: {
                    sessionId: 'sess-nudge-1',
                    update: {
                      sessionUpdate: 'agent_message_chunk',
                      content: { type: 'text', text: 'Recovered ACP answer.' },
                    },
                  },
                })}\n`,
              );
              proc.stdout.write(
                `${JSON.stringify({
                  jsonrpc: '2.0',
                  id: req.id,
                  result: {
                    stopReason: 'end_turn',
                    usage: { inputTokens: 90, outputTokens: 15 },
                  },
                })}\n`,
              );
            }
          }
        }
      });
      return proc;
    }) as unknown as typeof spawn;

    const registry = new HarnessRegistry();
    registry.upsertCustomHarness({
      harnessId: 'custom:mock-nudge',
      displayName: 'Mock Nudge ACP',
      command: 'mock-acp',
      args: ['--acp'],
      envAllowlist: [],
    });
    registry.setCertification('custom:mock-nudge', {
      state: 'available',
      blocker: null,
      verifiedVersion: '1.0.0',
      capabilityTestDate: '2026-12-01',
    });

    const adapter = new AcpAdapter({
      launch: registry.resolveLaunchable('custom:mock-nudge'),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: 'C:\\repo',
      threadId: 'thread-acp-nudge',
      approvals: new ApprovalPolicyEngine({ defaultMode: 'ask' }),
      spawnImpl: spawnMock,
    });

    let visible = '';
    try {
      for await (const ev of adapter.start(
        { turnId: 'turn-acp-nudge', prompt: 'Solve without stalling' },
        { mode: 'build' },
      )) {
        if (ev.kind === 'text') visible += ev.text;
      }
      const settled = await adapter.settle();
      return { promptRequests, visible, settled };
    } finally {
      await adapter.dispose();
    }
  };

  const recovered = await runAcpNudgeScenario(true);
  expect(recovered.promptRequests.length).toBe(2);
  expect(recovered.promptRequests[1]?.reasoningEffort).toBe('low');
  expect(
    (recovered.promptRequests[1]?.prompt as Array<{ text: string }> | undefined)?.[0]?.text,
  ).toBe(THINKING_EXHAUSTION_NUDGE_PROMPT);
  expect(recovered.visible).toBe('Recovered ACP answer.');
  expect(recovered.settled.usage).toMatchObject({
    inputTokens: 170,
    outputTokens: 2015,
    provenance: 'reported',
  });

  const capped = await runAcpNudgeScenario(false);
  expect(capped.promptRequests.length).toBe(2);
  expect(capped.visible).toBe('');
  expect(capped.settled.outcome).toBe('completed');
});

test('SessionReadHashTracker and collapsePassingCheckOutput fall back cleanly without Bun globals', () => {
  // 1. hashContent and SessionReadHashTracker with bunRuntime = null (pure node:crypto sha256 fallback)
  const fallbackHashA = hashContent('hello world', null);
  const fallbackHashB = hashContent('hello world', null);
  const fallbackHashC = hashContent('hello world!', null);
  expect(fallbackHashA).toMatch(/^[0-9a-f]{16}$/);
  expect(fallbackHashA).toBe(fallbackHashB);
  expect(fallbackHashA).not.toBe(fallbackHashC);

  const tracker = new SessionReadHashTracker({ hashFn: (c) => hashContent(c, null) });
  const lines = Array.from({ length: 30 }, (_, i) => `export const v_${i} = ${i};`);
  const contentV1 = lines.join('\n');
  const first = tracker.processRead({
    sessionKey: 'fallback-sess',
    filePath: 'src/fallback.ts',
    content: contentV1,
  });
  expect(first.kind).toBe('full');
  expect(first.hash).toMatch(/^[0-9a-f]{16}$/);

  const second = tracker.processRead({
    sessionKey: 'fallback-sess',
    filePath: 'src/fallback.ts',
    content: contentV1,
  });
  expect(second.kind).toBe('unchanged');
  expect(second.content).toContain(`hash=${first.hash}`);

  const linesV2 = [...lines];
  linesV2[12] = 'export const v_12 = 12345;';
  const third = tracker.processRead({
    sessionKey: 'fallback-sess',
    filePath: 'src/fallback.ts',
    content: linesV2.join('\n'),
  });
  expect(third.kind).toBe('diff');
  expect(third.content).toContain('+export const v_12 = 12345;');

  // 2. stripAnsiSafe and collapsePassingCheckOutput with bunRuntime = null (pure regex fallback)
  const ansiInput =
    '\x1b[32m✓\x1b[0m suite\n 15 pass\n 0 fail\nRan 15 tests across 1 file. [9ms]\n';
  const stripped = stripAnsiSafe(ansiInput, null);
  expect(stripped).not.toContain('\x1b[');
  expect(stripped).toContain('15 pass');

  const collapsed = collapsePassingCheckOutput({
    command: 'bun',
    args: ['test'],
    exitCode: 0,
    output: ansiInput,
    stripAnsi: (t) => stripAnsiSafe(t, null),
  });
  expect(collapsed.collapsed).toBe(true);
  expect(collapsed.output).toContain('[check passed (exit 0): bun test');
  expect(collapsed.output).toContain('15 pass');
  expect(collapsed.output).not.toContain('\x1b[');
});
