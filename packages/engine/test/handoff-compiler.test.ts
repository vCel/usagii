import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type McpServerRecord, SemanticSnapshotSchema } from '@usagii/shared';
import type { HandoffSourceRow } from '../src/acp/handoff';
import { createDirectStoreCacheBackend, LocalCache } from '../src/cache/local-cache';
import { AstWorkingSetLedger } from '../src/context/ast-ledger';
import { HandoffCompiler, WARM_DELTA_SUMMARY_MAX_TOKENS } from '../src/context/handoff-compiler';
import { buildHarnessKey, HarnessPool } from '../src/context/harness-pool';
import { SemanticSnapshotBuilder, SNAPSHOT_TOKEN_LIMIT } from '../src/context/semantic-snapshot';
import { TokenCounter } from '../src/context/tokenizer';
import { createContextStore } from '../src/db/context-store';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';
import { compileGenUiCatalogBundle } from '../src/genui/catalog-compiler';

/** A repo root `resolveGit` accepts on this host (a bare POSIX path needs a distro on Windows). */
const RT_REPO = process.platform === 'win32' ? 'C:\\usagii-rt-repo' : '/tmp/usagii-rt-repo';

function makeMcpServer(serverId: string, displayName: string): McpServerRecord {
  return {
    serverId,
    displayName,
    transport: 'stdio',
    targetEnv: 'windows',
    commandOrUrl: `npx ${serverId}`,
    enabled: true,
    allowedEnvVars: [],
    allowedRoots: [],
    vaultHandleId: null,
    updatedAt: 1_000,
  };
}

function makeRows(): HandoffSourceRow[] {
  const rows: HandoffSourceRow[] = [];
  let seq = 1;
  rows.push({
    seq: String(seq++),
    turnId: 'turn-1',
    presetId: 'builder',
    kind: 'turn.started',
    payloadJson: JSON.stringify({
      prompt: 'Ship zero-spike HandoffCompiler and warm-session delta injection.',
    }),
  });
  rows.push({
    seq: String(seq++),
    turnId: 'turn-1',
    presetId: 'builder',
    kind: 'tool.call',
    payloadJson: JSON.stringify({
      toolCallId: 'tc-1',
      title: 'bun test packages/engine/test/handoff-compiler.test.ts',
    }),
  });
  rows.push({
    seq: String(seq++),
    turnId: 'turn-1',
    presetId: 'builder',
    kind: 'tool.update',
    payloadJson: JSON.stringify({
      toolCallId: 'tc-1',
      status: 'failed',
      exitCode: 1,
      summary: 'Cannot resolve optional MCP schema package',
    }),
  });
  rows.push({
    seq: String(seq++),
    turnId: 'turn-2',
    presetId: 'builder',
    kind: 'diff.hunk_reverted',
    payloadJson: JSON.stringify({
      filePath: 'packages/engine/src/context/handoff-compiler.ts',
      header: '@@ -120,4 +120,8 @@',
      reason: 'Reverted greedy full-history replay',
    }),
  });
  rows.push({
    seq: String(seq++),
    turnId: 'turn-2',
    presetId: 'builder',
    kind: 'tool.call',
    payloadJson: JSON.stringify({
      toolCallId: 'tc-2',
      title: 'tsc --noEmit',
    }),
  });
  rows.push({
    seq: String(seq++),
    turnId: 'turn-2',
    presetId: 'builder',
    kind: 'tool.update',
    payloadJson: JSON.stringify({
      toolCallId: 'tc-2',
      status: 'failed',
      exitCode: 2,
      summary: 'TS2322 on warmSessionReused field',
    }),
  });
  rows.push({
    seq: String(seq++),
    turnId: 'turn-3',
    presetId: 'builder',
    kind: 'text.range',
    payloadJson: JSON.stringify({
      startByte: 0,
      text: 'Implemented AstWorkingSetLedger symbol map and SemanticSnapshotBuilder.',
    }),
  });
  return rows;
}

