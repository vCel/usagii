import { randomUUID } from 'node:crypto';
import {
  type ChecklistItem,
  type ContextPin,
  type ContextSettings,
  type ContextTokenBreakdown,
  isCacheSensitiveModel,
  type ProviderRecord,
  type ResolveCachePolicyInput,
  type TaskProgressRunSnapshot,
} from '@usagii/shared';
import {
  buildReplayItemsFromRows,
  type HandoffReplayItem,
  type HandoffSourceRow,
} from '../acp/handoff';
import {
  createOpenRouterAdapter,
  type OpenRouterFetchResponse,
} from '../adapters/openrouter/adapter';
import type { LocalCache } from '../cache/local-cache';
import type { CompactionCheckpointRecord } from '../db/context-store';
import type { SqliteWorkerClient } from '../db/worker-client';
import { chatCompletionsUrl, isLocalEndpoint } from '../providers/endpoint';
import type { ProviderKeyStore } from '../providers/key-store';
import type { AstWorkingSetLedger } from './ast-ledger';
import type { HandoffCompiler } from './handoff-compiler';
import { SemanticSnapshotBuilder } from './snapshot-builder';
import type { TokenCounter } from './tokenizer';

const COMPACTION_PROMPT =
  'Summarize the earlier unpinned conversation turns into a concise, high-signal technical checkpoint. Preserve exact file paths, symbol names, architectural decisions, rejected approaches, and remaining blockers. Omit verbose tool logs.';

const AUTO_PREFERRED_MODELS = [
  'anthropic/claude-haiku-4.5',
  'google/gemini-2.5-flash',
  'openai/gpt-4.1-mini',
] as const;

export const DEFAULT_STAGE2_THRESHOLD_TOKENS = 45_000;
export const DEFAULT_KEEP_RECENT_TURNS = 4;

const PRUNABLE_TOOL_PREFIX_RE =
  /\b(?:fs_read|rg_search|terminal_exec|read_file|grep|search|shell|bash|terminal)\b/i;

export interface Stage1PruneResult {
  readonly items: readonly HandoffReplayItem[];
  readonly prunedText: string;
  readonly prunedTokens: number;
  readonly unpinnedPrunedTokens: number;
  readonly prunedToolCount: number;
  readonly preservedPinnedItems: readonly HandoffReplayItem[];
  readonly toolReferences: readonly string[];
}

export interface CompactionOutcome {
  readonly compacted: boolean;
  readonly stage: 'none' | 'stage1' | 'stage2';
  readonly checkpointId: string | null;
  readonly summaryTokens: number;
  readonly sourceTokens: number;
  readonly prunedTokens?: number;
  readonly prunedToolCount?: number;
  readonly deferredForCache?: boolean;
  readonly reason?: string;
}

export interface CompactionMeasurement extends ResolveCachePolicyInput {
  readonly contextTokens: number;
  readonly contextWindow?: number;
  /** Optional explicit ceiling override for cache-sensitive deferral checks. */
  readonly contextCeilingTokens?: number;
}

export interface BackgroundCompactorOptions {
  readonly worker: SqliteWorkerClient;
  readonly keyStore: ProviderKeyStore;
  readonly localCache: LocalCache;
  readonly tokenCounter: TokenCounter;
  readonly astLedger: AstWorkingSetLedger;
  readonly handoffCompiler: HandoffCompiler;
  readonly readThreadRows: (threadId: string) => Promise<readonly HandoffSourceRow[]>;
  readonly getWorktreeRoot: (threadId: string) => Promise<string | undefined>;
  readonly readChecklist?: (
    threadId: string,
    rows: readonly HandoffSourceRow[],
  ) => Promise<readonly ChecklistItem[]>;
  readonly readTaskProgressRuns?: (
    threadId: string,
    rows: readonly HandoffSourceRow[],
  ) => Promise<readonly TaskProgressRunSnapshot[]>;
  readonly onCompactionCut?: (threadId: string) => void;
  readonly onCompacted?: (
    threadId: string,
    turnId: string,
    sourceTokens: number,
    tokens: ContextTokenBreakdown,
  ) => Promise<void>;
  readonly fetchImpl?: (
    url: string,
    init?: Record<string, unknown>,
  ) => Promise<OpenRouterFetchResponse>;
}

