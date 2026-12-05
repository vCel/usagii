import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  agentEventSchema,
  DEFAULT_CONTEXT_SETTINGS,
  type McpServerRecord,
  type Message,
  PROTOCOL_VERSION,
} from '@usagii/shared';
import { HarnessRegistry } from '../src/acp/registry';
import type {
  AdapterCapabilities,
  AdapterContract,
  AdapterEvent,
  SettleResult,
  StopStatus,
  TurnInput,
  TurnPolicy,
} from '../src/adapters/contract';
import type { OpenRouterFetchResponse } from '../src/adapters/openrouter/adapter';
import { NoopTxcriptCodec } from '../src/adapters/txcript-codec';
import { DiskBlobStore } from '../src/blobs/disk-store';
import { createWorkerCacheBackend, LocalCache } from '../src/cache/local-cache';
import { gateMcpServersForTurn } from '../src/context/mcp-gate';
import { ContextService } from '../src/context/service';
import { SqliteWorkerClient } from '../src/db/worker-client';
import { ProviderKeyStore } from '../src/providers/key-store';
import { ProviderRegistryService } from '../src/providers/service';
import { DurableChatService } from '../src/turns/durable-chat';

const CERT = (verifiedVersion: string) => ({
  state: 'available' as const,
  blocker: null,
  verifiedVersion,
  capabilityTestDate: '2026-11-24',
});

let seq = 0;
function cmd<T extends Message['type']>(
  type: T,
  payload: Extract<Message, { type: T }>['payload'],
): Extract<Message, { type: T }> {
  seq += 1;
  return { v: PROTOCOL_VERSION, id: `ctx-cmd-${seq}`, type, payload } as Extract<
    Message,
    { type: T }
  >;
}

function sseResponse(text: string): OpenRouterFetchResponse {
  const enc = new TextEncoder();
  return {
    ok: true,
    status: 200,
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          enc.encode(`data: {"choices":[{"delta":{"content":${JSON.stringify(text)}}}]}\n\n`),
        );
        controller.enqueue(
          enc.encode(
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":120,"completion_tokens":45}}\n\n',
          ),
        );
        controller.enqueue(enc.encode('data: [DONE]\n\n'));
        controller.close();
      },
    }),
  };
}

class RecordingAcpAdapter implements AdapterContract {
  readonly policies: TurnPolicy[] = [];
  constructor(private readonly responseText: string) {}
  async probe(): Promise<AdapterCapabilities> {
    return {
      routeKind: 'officialBinary',
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: true,
      modelSelection: true,
      systemPrefixControl: false,
      images: false,
      usage: true,
      nativeApprovals: true,
    };
  }
  start(_turnInput: TurnInput, policy: TurnPolicy): AsyncIterable<AdapterEvent> {
    this.policies.push(policy);
    const text = this.responseText;
    return {
      async *[Symbol.asyncIterator]() {
        yield { kind: 'text', text, tokenIndex: 0 };
        yield {
          kind: 'done',
          reason: 'completed',
          usage: {
            inputTokens: 800,
            outputTokens: 150,
            cacheReadTokens: 600,
            provenance: 'reported',
          },
        };
      },
    };
  }
  async requestStop(): Promise<StopStatus> {
    return { stopped: false, reason: 'already_done' };
  }
  async settle(): Promise<SettleResult> {
    return {
      outcome: 'completed',
      observedEffects: [],
      usage: { inputTokens: 800, outputTokens: 150, cacheReadTokens: 600, provenance: 'reported' },
    };
  }
}