describe('Zero-Spike HandoffCompiler, AstWorkingSetLedger & Warm-Session Delta Injection', () => {
  test('AstWorkingSetLedger tracks (filePath, symbolName, lineStart, lineEnd) cached by (absPath, floor(mtimeMs), size) within ~300 tokens', async () => {
    const db = new Database(':memory:', { strict: true });
    runMigrations(db, MIGRATIONS);
    const dir = mkdtempSync(join(tmpdir(), 'usagii-handoff-ast-'));
    try {
      mkdirSync(join(dir, 'src'), { recursive: true });
      const file = join(dir, 'src', 'compiler.ts');
      writeFileSync(
        file,
        [
          'export class HandoffCompiler {',
          '  compile(): string {',
          '    return "ok";',
          '  }',
          '}',
          'export function measureTokens(text: string): number {',
          '  return text.length;',
          '}',
        ].join('\n'),
        'utf8',
      );
      const store = createContextStore(db, () => 1_000);
      const cache = new LocalCache({ backend: createDirectStoreCacheBackend(store) });
      const counter = new TokenCounter();
      const ledger = new AstWorkingSetLedger({ cache, tokenCounter: counter });

      await ledger.recordFileTouch({
        threadId: 't-ast',
        filePath: 'src/compiler.ts',
        worktreeRoot: dir,
      });
      const entries = ledger.listEntries('t-ast', dir);
      expect(
        entries.some(
          (e) =>
            e.filePath === 'src/compiler.ts' &&
            e.symbolName === 'HandoffCompiler' &&
            e.lineStart === 1,
        ),
      ).toBe(true);
      expect(
        entries.some(
          (e) =>
            e.filePath === 'src/compiler.ts' &&
            e.symbolName === 'measureTokens' &&
            e.lineStart === 6,
        ),
      ).toBe(true);

      const formatted = ledger.formatWorkingSet('t-ast', 300, dir);
      expect(counter.countTokens(formatted)).toBeLessThanOrEqual(300);

      // Update file + mtimeMs -> cache invalidates cleanly and reflects new symbol
      writeFileSync(
        file,
        'export function warmDeltaOnly(): string {\n  return "delta";\n}\n',
        'utf8',
      );
      const bumped = new Date(Date.now() + 10_000);
      utimesSync(file, bumped, bumped);
      await ledger.recordFileTouch({
        threadId: 't-ast',
        filePath: 'src/compiler.ts',
        worktreeRoot: dir,
      });
      const refreshed = ledger.listEntries('t-ast', dir);
      expect(refreshed.some((e) => e.symbolName === 'warmDeltaOnly')).toBe(true);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('SemanticSnapshotBuilder compiles <2k-token World-State Snapshot with 3-bullet Do Not Retry constraints and 0 LLM calls', async () => {
    const counter = new TokenCounter();
    const astLedger = new AstWorkingSetLedger({ tokenCounter: counter });
    const builder = new SemanticSnapshotBuilder();
    await astLedger.recordFileTouch({
      threadId: 't-snap',
      filePath: 'packages/engine/src/context/handoff-compiler.ts',
      worktreeRoot: '/tmp/usagii-mock-repo',
      content: 'export class HandoffCompiler {\n  compile() {\n    return true;\n  }\n}\n',
    });

    const mockDiff = [
      'diff --git a/packages/engine/src/context/handoff-compiler.ts b/packages/engine/src/context/handoff-compiler.ts',
      'index 111..222 100644',
      '--- a/packages/engine/src/context/handoff-compiler.ts',
      '+++ b/packages/engine/src/context/handoff-compiler.ts',
      '@@ -1,3 +1,4 @@',
      ' export class HandoffCompiler {',
      '+  // warm delta',
      '   compile() {',
      '     return true;',
    ].join('\n');

    const res = await builder.build({
      threadId: 't-snap',
      rows: makeRows(),
      checklistItems: [
        { itemId: 'chk-1', label: 'Add HarnessPool maxWarm=2', checked: true, revision: 1 },
        { itemId: 'chk-2', label: 'Wire SubagentCard', checked: false, revision: 0 },
      ],
      failedCommands: [
        { command: 'bun run build', exitCode: 1, summary: 'Duplicate export name' },
        { command: 'bun test old-suite', exitCode: 1, summary: 'Obsolete fixture' },
      ],
      revertedHunks: [
        {
          filePath: 'packages/shared/src/protocol.ts',
          header: '@@ -10,3 +10,5 @@',
          reason: 'Broke strict schema',
        },
      ],
      worktreeRoot: '/tmp/usagii-mock-repo',
      gitExec: async (argv) => {
        if (argv.includes('rev-parse')) {
          return { exitCode: 0, stdout: 'feat/handoff-compiler-subagents\n', stderr: '' };
        }
        return { exitCode: 0, stdout: mockDiff, stderr: '' };
      },
      astLedger,
      tokenCounter: counter,
      targetFamily: 'openai',
    });

    // Strict <2k token budget measured with gpt-tokenizer
    expect(res.estimatedTokens).toBeLessThanOrEqual(SNAPSHOT_TOKEN_LIMIT);
    const parsed = SemanticSnapshotSchema.parse(res.snapshot);
    expect(parsed.totalTokens).toBeLessThan(2_000);
    // Bounded to at most 3 Do Not Retry bullets combining failed commands & reverted hunks
    expect(res.doNotRetry.length).toBe(3);
    expect(res.markdown).toContain('### Do Not Retry');
    expect(res.markdown).toContain('Reverted hunk in packages/shared/src/protocol.ts');
    expect(res.markdown).toContain('Ship zero-spike HandoffCompiler');
    expect(res.markdown).toContain('[x] Add HarnessPool maxWarm=2');
    expect(res.markdown).toContain('HandoffCompiler [L1-5]');
  });

  test('same-provider switch keeps frozen static prefix byte-for-byte identical; cross-harness strips unpinned MCP schemas to CodeModeRuntime stub', async () => {
    const counter = new TokenCounter();
    const astLedger = new AstWorkingSetLedger({ tokenCounter: counter });
    const compiler = new HandoffCompiler({ astLedger, tokenCounter: counter });

    const bundle = compileGenUiCatalogBundle('guided-tools', 'auto', {
      routeSupportsSemanticTools: true,
    });
    const prefixA = compiler.compileStaticPrefix(['AGENTS.md rules'], ['SKILL.md rules'], bundle);
    const prefixB = compiler.compileStaticPrefix(['AGENTS.md rules'], ['SKILL.md rules'], bundle);
    expect(Buffer.from(prefixA.serialized)).toEqual(Buffer.from(prefixB.serialized));

    const servers: McpServerRecord[] = [
      makeMcpServer('mcp-core', 'Core Search'),
      makeMcpServer('mcp-linear', 'Linear Issues'),
      makeMcpServer('mcp-figma', 'Figma Design'),
    ];

    // Same-provider switch -> keeps active session & MCP servers untouched
    const sameProvider = await compiler.compile({
      packetId: 'pkt-same',
      threadId: 'thread-1',
      rows: makeRows(),
      source: {
        route: 'openrouter',
        harnessId: null,
        providerId: 'openai',
        modelId: 'gpt-4.1-mini',
      },
      target: { route: 'openrouter', harnessId: null, providerId: 'openai', modelId: 'gpt-5' },
      mcpServers: servers,
      pinnedServerIds: new Set(['mcp-core']),
      staticPrefix: prefixA,
    });
    expect(sameProvider.strategy).toBe('cache-prefix-reuse');
    expect(sameProvider.shouldInjectReplay).toBe(false);
    expect(sameProvider.mcpGate?.activeServers.length).toBe(3);
    expect(sameProvider.mcpGate?.codeModeStub).toBeNull();

    // Cross-harness switch (`A -> B`) -> strips unpinned MCP schemas, exposes only pinned + CodeModeRuntime stub
    const crossHarness = await compiler.compile({
      packetId: 'pkt-cross',
      threadId: 'thread-1',
      rows: makeRows(),
      source: { route: 'acp', harnessId: 'claude-code' },
      target: { route: 'acp', harnessId: 'codex' },
      mcpServers: servers,
      pinnedServerIds: new Set(['mcp-core']),
      staticPrefix: prefixA,
    });
    expect(crossHarness.strategy).toBe('lean-snapshot-replay');
    expect(crossHarness.warmSessionReused).toBe(false);
    expect(crossHarness.estimatedTokens).toBeLessThan(2_000);
    expect(crossHarness.mcpGate?.activeServers.map((s) => s.serverId)).toEqual(['mcp-core']);
    expect(crossHarness.mcpGate?.strippedServerCount).toBe(2);
    expect(crossHarness.mcpGate?.codeModeStub?.name).toBe('code_mode_runtime');
    expect(crossHarness.mcpGate?.codeModeStub?.deferredServerNames).toEqual([
      'Linear Issues',
      'Figma Design',
    ]);
    expect(crossHarness.packet?.renderedReplay).toContain('Deferred idle MCP servers (2)');
    // No tool named code_mode_runtime is registered, so the model must never be told to call one.
    expect(crossHarness.packet?.renderedReplay).not.toContain('code_mode_runtime');
    expect(crossHarness.packet?.renderedReplay).toContain('### Do Not Retry');
  });

  test('A -> B -> A round-trip into warm HarnessPool (maxWarm=2) injects only the working-tree diff since the switch + <=300-token summary', async () => {
    const counter = new TokenCounter();
    const astLedger = new AstWorkingSetLedger({ tokenCounter: counter });
    const evicted: string[] = [];
    const pool = new HarnessPool({
      maxWarm: 2,
      onEvict: (s) => evicted.push(s.harnessKey),
    });
    const compiler = new HandoffCompiler({
      astLedger,
      tokenCounter: counter,
      harnessPool: pool,
    });

    const preSha = 'a1b2c3d4e5f6789012345678901234567890abcd';
    const postSha = 'ffeeddccbbaa99887766554433221100ffeeddcc';
    const gitCalls: Array<readonly string[]> = [];

    // 1. Switch A (claude-code) -> B (codex): cold boot for B, records A warm with preSwitchSha
    const firstSwitch = await compiler.compile({
      packetId: 'pkt-a-to-b',
      threadId: 'thread-rt',
      rows: makeRows(),
      source: { route: 'acp', harnessId: 'claude-code' },
      target: { route: 'acp', harnessId: 'codex' },
      sourceSessionId: 'sess-claude-1',
      worktreeRoot: RT_REPO,
      gitExec: async (argv) => {
        gitCalls.push(argv);
        if (argv.includes('rev-parse') && argv.includes('HEAD') && !argv.includes('--abbrev-ref')) {
          return { exitCode: 0, stdout: `${preSha}\n`, stderr: '' };
        }
        return { exitCode: 0, stdout: 'main\n', stderr: '' };
      },
    });
    expect(firstSwitch.strategy).toBe('lean-snapshot-replay');
    expect(firstSwitch.preSwitchSha).toBe(preSha);
    expect(pool.listWarm('thread-rt').length).toBe(2);

    // 2. Round-trip B (codex) -> A (claude-code) while A is warm: injects only `git diff <preSha> --` (working tree) + <=300t summary
    const verboseSummaryFromB =
      'Codex refactored the subagent orchestrator, added advisory SQLite file claims, and verified all unit tests. '.repeat(
        60,
      );
    const deltaDiff = [
      'diff --git a/packages/engine/src/orchestrator/step-tracker.ts b/packages/engine/src/orchestrator/step-tracker.ts',
      '--- a/packages/engine/src/orchestrator/step-tracker.ts',
      '+++ b/packages/engine/src/orchestrator/step-tracker.ts',
      '@@ -1,2 +1,3 @@',
      ' export class StepTracker {',
      '+  readonly batchIntervalMs = 16;',
      ' }',
    ].join('\n');

    const roundTrip = await compiler.compile({
      packetId: 'pkt-b-to-a',
      threadId: 'thread-rt',
      rows: makeRows(),
      source: { route: 'acp', harnessId: 'codex' },
      target: { route: 'acp', harnessId: 'claude-code' },
      sourceSummary: verboseSummaryFromB,
      worktreeRoot: RT_REPO,
      gitExec: async (argv) => {
        gitCalls.push(argv);
        if (argv.includes('diff') && argv.includes(preSha)) {
          return { exitCode: 0, stdout: deltaDiff, stderr: '' };
        }
        if (argv.includes('rev-parse') && argv.includes('HEAD')) {
          return { exitCode: 0, stdout: `${postSha}\n`, stderr: '' };
        }
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    });

    expect(roundTrip.strategy).toBe('warm-session-delta');
    expect(roundTrip.warmSessionReused).toBe(true);
    expect(roundTrip.preSwitchSha).toBe(preSha);
    expect(roundTrip.packet?.prefixHash).toBe(firstSwitch.packet?.prefixHash);
    expect(roundTrip.estimatedTokens).toBeLessThan(2_000);
    // The delta compares the base with the working tree, so uncommitted edits are included.
    const diffCall = gitCalls.find((argv) => argv.includes('diff') && argv.includes(preSha));
    expect(diffCall).toBeDefined();
    expect(diffCall?.some((arg) => arg.includes('..'))).toBe(false);
    expect(diffCall?.at(-1)).toBe('--');
    // The first switch tried `git stash create` (clean tree here) before falling back to HEAD.
    expect(gitCalls.some((argv) => argv.includes('stash') && argv.includes('create'))).toBe(true);

    const replay = roundTrip.packet?.renderedReplay ?? '';
    expect(replay).toContain('<warm_session_delta');
    expect(replay).toContain(preSha);
    expect(replay).toContain('batchIntervalMs = 16');
    // Verify B's summary section is strictly <= 300 tokens
    const summarySection =
      replay.split('### Summary From codex\n')[1]?.split('\n</warm_session_delta>')[0] ?? '';
    expect(summarySection.length).toBeGreaterThan(0);
    expect(counter.countTokens(summarySection)).toBeLessThanOrEqual(WARM_DELTA_SUMMARY_MAX_TOKENS);

    // 3. Warming a 3rd harness (gemini-cli) enforces maxWarm=2 LRU eviction
    pool.markWarm({
      threadId: 'thread-rt',
      harnessKey: buildHarnessKey({ route: 'acp', harnessId: 'gemini-cli' }),
      sessionId: 'sess-gemini-1',
    });
    expect(pool.listWarm('thread-rt').length).toBe(2);
    expect(evicted).toContain(buildHarnessKey({ route: 'acp', harnessId: 'codex' }));
  });
});

type FakeGitReply = { exitCode: number; stdout: string; stderr: string; truncated?: boolean };

/** Fake git: answers by subcommand, records every argv. */
function fakeGit(
  replies: {
    readonly stashCreate?: string;
    readonly head?: string;
    readonly diff?: FakeGitReply | Error;
    readonly untracked?: string;
    readonly delayMs?: number;
  },
  calls: Array<readonly string[]> = [],
) {
  return async (argv: readonly string[]): Promise<FakeGitReply> => {
    calls.push(argv);
    if (replies.delayMs) await Bun.sleep(replies.delayMs);
    if (argv.includes('stash') && argv.includes('create')) {
      return { exitCode: 0, stdout: replies.stashCreate ?? '', stderr: '' };
    }
    if (argv.includes('rev-parse') && argv.includes('--abbrev-ref')) {
      return { exitCode: 0, stdout: 'main\n', stderr: '' };
    }
    if (argv.includes('rev-parse')) {
      return { exitCode: 0, stdout: `${replies.head ?? ''}\n`, stderr: '' };
    }
    if (argv.includes('ls-files')) {
      return { exitCode: 0, stdout: replies.untracked ?? '', stderr: '' };
    }
    if (argv.includes('diff')) {
      if (replies.diff instanceof Error) throw replies.diff;
      return replies.diff ?? { exitCode: 0, stdout: '', stderr: '' };
    }
    return { exitCode: 0, stdout: '', stderr: '' };
  };
}

function makeCompiler(pool: HarnessPool): HandoffCompiler {
  const counter = new TokenCounter();
  return new HandoffCompiler({
    astLedger: new AstWorkingSetLedger({ tokenCounter: counter }),
    tokenCounter: counter,
    harnessPool: pool,
  });
}

const CLAUDE = { route: 'acp', harnessId: 'claude-code' } as const;
const CODEX = { route: 'acp', harnessId: 'codex' } as const;
const SHA_A = 'a'.repeat(40);
const STASH_SHA = 'b'.repeat(40);

/** Switch A -> B so A is warm with a recorded base; returns that base. */
async function switchAway(
  compiler: HandoffCompiler,
  threadId: string,
  git = fakeGit({ head: SHA_A }),
) {
  const res = await compiler.compile({
    packetId: `pkt-away-${threadId}`,
    threadId,
    rows: makeRows(),
    source: CLAUDE,
    target: CODEX,
    sourceSessionId: 'sess-claude',
    worktreeRoot: RT_REPO,
    gitExec: git,
  });
  return res.preSwitchSha;
}

function switchBack(compiler: HandoffCompiler, threadId: string, git: ReturnType<typeof fakeGit>) {
  return compiler.compile({
    packetId: `pkt-back-${threadId}-${Math.random()}`,
    threadId,
    rows: makeRows(),
    source: CODEX,
    target: CLAUDE,
    sourceSummary: 'B finished the refactor.',
    worktreeRoot: RT_REPO,
    gitExec: git,
  });
}

describe('Warm-session delta: base, overflow, failure and concurrency', () => {
  test('the switch base is a git stash create snapshot when the tree is dirty', async () => {
    const compiler = makeCompiler(new HarnessPool());
    const base = await switchAway(
      compiler,
      't-stash',
      fakeGit({ stashCreate: STASH_SHA, head: SHA_A }),
    );
    expect(base).toBe(STASH_SHA);
  });

  test('a diff over the byte cap is kept with a visible truncation marker, not dropped', async () => {
    const compiler = makeCompiler(new HarnessPool());
    await switchAway(compiler, 't-trunc');
    const res = await switchBack(
      compiler,
      't-trunc',
      fakeGit({
        diff: {
          exitCode: 0,
          stdout: 'diff --git a/x.ts b/x.ts\n+const kept = 1;\n',
          stderr: '',
          truncated: true,
        },
        untracked: 'new-file.ts\0notes/todo.md\0',
      }),
    );
    expect(res.strategy).toBe('warm-session-delta');
    const replay = res.packet?.renderedReplay ?? '';
    expect(replay).toContain('const kept = 1;');
    expect(replay).toContain('diff truncated at 48 KB');
    expect(replay).toContain('- new-file.ts');
    expect(replay).toContain('- notes/todo.md');
  });

  test('when git cannot produce the delta, the switch falls back to the lean snapshot', async () => {
    const compiler = makeCompiler(new HarnessPool());
    await switchAway(compiler, 't-fail');
    const res = await switchBack(compiler, 't-fail', fakeGit({ diff: new Error('git_failed') }));
    expect(res.strategy).toBe('lean-snapshot-replay');
    expect(res.warmSessionReused).toBe(false);
  });

  test('an invalid caller-supplied base is never stored', async () => {
    const pool = new HarnessPool();
    const compiler = makeCompiler(pool);
    await compiler.compile({
      packetId: 'pkt-bad-sha',
      threadId: 't-bad',
      rows: makeRows(),
      source: CLAUDE,
      target: CODEX,
      preSwitchSha: '--output=/tmp/pwned',
      worktreeRoot: RT_REPO,
      gitExec: fakeGit({ head: SHA_A }),
    });
    const warmA = pool.listWarm('t-bad').find((s) => s.harnessKey === buildHarnessKey(CLAUDE));
    expect(warmA?.preSwitchSha).toBeNull();
  });

  test('SHA-256 object names (64 hex chars) are accepted as bases', async () => {
    const compiler = makeCompiler(new HarnessPool());
    const sha256 = 'c'.repeat(64);
    expect(await switchAway(compiler, 't-sha256', fakeGit({ head: sha256 }))).toBe(sha256);
  });

  test('preflight is read-only: no LRU refresh and no recorded switch', async () => {
    let now = 1_000;
    const pool = new HarnessPool({ now: () => now });
    const compiler = makeCompiler(pool);
    await switchAway(compiler, 't-pre');
    const before = pool.peekWarmSession('t-pre', buildHarnessKey(CLAUDE));
    now = 5_000;
    await compiler.preflight({
      threadId: 't-pre',
      rows: makeRows(),
      source: CODEX,
      target: CLAUDE,
      worktreeRoot: RT_REPO,
      gitExec: fakeGit({ diff: { exitCode: 0, stdout: '+x\n', stderr: '' } }),
    });
    const after = pool.peekWarmSession('t-pre', buildHarnessKey(CLAUDE));
    expect(after?.lastActiveAt).toBe(before?.lastActiveAt);
    expect(after?.preSwitchSha).toBe(SHA_A);
  });

  test('idle sessions expire after idleTtlMs', () => {
    let now = 0;
    const pool = new HarnessPool({ idleTtlMs: 1_000, now: () => now });
    const key = buildHarnessKey(CLAUDE);
    pool.markWarm({ threadId: 't-ttl', harnessKey: key, sessionId: 's' });
    now = 999;
    expect(pool.peekWarmSession('t-ttl', key)).not.toBeNull();
    now = 1_000;
    expect(pool.peekWarmSession('t-ttl', key)).toBeNull();
    expect(pool.getWarmSession('t-ttl', key)).toBeNull();
  });

  test('concurrent switches on one thread are serialised: only one reuses the warm session', async () => {
    const compiler = makeCompiler(new HarnessPool());
    await switchAway(compiler, 't-race');
    const git = fakeGit({ delayMs: 20, diff: { exitCode: 0, stdout: '+x\n', stderr: '' } });
    const [first, second] = await Promise.all([
      switchBack(compiler, 't-race', git),
      switchBack(compiler, 't-race', git),
    ]);
    const strategies = [first.strategy, second.strategy];
    expect(strategies.filter((s) => s === 'warm-session-delta')).toHaveLength(1);
  });
});