function groupTurnIds(rows: readonly HandoffSourceRow[]): string[] {
  const ordered = [...rows].sort((a, b) => {
    const ai = BigInt(a.seq);
    const bi = BigInt(b.seq);
    return ai < bi ? -1 : ai > bi ? 1 : 0;
  });
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const r of ordered) {
    if (r.turnId && !seen.has(r.turnId)) {
      seen.add(r.turnId);
      ids.push(r.turnId);
    }
  }
  return ids;
}

function extractTurnId(itemId: string): string | null {
  const match = /^turn:([^:]+):/.exec(itemId);
  return match?.[1] ?? null;
}

function buildPrunedToolStub(item: HandoffReplayItem): string {
  const arrowIdx = item.text.indexOf(' -> ');
  const header = (arrowIdx >= 0 ? item.text.slice(0, arrowIdx) : item.text).trim().slice(0, 160);
  const tag = PRUNABLE_TOOL_PREFIX_RE.exec(header)?.[0]?.toLowerCase() ?? 'tool';
  return `[pruned ${tag} event_id=${item.seq}: ${header} — recall via recall_thread_history(eventId=${item.seq})]`;
}

/**
 * @primitive pruneHistoryDeterministic
 * @invariants
 * - Zero-LLM Stage 1 pruning operating strictly on unpinned history (`WHERE is_pinned = 0`).
 * - Preserves Turn 1's initial prompt, all `is_pinned = 1` rows (`Plan` mode, `PLAN.md`/`SPEC.md`/`docs/*.md`,
 *   checklist/roadmap mutations), all user `context_pins`, and the newest `keepRecent` turns 100% verbatim.
 * - Collapses older unpinned `fs_read`, `rg_search`, `terminal_exec`, and stale tool outputs into 1-line
 *   pointer stubs tagged with their SQLite `event_id` (`seq`).
 * @consumers `BackgroundCompactor`, `HandoffCompiler`, `context-handoff.test.ts`
 */
export const DEFAULT_MAX_AUTO_PINNED_TOKENS = 12_000;