async function waitIdle(chat: DurableChatService): Promise<void> {
  for (let i = 0; i < 80; i += 1) {
    if ((chat as unknown as { activeTurns: Map<string, unknown> }).activeTurns.size === 0) {
      await new Promise((r) => setTimeout(r, 20));
      return;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe('Phase 3 & 4: HandoffCompiler 3-way routing, MCP Gate, BackgroundCompactor & ContextService', () => {
  const dirs: string[] = [];
  const workers: SqliteWorkerClient[] = [];

  afterEach(async () => {
    while (workers.length > 0) await workers.pop()?.close();
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    }
  });

  async function setup(options?: {
    readonly fetchImpl?: (
      url: string,
      init?: Record<string, unknown>,
    ) => Promise<OpenRouterFetchResponse>;
  }) {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-ctx-'));
    dirs.push(dir);
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(
      join(dir, 'src', 'app.ts'),
      'export function main(): number { return 42; }\n',
      'utf8',
    );

    const worker = new SqliteWorkerClient();
    await worker.open(join(dir, 'profile.sqlite'));
    workers.push(worker);

    const registry = new HarnessRegistry();
    registry.setCertification('claude-code', CERT('2.0.0'), 'C:\\Tools\\claude.exe');
    registry.setCertification('gemini-cli', CERT('0.70.0'), 'C:\\Tools\\gemini.cmd');
    registry.setCertification('codex', CERT('0.80.0'), 'C:\\Tools\\codex.exe');

    const keyStore = new ProviderKeyStore();
    const localCache = new LocalCache({ backend: createWorkerCacheBackend(worker) });
    const acpAdapters: RecordingAcpAdapter[] = [];

    const chat = new DurableChatService({
      worker,
      blobStore: new DiskBlobStore(join(dir, 'blobs')),
      principalId: 'principal-ctx',
      profileId: 'profile-ctx',
      flushIntervalMs: 20,
      fakeAdapterDefaults: { seed: 7, tokenCount: 8, tokensPerSec: 1_000 },
      registry,
      keyStore,
      localCache,
      defaultWorktreeRoot: dir,
      fetchImpl: options?.fetchImpl ?? (async () => sseResponse('COMPACTED-SUMMARY')),
      acpAdapterFactory: (input) => {
        const adapter = new RecordingAcpAdapter(`ACK:${input.launch.manifest.harnessId}`);
        acpAdapters.push(adapter);
        return adapter;
      },
    });
    const providers = new ProviderRegistryService({ worker, registry, keyStore, localCache });
    const context = new ContextService({ worker, localCache, chatDelegate: chat });

    const created = await chat.handleCommand(cmd('thread.create', { title: 'Zero Spike' }));
    const threadId = (created as Extract<Message, { type: 'thread.accepted' }>).payload.threadId;
    return { dir, worker, keyStore, localCache, chat, providers, context, threadId, acpAdapters };
  }

  test('consecutive warm turns send the same prefix and a direct Codex switch journals lean replay', async () => {
    const { dir, chat, worker, threadId, acpAdapters } = await setup();
    mkdirSync(join(dir, 'skills', 'design'), { recursive: true });
    writeFileSync(join(dir, 'AGENTS.md'), 'Workspace rule for prefix test.');
    writeFileSync(join(dir, 'skills', 'design', 'SKILL.md'), 'Active skill for prefix test.');
    let firstTurn = '';
    for (const prompt of ['Pin this first message.', 'Continue with a different prompt.']) {
      const reply = await chat.handleCommand(
        cmd('thread.send', {
          threadId,
          prompt,
          presetId: 'builder',
          route: 'acp',
          harnessId: 'claude-code',
          activeSkillPaths: ['skills/design/SKILL.md'],
        }),
      );
      if (!firstTurn && reply.type === 'thread.accepted') firstTurn = reply.payload.turnId ?? '';
      await waitIdle(chat);
    }
    const first = acpAdapters[0]?.policies[0]?.instructions;
    expect(first).toStartWith('Workspace rule for prefix test.');
    expect(first).toContain('Active skill for prefix test.');
    expect(first).toBe(acpAdapters[1]?.policies[0]?.instructions);
    await worker.contextOp('saveContextPin', {
      id: 'first',
      threadId,
      kind: 'message',
      target: `turn:${firstTurn}:user`,
      tokenCount: 6,
      createdAt: 1,
    });
    await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'Continue on Codex.',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'codex',
      }),
    );
    await waitIdle(chat);
    expect(acpAdapters[2]?.policies[0]?.handoffPrefix).toContain('Pin this first message.');
    const journal = await worker.threadOp<{
      rows: Array<{ kind?: string; payloadJson?: string }>;
    }>('openThreadFull', { principalId: 'principal-ctx', threadId, afterSeq: null, limit: 16 });
    const handoffs = journal.rows
      .filter((row) => row.kind === 'handoff_event')
      .map((row) => agentEventSchema.parse(JSON.parse(row.payloadJson ?? '{}')));
    expect(handoffs).toEqual([
      expect.objectContaining({
        handoff: expect.objectContaining({ strategy: 'cache-prefix-reuse' }),
      }),
      expect.objectContaining({
        handoff: expect.objectContaining({
          strategy: 'lean-snapshot-replay',
          fromHarness: 'claude-code',
          toHarness: 'codex',
        }),
      }),
    ]);
  });

  test('same-provider switch is dormant; a cross-provider switch stays below 2,000 tokens', async () => {
    const { chat, context, threadId, acpAdapters, worker } = await setup();

    // Run 6 turns on gemini-cli with verbose history
    for (let i = 1; i <= 6; i += 1) {
      await chat.handleCommand(
        cmd('thread.send', {
          threadId,
          prompt: `Turn ${i}: inspect src/app.ts ${'detail '.repeat(400)}`,
          presetId: 'builder',
          route: 'acp',
          harnessId: 'gemini-cli',
          modelId: 'gemini-2.5-pro',
        }),
      );
      await waitIdle(chat);
    }

    // Reconciled usage should be stored with isEstimated = false
    const usageRows = await worker.contextOp<
      Array<{ isEstimated: boolean; cacheReadTokens: number }>
    >('getThreadTokenUsage', { threadId });
    expect(usageRows.length).toBe(6);
    expect(usageRows[0]?.isEstimated).toBe(false);
    expect(usageRows[0]?.cacheReadTokens).toBe(600);

    // Same-provider switch (gemini-2.5-pro -> gemini-2.5-flash on gemini-cli) stays dormant
    const sameProvider = await chat.handleCommand(
      cmd('harness.switch', {
        threadId,
        targetRoute: 'acp',
        targetHarnessId: 'gemini-cli',
        targetModelId: 'gemini-2.5-flash',
      }),
    );
    expect(sameProvider.type).toBe('harness.switched');
    if (sameProvider.type === 'harness.switched') {
      expect(sameProvider.payload.transitionKind).toBe('same_provider');
      expect(sameProvider.payload.estimatedTokens).toBe(0);
      expect(sameProvider.payload.packetId).toBe('pkt-dormant');
    }

    // Preflight cross-provider (gemini-cli -> claude-code)
    const preflightReply = await context.handleCommand(
      cmd('context.switch.preflight', {
        threadId,
        targetRoute: 'acp',
        targetHarnessId: 'claude-code',
        targetModelId: 'claude-opus-4.5',
      }),
    );
    expect(preflightReply.type).toBe('context.switch.preflight.result');
    if (preflightReply.type === 'context.switch.preflight.result') {
      expect(preflightReply.payload.transitionKind).toBe('cross_provider');
      expect(preflightReply.payload.mode).toBe('lean');
      expect(preflightReply.payload.estimatedReplayTokens).toBeGreaterThan(0);
      expect(preflightReply.payload.estimatedReplayTokens).toBeLessThan(2_000);
      expect(preflightReply.payload.tokensSavedEstimate).toBeGreaterThan(0);
    }

    // Cross-provider switch compiles Lean Switch <session_context_replay> once
    const cross = await chat.handleCommand(
      cmd('harness.switch', {
        threadId,
        targetRoute: 'acp',
        targetHarnessId: 'claude-code',
        targetModelId: 'claude-opus-4.5',
      }),
    );
    expect(cross.type).toBe('harness.switched');
    if (cross.type === 'harness.switched') {
      expect(cross.payload.transitionKind).toBe('cross_provider');
      expect(cross.payload.replayMode).toBe('lean');
      expect(cross.payload.tokensSaved).toBeGreaterThan(0);
    }

    await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'Continue on Opus',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'claude-code',
        modelId: 'claude-opus-4.5',
      }),
    );
    await waitIdle(chat);
    const opusLaunch = acpAdapters.at(-1);
    expect(opusLaunch?.policies[0]?.handoffPrefix).toContain('<session_context_replay mode="lean"');

    // Stats report non-zero tokens saved from handoff pruning
    const statsReply = await context.handleCommand(cmd('context.stats.get', {}));
    expect(statsReply.type).toBe('context.stats');
    if (statsReply.type === 'context.stats') {
      expect(statsReply.payload.totalTokensSaved).toBeGreaterThan(0);
    }
  });

  test('MCP gate strips idle unpinned servers on cross_provider boot while keeping same_provider intact', () => {
    const servers: McpServerRecord[] = [
      {
        serverId: 'srv-core',
        displayName: 'Core FS',
        transport: 'stdio',
        targetEnv: 'windows',
        commandOrUrl: 'node',
        allowedEnvVars: [],
        allowedRoots: [],
        vaultHandleId: null,
        enabled: true,
        updatedAt: 1,
      },
      {
        serverId: 'srv-figma',
        displayName: 'Figma MCP',
        transport: 'stdio',
        targetEnv: 'windows',
        commandOrUrl: 'npx',
        allowedEnvVars: [],
        allowedRoots: [],
        vaultHandleId: null,
        enabled: true,
        updatedAt: 1,
      },
    ];

    const same = gateMcpServersForTurn({ servers, transitionKind: 'same_provider' });
    expect(same.activeServers).toHaveLength(2);
    expect(same.gatedServerNames).toEqual([]);

    const cross = gateMcpServersForTurn({
      servers,
      transitionKind: 'cross_provider',
      pinnedServerIds: new Set(['srv-core']),
    });
    expect(cross.activeServers.map((s) => s.serverId)).toEqual(['srv-core']);
    expect(cross.gatedServerNames).toEqual(['Figma MCP']);
    expect(cross.discoveryNote).toContain('Figma MCP');
  });

  test('BackgroundCompactor defaults to off, fires above threshold when configured, and supports deterministic manual compaction', async () => {
    let compactorCalls = 0;
    const { chat, context, keyStore, threadId } = await setup({
      fetchImpl: async () => {
        compactorCalls += 1;
        return sseResponse('### Checkpoint\n- Core architecture stabilized');
      },
    });

    const initialSettings = await context.handleCommand(cmd('context.settings.get', {}));
    expect(initialSettings.type).toBe('context.settings');
    if (initialSettings.type === 'context.settings') {
      expect(initialSettings.payload).toEqual({ settings: DEFAULT_CONTEXT_SETTINGS });
      expect(initialSettings.payload.settings.compactionModel).toBe('off');
    }

    // Create 6 turns
    for (let i = 1; i <= 6; i += 1) {
      await chat.handleCommand(
        cmd('thread.send', {
          threadId,
          prompt: `Step ${i} ${'long context text '.repeat(45)}`,
          presetId: 'builder',
          route: 'fake',
        }),
      );
      await waitIdle(chat);
    }
    expect(compactorCalls).toBe(0);

    // Manual compaction with compactionModel='off' uses deterministic snapshot fallback
    const manual = await context.handleCommand(cmd('context.compact.run', { threadId }));
    expect(manual.type).toBe('context.compact.result');
    if (manual.type === 'context.compact.result') {
      expect(manual.payload.compacted).toBe(true);
      expect(manual.payload.checkpointId).toBeTruthy();
      expect(compactorCalls).toBe(0);
    }

    // Configure utility model + lower threshold -> next completed turn triggers async LLM compactor
    keyStore.set('openrouter', new TextEncoder().encode('sk-compactor-test'));
    await context.handleCommand(
      cmd('context.settings.update', {
        settings: {
          switchReplayMode: 'lean',
          switchBudgetTokens: 12_000,
          compactionThresholdTokens: 10_000,
          compactionModel: 'auto',
        },
      }),
    );

    for (let i = 7; i <= 20; i += 1) {
      await chat.handleCommand(
        cmd('thread.send', {
          threadId,
          prompt: `Marathon turn ${i}: ${'implementation details '.repeat(550)}`,
          presetId: 'builder',
          route: 'fake',
        }),
      );
      await waitIdle(chat);
    }
    await new Promise((r) => setTimeout(r, 250));
    expect(compactorCalls).toBeGreaterThanOrEqual(1);
  }, 15_000);

  test('NoopTxcriptCodec reports clean unsupported seam without bundling WASM', async () => {
    const codec = new NoopTxcriptCodec();
    const imp = await codec.importSession({ format: 'claude', rawPayload: '{}' });
    expect(imp.supported).toBe(false);
    expect(imp.reason).toBe('txcript_wasm_not_installed');

    const exp = await codec.exportSession({ format: 'codex', threadId: 't1', messages: [] });
    expect(exp.supported).toBe(false);
    expect(exp.reason).toBe('txcript_wasm_not_installed');
  });
});