export function pruneHistoryDeterministic(input: {
  readonly rows: readonly HandoffSourceRow[];
  readonly pins?: readonly ContextPin[];
  readonly tokenCounter: TokenCounter;
  readonly keepRecentTurns?: number;
  readonly targetFamily?: string;
  readonly maxAutoPinnedTokens?: number;
}): Stage1PruneResult {
  const keepRecent = Math.max(0, input.keepRecentTurns ?? DEFAULT_KEEP_RECENT_TURNS);
  const maxAutoPinnedTokens = Math.max(
    0,
    input.maxAutoPinnedTokens ?? DEFAULT_MAX_AUTO_PINNED_TOKENS,
  );
  const family = input.targetFamily ?? 'openai';
  const turnIds = groupTurnIds(input.rows);
  const firstTurnId = turnIds[0] ?? null;
  const recentTurnIds = keepRecent > 0 ? new Set(turnIds.slice(-keepRecent)) : new Set<string>();
  const pinnedMessageTargets = new Set(
    (input.pins ?? [])
      .filter((pin) => pin.kind === 'message' || pin.kind === 'user' || pin.kind === 'plan')
      .map((pin) => pin.target),
  );

  const rawItems = buildReplayItemsFromRows(input.rows);

  // Select newest auto-pinned (`pin_kind === 'plan'`) items within `maxAutoPinnedTokens` so
  // unbounded Plan-mode transcripts never deadlock compaction. Explicit user pins are always kept.
  const keptAutoPinnedIds = new Set<string>();
  let autoPinnedUsed = 0;
  for (let i = rawItems.length - 1; i >= 0; i -= 1) {
    const item = rawItems[i];
    if (!item) continue;
    const isAutoPlanPin =
      (item.isPinned === true && item.pinKind !== 'user') ||
      item.kind === 'plan' ||
      item.kind === 'checklist';
    if (!isAutoPlanPin || pinnedMessageTargets.has(item.itemId)) continue;
    const cost = input.tokenCounter.countTokens(item.text, family);
    if (autoPinnedUsed + cost <= maxAutoPinnedTokens || keptAutoPinnedIds.size === 0) {
      keptAutoPinnedIds.add(item.itemId);
      autoPinnedUsed += cost;
    }
  }

  const outItems: HandoffReplayItem[] = [];
  const preservedPinnedItems: HandoffReplayItem[] = [];
  const toolReferences: string[] = [];
  const unpinnedLines: string[] = [];
  let prunedToolCount = 0;

  for (const item of rawItems) {
    const turnId = extractTurnId(item.itemId);
    const isTurn1Prompt = firstTurnId !== null && item.itemId === `turn:${firstTurnId}:user`;
    const isRecent = turnId !== null && recentTurnIds.has(turnId);
    const isUserPin =
      pinnedMessageTargets.has(item.itemId) || (item.isPinned === true && item.pinKind === 'user');
    const isKeptAutoPin = keptAutoPinnedIds.has(item.itemId);

    if (isTurn1Prompt || isUserPin || isKeptAutoPin) {
      outItems.push(item);
      if (isUserPin || isKeptAutoPin) preservedPinnedItems.push(item);
      continue;
    }

    if (isRecent) {
      outItems.push(item);
      unpinnedLines.push(`[${item.kind}/${item.role}] ${item.text}`);
      continue;
    }

    if (item.kind === 'tool') {
      const stub = buildPrunedToolStub(item);
      outItems.push({ ...item, text: stub });
      toolReferences.push(
        `- Archived tool (event_id=${item.seq}): ${item.text.split(' -> ', 1)[0]?.slice(0, 160) ?? ''}`,
      );
      unpinnedLines.push(`[${item.kind}/${item.role}] ${stub}`);
      prunedToolCount += 1;
      continue;
    }

    outItems.push(item);
    unpinnedLines.push(`[${item.kind}/${item.role}] ${item.text}`);
  }

  const prunedText = outItems.map((item) => `[${item.kind}/${item.role}] ${item.text}`).join('\n');
  return {
    items: outItems,
    prunedText,
    prunedTokens: input.tokenCounter.countTokens(prunedText, family),
    unpinnedPrunedTokens: input.tokenCounter.countTokens(unpinnedLines.join('\n'), family),
    prunedToolCount,
    preservedPinnedItems,
    toolReferences: [...new Set(toolReferences)].slice(-16),
  };
}

/**
 * @primitive BackgroundCompactor
 * @invariants
 * - Hard compaction exclusions (non-negotiable):
 *   1. Live `checklist_items` rows are never pruned or summarized; always queried fresh into `SemanticSnapshot`.
 *   2. Both Stage 1 and Stage 2 strictly filter `WHERE is_pinned = 0` so `Plan`-mode turns, `PLAN.md`/`SPEC.md`/`docs/*.md`
 *      writes, checklist/roadmap mutations, and user Context Pins stay 100% verbatim.
 *   3. Incomplete `task_progress_runs` (`status !== 'completed'`) stay verbatim in `SemanticSnapshot` until completed.
 * - Stage 1 (zero-LLM) collapses older unpinned `fs_read`/`rg_search`/`terminal_exec` outputs into 1-line `event_id` stubs,
 *   deferring until the context ceiling on `cacheSensitive` models.
 * - Stage 2 (async utility model) runs only when uncompacted pruned tokens still exceed threshold (`45,000` default) and
 *   `compactionModel !== 'off'`, falling back gracefully to Stage 1 deterministic checkpointing if offline.
 * - Stage 2 is an internal utility call, not a chat route: it is unaffected by the removal of the `direct` /
 *   `openrouter` chat route. Keys come only from the shared in-memory `ProviderKeyStore` (the same store
 *   `provider.key` frames and the legacy v1 key frame write); with no usable local endpoint or key it uses the
 *   deterministic Stage 1 checkpoint. `createOpenRouterAdapter` is kept solely for this call.
 * - Never mutates or deletes rows in the append-only `event_log`.
 * @consumers `DurableChatService`, `ContextService`, `HandoffCompiler`, `context-handoff.test.ts`
 */
export class BackgroundCompactor {
  private readonly inFlight = new Set<string>();
  private readonly snapshotBuilder = new SemanticSnapshotBuilder();

  constructor(private readonly options: BackgroundCompactorOptions) {}

  async maybeCompact(
    threadId: string,
    measurement?: CompactionMeasurement,
  ): Promise<CompactionOutcome> {
    if (this.inFlight.has(threadId)) {
      return {
        compacted: false,
        stage: 'none',
        checkpointId: null,
        summaryTokens: 0,
        sourceTokens: 0,
        reason: 'already_compacting',
      };
    }

    const settings = await this.options.worker.contextOp<ContextSettings>('getContextSettings');
    const threshold =
      measurement?.contextWindow && settings.autoCompactThreshold !== undefined
        ? Math.floor(measurement.contextWindow * settings.autoCompactThreshold)
        : settings.compactionThresholdTokens !== DEFAULT_STAGE2_THRESHOLD_TOKENS
          ? settings.compactionThresholdTokens
          : measurement?.contextWindow
            ? Math.floor(measurement.contextWindow * 0.8)
            : settings.compactionThresholdTokens;

    const cacheSensitive = measurement ? isCacheSensitiveModel(measurement) : false;
    const ceiling =
      measurement?.contextCeilingTokens ??
      (measurement?.contextWindow
        ? Math.floor(measurement.contextWindow * (settings.autoCompactThreshold ?? 0.8))
        : threshold);

    if (cacheSensitive && measurement && measurement.contextTokens < ceiling) {
      return {
        compacted: false,
        stage: 'none',
        checkpointId: null,
        summaryTokens: 0,
        sourceTokens: measurement.contextTokens,
        deferredForCache: true,
        reason: 'deferred_cache_sensitive',
      };
    }

    if (measurement && measurement.contextTokens < threshold) {
      return {
        compacted: false,
        stage: 'none',
        checkpointId: null,
        summaryTokens: 0,
        sourceTokens: measurement.contextTokens,
        reason: 'below_threshold',
      };
    }
    const [rows, latest] = await Promise.all([
      this.options.readThreadRows(threadId),
      this.options.worker.contextOp<CompactionCheckpointRecord | null>(
        'getLatestCompactionCheckpoint',
        { threadId },
      ),
    ]);
    const contextTokens =
      measurement?.contextTokens ??
      this.options.handoffCompiler.computeUncompactedTokens(rows, latest);
    if (contextTokens < threshold) {
      return {
        compacted: false,
        stage: 'none',
        checkpointId: null,
        summaryTokens: 0,
        sourceTokens: contextTokens,
        reason: 'below_threshold',
      };
    }

    return this.runCompaction(
      threadId,
      settings,
      rows,
      latest,
      settings.compactionModel !== 'off',
      false,
      contextTokens,
    );
  }

  async compactNow(threadId: string): Promise<CompactionOutcome> {
    if (this.inFlight.has(threadId)) {
      return {
        compacted: false,
        stage: 'none',
        checkpointId: null,
        summaryTokens: 0,
        sourceTokens: 0,
        reason: 'already_compacting',
      };
    }
    const settings = await this.options.worker.contextOp<ContextSettings>('getContextSettings');
    const rows = await this.options.readThreadRows(threadId);
    const latest = await this.options.worker.contextOp<CompactionCheckpointRecord | null>(
      'getLatestCompactionCheckpoint',
      { threadId },
    );
    return this.runCompaction(
      threadId,
      settings,
      rows,
      latest,
      settings.compactionModel !== 'off',
      true,
    );
  }

  private async runCompaction(
    threadId: string,
    settings: ContextSettings,
    rows: readonly HandoffSourceRow[],
    latest: CompactionCheckpointRecord | null,
    useUtilityModel: boolean,
    forceUtilityIfConfigured = false,
    threadContextTokens?: number,
  ): Promise<CompactionOutcome> {
    if (this.inFlight.has(threadId)) {
      return {
        compacted: false,
        stage: 'none',
        checkpointId: null,
        summaryTokens: 0,
        sourceTokens: 0,
        reason: 'already_compacting',
      };
    }
    this.inFlight.add(threadId);
    try {
      const turnIds = groupTurnIds(rows);
      const keepRecent = DEFAULT_KEEP_RECENT_TURNS;
      if (turnIds.length <= keepRecent) {
        return {
          compacted: false,
          stage: 'none',
          checkpointId: null,
          summaryTokens: 0,
          sourceTokens: 0,
          reason: 'too_few_turns',
        };
      }
      const cutoffTurnId = turnIds[turnIds.length - keepRecent - 1] ?? '';
      if (!cutoffTurnId || latest?.upToTurnId === cutoffTurnId) {
        return {
          compacted: false,
          stage: 'none',
          checkpointId: null,
          summaryTokens: 0,
          sourceTokens: 0,
          reason: 'already_up_to_date',
        };
      }

      const checkpointIdx = latest?.upToTurnId ? turnIds.indexOf(latest.upToTurnId) : -1;
      const targetTurnIds = new Set(turnIds.slice(checkpointIdx + 1, turnIds.length - keepRecent));
      const targetRows = rows.filter((r) => r.turnId && targetTurnIds.has(r.turnId));
      const cutoffEventSeq = targetRows.reduce<number | null>((max, row) => {
        // Late updates on old turns do not extend the checkpoint's event watermark.
        if (
          row.turnId !== cutoffTurnId ||
          (row.kind !== 'turn.started' && row.kind !== 'turn.ended')
        ) {
          return max;
        }
        const parsed = Number(row.seq);
        if (!Number.isSafeInteger(parsed)) return max;
        return max === null || parsed > max ? parsed : max;
      }, null);

      const pins = await this.options.worker.contextOp<ContextPin[]>('listContextPins', {
        threadId,
      });

      // Stage 1: Zero-LLM deterministic pruning strictly over WHERE is_pinned = 0 rows.
      const rawItems = buildReplayItemsFromRows(targetRows);
      const rawTranscript = rawItems.map((i) => `[${i.kind}/${i.role}] ${i.text}`).join('\n');
      const sourceTokens = this.options.tokenCounter.countTokens(rawTranscript);

      const stage1 = pruneHistoryDeterministic({
        rows: targetRows,
        pins,
        tokenCounter: this.options.tokenCounter,
        keepRecentTurns: 0,
      });

      const [worktreeRoot, checklistItems, taskProgressRuns] = await Promise.all([
        this.options.getWorktreeRoot(threadId),
        this.options.readChecklist?.(threadId, rows),
        this.options.readTaskProgressRuns?.(threadId, rows),
      ]);

      const snap = await this.snapshotBuilder.build({
        threadId,
        turnId: cutoffTurnId,
        pins,
        toolReferences: stage1.toolReferences,
        rows: targetRows,
        checklistItems,
        taskProgressRuns,
        worktreeRoot,
        astLedger: this.options.astLedger,
        latestCheckpoint: latest,
        localCache: this.options.localCache,
        tokenCounter: this.options.tokenCounter,
        targetFamily: 'openai',
        maxTokens: 1_500,
      });

      const pinnedVerbatimSection =
        stage1.preservedPinnedItems.length > 0
          ? `### Pinned Plan & Decisions (Verbatim)\n${stage1.preservedPinnedItems
              .map((item) => `- [${item.pinKind ?? 'plan'} event_id=${item.seq}] ${item.text}`)
              .join('\n')}`
          : '';

      let summaryMd: string | null = null;
      let modelUsed: string | null = null;
      let stage: 'stage1' | 'stage2' = 'stage1';

      // Stage 2: Async utility-model checkpointing only when post-Stage-1 context tokens still
      // reach the compaction threshold (45,000 default) and compactionModel !== 'off'.
      const stage2Threshold = settings.compactionThresholdTokens ?? DEFAULT_STAGE2_THRESHOLD_TOKENS;
      const tokensSavedByStage1 = Math.max(0, sourceTokens - stage1.prunedTokens);
      const postStage1Tokens =
        threadContextTokens !== undefined
          ? Math.max(0, threadContextTokens - tokensSavedByStage1)
          : stage1.unpinnedPrunedTokens;
      const shouldRunStage2 =
        useUtilityModel &&
        (forceUtilityIfConfigured ||
          (stage1.unpinnedPrunedTokens > 0 && postStage1Tokens >= stage2Threshold));

      const resolved = shouldRunStage2 ? await this.resolveUtilityTarget(settings) : null;
      if (resolved) {
        try {
          // Strictly filter WHERE is_pinned = 0 for Stage 2 LLM summarization; pinned items stay verbatim.
          const unpinnedStage1Lines = stage1.items
            .filter(
              (item) =>
                item.isPinned !== true &&
                item.kind !== 'plan' &&
                item.kind !== 'checklist' &&
                !pins.some((p) => p.target === item.itemId),
            )
            .map((item) => item.text)
            .join('\n');
          if (unpinnedStage1Lines.trim().length > 0) {
            const llmSummary = await this.callUtilityModel(
              resolved,
              unpinnedStage1Lines,
              latest?.summaryMd ?? null,
            );
            summaryMd = [llmSummary, pinnedVerbatimSection].filter(Boolean).join('\n\n');
            modelUsed = `${resolved.providerId}:${resolved.modelId}`;
            stage = 'stage2';
          }
        } catch {
          // Graceful fallback to Stage 1 deterministic checkpoint when offline or utility call fails.
          summaryMd = null;
        }
      }

      if (!summaryMd) {
        summaryMd =
          [snap.markdown, pinnedVerbatimSection].filter(Boolean).join('\n\n') ||
          'Deterministic checkpoint created (no prior turns).';
        modelUsed = 'deterministic-snapshot';
        stage = 'stage1';
      }

      const summaryTokens = this.options.tokenCounter.countTokens(summaryMd);
      const checkpointId = `chk-${randomUUID()}`;
      await this.options.worker.contextOp('saveCompactionCheckpoint', {
        id: checkpointId,
        threadId,
        upToTurnId: cutoffTurnId,
        upToEventId: cutoffEventSeq,
        summaryMd,
        tokenCount: summaryTokens,
        sourceTokens,
        modelUsed,
        snapshot: snap.snapshot,
      });

      this.options.onCompactionCut?.(threadId);

      await this.options.onCompacted?.(threadId, cutoffTurnId, sourceTokens, {
        system: 0,
        pinned: this.options.tokenCounter.countTokens(
          [pins.length ? JSON.stringify(pins) : '', pinnedVerbatimSection]
            .filter(Boolean)
            .join('\n'),
        ),
        tools: this.options.tokenCounter.countTokens(stage1.toolReferences.join('\n')),
        history: summaryTokens,
      });

      const saved = Math.max(0, sourceTokens - summaryTokens);
      if (saved > 0) {
        await this.options.localCache.recordSavings({
          key: `compact:${threadId}:${checkpointId}`,
          namespace: 'compaction',
          tokensSaved: saved,
          metadata: { checkpointId, stage, modelUsed, sourceTokens, summaryTokens },
          ttlMs: 30 * 24 * 60 * 60 * 1000,
        });
      }

      return {
        compacted: true,
        stage,
        checkpointId,
        summaryTokens,
        sourceTokens,
        prunedTokens: stage1.prunedTokens,
        prunedToolCount: stage1.prunedToolCount,
      };
    } finally {
      this.inFlight.delete(threadId);
    }
  }

  /**
   * Resolves a local loopback or API-key utility model for Stage 2 (independent of provider harness
   * bindings, since this never runs a chat turn). Keys are read from the shared `ProviderKeyStore`;
   * `null` selects the deterministic Stage 1 fallback.
   * Never touches subscription vendor CLI binaries or credentials.
   */
  private async resolveUtilityTarget(settings: ContextSettings): Promise<{
    readonly providerId: string;
    readonly endpoint: string;
    readonly modelId: string;
    readonly apiKey: string;
    readonly keyOptional: boolean;
    readonly verbatimModel: boolean;
  } | null> {
    if (settings.compactionModel === 'off') return null;
    const providers = await this.options.worker.providerOp<ProviderRecord[]>('listProviders');

    if (typeof settings.compactionModel === 'object') {
      const { providerId, modelId } = settings.compactionModel;
      const provider = providers.find((p) => p.providerId === providerId && p.enabled);
      if (!provider) return null;
      if (provider.apiStyle !== 'openai') return null;
      const keyOptional = isLocalEndpoint(provider.baseUrl);
      const apiKey = this.options.keyStore.get(providerId) ?? '';
      if (!apiKey && !keyOptional) return null;
      return {
        providerId,
        endpoint: chatCompletionsUrl(provider.baseUrl),
        modelId,
        apiKey,
        keyOptional,
        verbatimModel: provider.kind === 'custom',
      };
    }

    // 'auto': prefer local loopback Ollama/OpenAI-compatible first, then OpenRouter/custom with key.
    const localProvider = providers.find(
      (p) => p.enabled && p.apiStyle === 'openai' && isLocalEndpoint(p.baseUrl),
    );
    if (localProvider && localProvider.models.length > 0) {
      return {
        providerId: localProvider.providerId,
        endpoint: chatCompletionsUrl(localProvider.baseUrl),
        modelId: localProvider.models[0]?.modelId ?? 'llama3.2',
        apiKey: this.options.keyStore.get(localProvider.providerId) ?? '',
        keyOptional: true,
        verbatimModel: localProvider.kind === 'custom',
      };
    }

    const openRouterEnabled = providers.some((p) => p.providerId === 'openrouter' && p.enabled);
    const openRouterKey = openRouterEnabled ? this.options.keyStore.get('openrouter') : undefined;
    if (openRouterKey) {
      return {
        providerId: 'openrouter',
        endpoint: 'https://openrouter.ai/api/v1/chat/completions',
        modelId: AUTO_PREFERRED_MODELS[0],
        apiKey: openRouterKey,
        keyOptional: false,
        verbatimModel: false,
      };
    }

    const customWithKey = providers.find(
      (p) =>
        p.enabled &&
        p.kind === 'custom' &&
        p.apiStyle === 'openai' &&
        p.models.length > 0 &&
        this.options.keyStore.has(p.providerId),
    );
    if (customWithKey) {
      return {
        providerId: customWithKey.providerId,
        endpoint: chatCompletionsUrl(customWithKey.baseUrl),
        modelId: customWithKey.models[0]?.modelId ?? '',
        apiKey: this.options.keyStore.get(customWithKey.providerId) ?? '',
        keyOptional: false,
        verbatimModel: true,
      };
    }

    return null;
  }

  private async callUtilityModel(
    target: {
      readonly endpoint: string;
      readonly modelId: string;
      readonly apiKey: string;
      readonly keyOptional: boolean;
      readonly verbatimModel: boolean;
    },
    transcript: string,
    priorSummary: string | null,
  ): Promise<string> {
    const adapter = createOpenRouterAdapter({
      apiKey: target.apiKey,
      fetchImpl:
        this.options.fetchImpl ??
        (async (url, init) => {
          const res = await fetch(url, init as RequestInit);
          return {
            ok: res.ok,
            status: res.status,
            headers: Object.fromEntries(res.headers.entries()),
            body: res.body,
          };
        }),
      endpoint: target.endpoint,
      model: target.modelId,
      verbatimModel: target.verbatimModel,
      keyOptional: target.keyOptional,
      timeoutMs: 25_000,
    });

    const promptBody = [
      priorSummary ? `Previous checkpoint:\n${priorSummary}` : '',
      `Turns to compact:\n${transcript.slice(0, 24_000)}`,
    ]
      .filter(Boolean)
      .join('\n\n');

    let out = '';
    for await (const ev of adapter.start(
      { turnId: `cmp-${randomUUID()}`, prompt: promptBody },
      { mode: 'plan', instructions: COMPACTION_PROMPT, maxTokens: 1_200 },
    )) {
      if (ev.kind === 'text') {
        out += ev.text;
      }
    }
    const settled = await adapter.settle();
    if (settled.outcome !== 'completed' || !out.trim()) {
      throw new Error('compaction_failed');
    }
    return out.trim();
  }
}
