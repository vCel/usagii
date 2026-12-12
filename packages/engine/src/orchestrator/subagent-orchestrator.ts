import { randomUUID } from 'node:crypto';
import {
  type ApprovalMode,
  DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
  inferSubagentRoleKind,
  isSubagentInheritHarnessId,
  type SandboxPolicy,
  SUBAGENT_MAX_SWARM_CONCURRENCY,
  SUBAGENT_MIN_SWARM_CONCURRENCY,
  type SubagentAdvanceStepInput,
  type SubagentExecutionMode,
  type SubagentModelRef,
  type SubagentModelTier,
  type SubagentOrchestrationSettings,
  type SubagentProfile,
  type SubagentRoleKind,
  type SubagentRunState,
  type SubagentToolPolicy,
} from '@usagii/shared';
import { TokenCounter } from '../context/tokenizer';
import type { SubagentStoreLike } from '../db/subagent-store';
import { assembleStaticSystemPrefix, compileGenUiCatalogBundle } from '../genui/catalog-compiler';
import { AgentHookRunner, type HookCommandExecutor } from './agent-hook-runner';
import {
  ADVANCE_STEP_TOOL_DEFINITION,
  STEP_TRACKER_BATCH_MS,
  StepTracker,
  type StepTrackerTimers,
} from './step-tracker';
import { isGenUiOrUserPromptTool, isSubagentSpawningTool } from './tool-aliases';

export const SUBAGENT_MAX_DEPTH = 1;
export const SUBAGENT_MAX_PARALLEL = 4;
export const SUBAGENT_MAX_RETURN_CHARS = 1200;
export const SUBAGENT_MAX_RETURN_TOKENS = 300;
export const SUBAGENT_ABORT_DEADLINE_MS = 250;
export const SUBAGENT_WORKTREE_CLEANUP_TIMEOUT_MS = 15_000;

/**
 * Instruction appended to every subagent turn forbidding GenUI generation and direct user prompts,
 * directing the child worker to escalate any required user input back to the parent agent.
 */
export const SUBAGENT_NO_GENUI_GUARDRAIL =
  'Subagent rule: Never emit Generative UI blocks (```openui or ```spec) or prompt the user directly. If you need user input, clarification, or a decision to proceed, return the question clearly to the parent agent so it can ask the user.';

/** Tool names a child may never get: spawning tools (`maxDepth = 1`) and GenUI / user-prompt tools. */
const isBlockedChildTool = (name: string): boolean =>
  isSubagentSpawningTool(name) || isGenUiOrUserPromptTool(name);

/**
 * Strips any ` ```openui `, ` ```openui-lang `, or ` ```spec ` fenced blocks (backtick or tilde
 * fences of length >= 3) from subagent output while preserving ordinary prose and normal code
 * fences (e.g. ` ```ts ` or 4-backtick outer code blocks containing 3-backtick examples).
 */
export function stripGenUiBlocksFromSubagentOutput(text: string): string {
  if (!text.includes('```') && !text.includes('~~~')) return text;
  const lines = text.split('\n');
  const out: string[] = [];
  let mode: 'prose' | 'code' | 'genui' = 'prose';
  let fenceChar: '`' | '~' = '`';
  let fenceLen = 3;
  let strippedAny = false;
  for (const rawLine of lines) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (mode === 'prose') {
      const openMatch = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
      if (openMatch?.[1]) {
        const marker = openMatch[1];
        const info = (openMatch[2] ?? '').trim();
        fenceChar = marker[0] as '`' | '~';
        fenceLen = marker.length;
        if (/^(?:openui|openui-lang|spec)$/.test(info)) {
          mode = 'genui';
          strippedAny = true;
          continue;
        }
        mode = 'code';
      }
      out.push(rawLine);
    } else {
      const closeMatch = /^\s*(`{3,}|~{3,})\s*$/.exec(line);
      const isMatchingClose =
        closeMatch?.[1] !== undefined &&
        closeMatch[1][0] === fenceChar &&
        closeMatch[1].length >= fenceLen;
      if (mode === 'code') {
        if (isMatchingClose) mode = 'prose';
        out.push(rawLine);
      } else if (isMatchingClose) {
        mode = 'prose';
      }
    }
  }
  if (!strippedAny) return text;
  // Collapse 3+ blank lines only in prose; never alter blank lines inside code fences.
  const collapsed: string[] = [];
  let inCode = false;
  let blankRun = 0;
  for (const rawLine of out) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (!inCode) {
      const openMatch = /^\s*(`{3,}|~{3,})/.exec(line);
      if (openMatch?.[1]) {
        inCode = true;
        fenceChar = openMatch[1][0] as '`' | '~';
        fenceLen = openMatch[1].length;
        blankRun = 0;
        collapsed.push(rawLine);
        continue;
      }
      if (line.trim().length === 0) {
        blankRun += 1;
        if (blankRun > 1) continue;
      } else {
        blankRun = 0;
      }
      collapsed.push(rawLine);
    } else {
      const closeMatch = /^\s*(`{3,}|~{3,})\s*$/.exec(line);
      if (
        closeMatch?.[1] !== undefined &&
        closeMatch[1][0] === fenceChar &&
        closeMatch[1].length >= fenceLen
      ) {
        inCode = false;
      }
      collapsed.push(rawLine);
    }
  }
  return collapsed.join('\n');
}

export const DEFAULT_LIGHTWEIGHT_MODEL_BY_PROVIDER: Readonly<Record<string, string>> = {
  openrouter: 'google/gemini-2.5-flash',
  anthropic: 'claude-haiku-4-5',
  openai: 'gpt-4.1-mini',
  google: 'gemini-2.5-flash',
  acp: 'flash',
};

export interface SubagentRoutingOptions {
  readonly flagshipModelId?: string;
  readonly lightweightModelId?: string;
  readonly overrideModelId?: string;
}

export interface ResolvedSubagentRoute {
  readonly roleKind: SubagentRoleKind;
  readonly modelTier: SubagentModelTier;
  readonly modelId: string;
  readonly sandboxPolicy: SandboxPolicy;
  readonly approvalMode: ApprovalMode;
  readonly executionMode: SubagentExecutionMode;
  readonly toolPolicies: Readonly<Record<string, SubagentToolPolicy>>;
  readonly staticPrefixText: string;
  readonly staticPrefixSha256: string;
}

/**
 * Drops recursive subagent spawning tools (`spawn_subagent`, `Task`, …) from a child's tool rules
 * (`maxDepth = 1`): a rule can never re-enable them, and the hook runner refuses them regardless.
 * Keys are trimmed; the first rule for a trimmed name wins.
 */
export function sanitizeSubagentToolPolicies(
  toolPolicies: Readonly<Record<string, SubagentToolPolicy>> | undefined,
): Readonly<Record<string, SubagentToolPolicy>> {
  const out: Record<string, SubagentToolPolicy> = {};
  for (const [raw, policy] of Object.entries(toolPolicies ?? {})) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (isBlockedChildTool(trimmed.toLowerCase())) continue;
    if (Object.hasOwn(out, trimmed)) continue;
    out[trimmed] = policy;
  }
  return Object.freeze(out);
}

/**
 * @primitive subagentModelCandidates
 * @invariants The ordered models a run may launch on: the profile's own harness/model/effort
 * (`primary: true`), then each `fallbackModels` entry (effort defaults to the profile's), with
 * duplicates of an earlier harness + model dropped. Pure; launchability is checked by the caller.
 * @consumers `DurableChatService.runSubagentForParent`, `packages/engine/test/subagents.test.ts`
 */
export function subagentModelCandidates(
  profile: SubagentProfile,
): Array<SubagentModelRef & { readonly primary: boolean }> {
  const all = [
    {
      harnessId: profile.harnessId,
      providerId: profile.providerId,
      modelId: profile.modelId,
      reasoningEffort: profile.reasoningEffort,
      primary: true,
    },
    ...(profile.fallbackModels ?? []).map((ref) => ({
      ...ref,
      reasoningEffort: ref.reasoningEffort ?? profile.reasoningEffort,
      primary: false,
    })),
  ];
  const seen = new Set<string>();
  return all.filter((ref) => {
    // Inherit (and legacy direct-api) candidates always run on the parent harness with modelId: null.
    const key = isSubagentInheritHarnessId(ref.harnessId)
      ? 'inherit'
      : `${ref.harnessId}\u0000${ref.modelId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * @primitive composeSubagentPrompt
 * @invariants Child prompt = the profile's role instructions (e.g. an imported
 * `.usagii/agents/*.md` body), a `---` separator and `Task:` + the task; just the task when the
 * profile has no (or blank) instructions. Pure.
 * @consumers `DurableChatService.runSubagentForParent`, `packages/engine/test/subagents.test.ts`
 */
export function composeSubagentPrompt(instructions: string | undefined, task: string): string {
  const role = instructions?.trim() ?? '';
  return role === '' ? task : `${role}\n\n---\n\nTask:\n${task}`;
}

/** Resolves the default tier for a subagent role (`explore`/`verify` -> `lightweight`, `implement`/`review` -> `flagship`). */
export function resolveSubagentModelTier(roleKind: SubagentRoleKind): SubagentModelTier {
  return roleKind === 'explore' || roleKind === 'verify' ? 'lightweight' : 'flagship';
}

function sha256Hex(value: string): string {
  return new Bun.CryptoHasher('sha256').update(value).digest('hex');
}

/**
 * Resolves two-tier model routing, sanitized tool allowlist, execution mode (in-process fast path
 * for read-only API `explore` workers), and canonical static prefix bytes (`AGENTS.md` + `SKILL.md`)
 * so lightweight and flagship subagents share an identical cacheable instruction prefix.
 */
export function resolveSubagentRoute(
  profile: SubagentProfile,
  staticInstructions: string,
  options: SubagentRoutingOptions = {},
): ResolvedSubagentRoute {
  const roleKind = inferSubagentRoleKind(profile);
  const modelTier = profile.modelTier ?? resolveSubagentModelTier(roleKind);
  const profileModelId = profile.modelId.trim();
  const lightweightDefault =
    options.lightweightModelId ??
    (profileModelId.length > 0 ? profileModelId : undefined) ??
    DEFAULT_LIGHTWEIGHT_MODEL_BY_PROVIDER[profile.providerId] ??
    profile.modelId;
  const flagshipDefault = options.flagshipModelId ?? profile.modelId;

  const modelId =
    options.overrideModelId ?? (modelTier === 'lightweight' ? lightweightDefault : flagshipDefault);

  const sandboxPolicy: SandboxPolicy =
    profile.sandboxPolicy ??
    (roleKind === 'explore' ||
    roleKind === 'verify' ||
    roleKind === 'review' ||
    profile.workspaceMode === 'read_only'
      ? 'read-only'
      : 'workspace');
  const approvalMode: ApprovalMode =
    profile.approvalMode ?? (sandboxPolicy === 'read-only' ? 'auto' : 'on-request');

  const executionMode: SubagentExecutionMode =
    roleKind === 'explore' && sandboxPolicy === 'read-only' ? 'in_process' : 'acp_subprocess';

  const toolPolicies = sanitizeSubagentToolPolicies(profile.toolPolicies);
  const bundle = compileGenUiCatalogBundle('markdown-only', 'text-only');
  const staticPrefixText = assembleStaticSystemPrefix([staticInstructions], bundle);
  const staticPrefixSha256 = sha256Hex(staticPrefixText);

  return {
    roleKind,
    modelTier,
    modelId,
    sandboxPolicy,
    approvalMode,
    executionMode,
    toolPolicies,
    staticPrefixText,
    staticPrefixSha256,
  };
}

export type SubagentOrchestratorErrorCode =
  | 'max_depth_exceeded'
  | 'max_parallel_exceeded'
  | 'file_claim_conflict'
  | 'write_guard_required'
  | 'aborted_during_setup';

/** Refused spawn: too deep, too many parallel runs, a claim conflict, or an unguarded write worker. */
export class SubagentOrchestratorError extends Error {
  readonly code: SubagentOrchestratorErrorCode;

  constructor(code: SubagentOrchestratorErrorCode, message: string = code) {
    super(message);
    this.name = 'SubagentOrchestratorError';
    this.code = code;
  }
}

/** A planned-but-not-yet-tracked run holds its parallel slot for at most this long. */
export const SUBAGENT_RESERVATION_TTL_MS = 120_000;
/** Terminal (completed/failed/cancelled) runs kept for `listRuns`; older ones are evicted. */
export const SUBAGENT_MAX_RETAINED_TERMINAL_RUNS = 64;

function isActiveStatus(status: SubagentRunState['status']): boolean {
  return status === 'pending' || status === 'running';
}

export interface SubagentWorkerContext {
  readonly runId: string;
  readonly route: ResolvedSubagentRoute;
  readonly profile: SubagentProfile;
  readonly parentThreadId: string;
  readonly parentTurnId: string;
  readonly task: string;
  readonly worktreePath?: string;
  readonly claimedFiles: readonly string[];
  readonly signal: AbortSignal;
  readonly tracker: StepTracker;
  readonly advanceStepTool: typeof ADVANCE_STEP_TOOL_DEFINITION;
  /**
   * Deterministic hook enforcement for this run: call `hooks.beforeToolCall` before letting the
   * child run a tool (refuse when `allowed` is false) and `hooks.recordFileMutation` for files it
   * changed. Queued mutations are checked by `advanceStep` and again before the run completes.
   */
  readonly hooks: AgentHookRunner;
  /**
   * Hook-gated step advance: runs `onFileMutated` rules for queued files first and only marks the
   * step done when they pass (otherwise the step stays open and the failures are returned).
   */
  readonly advanceStep: (
    input?: SubagentAdvanceStepInput,
  ) => Promise<{ readonly ok: boolean; readonly failures: readonly string[] }>;
}

export interface ExecuteSubagentInput {
  readonly runId?: string;
  readonly profile: SubagentProfile;
  readonly task: string;
  readonly stepLabels: readonly string[];
  readonly staticInstructions: string;
  readonly parentThreadId: string;
  readonly parentTurnId: string;
  readonly depth?: number;
  readonly routing?: SubagentRoutingOptions;
  /** A slot already reserved with `planRun`; when set, `executeRun` uses it instead of reserving another. */
  readonly reservationId?: string;
  /** Files a write worker will edit; required for any non-`read-only` sandbox (SQLite `subagent_file_claims`). */
  readonly claimFilePaths?: readonly string[];
  /** Optional isolated worktree lifecycle hooks for `workspaceMode === 'worktree'` write workers. */
  readonly prepareWorktree?: (runId: string) => Promise<string>;
  readonly cleanupWorktree?: (worktreePath: string) => Promise<void>;
  /** Worker executor invoked in-process (explore fast path) or over an ACP subprocess handle. */
  readonly worker: (ctx: SubagentWorkerContext) => Promise<string>;
  /** Optional imperative teardown callback invoked on abort (e.g. process-tree kill). */
  readonly onAbortTeardown?: () => Promise<void> | void;
  /** Directory hook commands run in when the run has no worktree (else the worktree); default `process.cwd()`. */
  readonly hookCwd?: string;
}

export interface SubagentExecutionResult {
  readonly state: SubagentRunState;
  readonly route: ResolvedSubagentRoute;
  readonly spawnLatencyMs: number;
  readonly returnTokens: number;
}

export interface SubagentOrchestratorOptions {
  readonly now?: () => number;
  readonly store?: SubagentStoreLike;
  readonly tokenCounter?: TokenCounter;
  /** Concurrent active run cap, clamped to `1..SUBAGENT_MAX_PARALLEL` (default `4`). */
  readonly maxConcurrency?: number;
  readonly batchIntervalMs?: number;
  readonly timers?: StepTrackerTimers;
  readonly onSubagentUpdate?: (state: SubagentRunState) => void;
  /** Terminal SQLite flush failed; the run result is still returned to the caller. */
  readonly onPersistError?: (error: unknown, state: SubagentRunState) => void;
  /** Drop claims left by a previous process at construction (default `true` when a store is given). */
  readonly releaseOrphanedClaims?: boolean;
  /** Runs profile hook commands (default: the platform shell); tests inject a fake. */
  readonly hookExecutor?: HookCommandExecutor;
}

interface ActiveExecutionHandle {
  readonly runId: string;
  readonly controller: AbortController;
  readonly tracker: StepTracker;
  readonly onAbortTeardown?: () => Promise<void> | void;
  worktreePath?: string;
  cleanupWorktree?: (worktreePath: string) => Promise<void>;
}

/** Clamps a concurrency cap to `SUBAGENT_MIN_SWARM_CONCURRENCY..min(SUBAGENT_MAX_SWARM_CONCURRENCY, SUBAGENT_MAX_PARALLEL)`. */
function clampConcurrency(value: number): number {
  const upper = Math.min(SUBAGENT_MAX_SWARM_CONCURRENCY, SUBAGENT_MAX_PARALLEL);
  if (!Number.isFinite(value)) return upper;
  return Math.max(SUBAGENT_MIN_SWARM_CONCURRENCY, Math.min(upper, Math.trunc(value)));
}

/** Resolves when `work` settles or after `ms`, whichever comes first, and always clears the timer. */
async function settleWithin(work: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  try {
    await Promise.race([
      work.then(
        () => undefined,
        () => undefined,
      ),
      deadline,
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Logs a failed claim release with its context and run id only (never file paths or contents). */
function logClaimReleaseFailure(context: string, runId: string | undefined, error: unknown): void {
  const reason = error instanceof Error ? error.message : String(error);
  console.error(
    `[subagent-orchestrator] file-claim release failed (${context}${runId ? `, runId=${runId}` : ''}): ${reason}`,
  );
}

function surrogateSafeSlice(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  let end = Math.max(0, maxChars - 3);
  if (end > 0) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  }
  return `${text.slice(0, end)}...`;
}

/**
 * @primitive SubagentOrchestrator
 * @invariants
 * - Enforces hub-and-spoke flat execution (`SUBAGENT_MAX_DEPTH = 1`), stripping `spawn_subagent` and its aliases (`spawn-subagent`, `mcp__*__spawn_subagent`, `Task`/`Agent`) from every child tool allowlist as defense-in-depth.
 * - Enforces the persisted `maxConcurrency` cap, clamped to `1..SUBAGENT_MAX_PARALLEL` (`4`, also the default). There is no swarm toggle: the parent model decides sequential vs fan-out within the cap. `planRun` reserves a slot (`SUBAGENT_RESERVATION_TTL_MS`); a spawn over the cap is rejected immediately with `max_parallel_exceeded` (never queued); a run releases exactly its own reservation once it is tracked.
 * - Labels read-only `explore` routes `executionMode: 'in_process'` (others `'acp_subprocess'`) and shares identical static `AGENTS.md` + `SKILL.md` prompt-cache prefix bytes (`assembleStaticSystemPrefix` + `staticPrefixSha256`). The orchestrator never launches processes itself: the injected `worker` does, and the wired `DurableChatService` worker runs every role as an ACP subprocess of its profile's harness (direct-API subagents were dropped, #32).
 * - Refuses to start any worker whose sandbox is not `read-only` unless it has a `SubagentStore` and non-empty `claimFilePaths` (claimed transactionally before execution), plus `prepareWorktree` when the profile asks for `worktree` isolation (`write_guard_required`).
 * - Bounds every return envelope to `<= 300` `gpt-tokenizer` tokens and `<= 1200` chars (surrogate-safe) and buffers `1/5 -> 5/5` step updates in memory via `StepTracker` (`16ms` IPC batcher) with one terminal SQLite flush. A failed flush goes to `onPersistError` and never turns a finished run into a failure.
 * - `abortRun` signals, runs teardown within `< 250ms` and marks the run cancelled, but file claims stay held until the worker promise settles, so no other run can claim files a stopping worker may still write.
 * - With a store, construction sweeps claims orphaned by a previous crash (`releaseOrphanedClaims: false` to opt out). Claim-release failures (constructor sweep, setup rollback, post-run release) never throw: they are logged with the `runId` (no file contents) via `console.error`.
 * - Every run gets an `AgentHookRunner` (`SubagentWorkerContext.hooks`): the worker asks `beforeToolCall` before a child tool runs (built-in read-only / `explore` write+shell block, spawning-tool block, allowlist, then `onBeforeToolCall` rules) and records file mutations; `advanceStep` (for workers that report steps; the shipped ACP worker does not) runs `onFileMutated` rules before marking a step done, and the run is only marked `completed` after `completeTurn` (`onFileMutated` for queued files, then `onTurnCompleted`) passes, otherwise it is `failed` with the hook failures as its envelope.
 * - Settings (`getSettings` / `saveSettings` / `startupMaintenance`): `getSettings` returns `DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS` (`enableSubagents: true`, `maxConcurrency: 4`) with `isDefault: true` when nothing was saved; `saveSettings` persists through the store (or keeps an in-memory copy without one) and applies `maxConcurrency` live via `configureConcurrency`; `startupMaintenance` releases orphaned claims, prunes terminal runs older than 30 days (A4) and applies the persisted cap. Once settings were saved (`isDefault: false`), spawn callers must refuse profiles absent from the saved list rather than fall back to built-in defaults. The orchestrator itself does not gate on `enableSubagents`; `DurableChatService` does (per turn, per spawn and per dispatch).
 * @consumers `main.ts` (one shared instance over `createWorkerSubagentStore`, `startupMaintenance` at boot), `DurableChatService` (reads `settings.enableSubagents` per turn to offer the `spawn_subagent` MCP bridge, executes runs via `executeRun`, pushes `subagent.update`, serves `subagents.settings.get` / `subagents.settings.set` via `getSettings` / `saveSettings`), `<SubagentCard />`, `SubagentsSettingsPanel`, `packages/engine/test/subagents.test.ts`. `spawn_subagent` is offered only on non-WSL ACP turns when the persisted `enableSubagents` setting is `true` (or the dev override `USAGII_SUBAGENTS=1` is set).
 */
export class SubagentOrchestrator {
  private readonly activeRuns = new Map<string, SubagentRunState>();
  /** reservationId -> expiry (ms). Insertion-ordered, so the first entry is the oldest. */
  private readonly reservations = new Map<string, number>();
  private readonly executions = new Map<string, ActiveExecutionHandle>();
  private readonly pendingSetup = new Map<
    string,
    {
      readonly controller: AbortController;
      readonly parentThreadId: string;
      readonly parentTurnId: string;
    }
  >();
  private nextReservation = 1;
  private readonly now: () => number;
  private readonly store?: SubagentStoreLike;
  private readonly tokenCounter: TokenCounter;
  private readonly batchIntervalMs: number;
  private readonly timers?: StepTrackerTimers;
  private readonly onSubagentUpdate?: (state: SubagentRunState) => void;
  private readonly updateListeners = new Set<(state: SubagentRunState) => void>();
  private readonly onPersistError?: (error: unknown, state: SubagentRunState) => void;
  private readonly hookExecutor?: HookCommandExecutor;
  private maxConcurrency: number;
  /** Settings saved without a store (in-memory only); `undefined` until the first save. */
  private memorySettings: SubagentOrchestrationSettings | undefined;
  /** Serializes settings writes (`saveSettings` / `updateSettings`) in call order. */
  private settingsWriteChain: Promise<unknown> = Promise.resolve();

  constructor(options: SubagentOrchestratorOptions = {}) {
    this.now = options.now ?? Date.now;
    this.store = options.store;
    this.tokenCounter = options.tokenCounter ?? new TokenCounter();
    this.batchIntervalMs = options.batchIntervalMs ?? STEP_TRACKER_BATCH_MS;
    this.timers = options.timers;
    this.onSubagentUpdate = options.onSubagentUpdate;
    this.onPersistError = options.onPersistError;
    this.hookExecutor = options.hookExecutor;
    // Claims belong to in-process runs; any left in SQLite now were orphaned by a crash or kill.
    if (this.store && options.releaseOrphanedClaims !== false) {
      try {
        const sweep = this.store.releaseAllFileClaims();
        if (sweep && typeof (sweep as Promise<number>).catch === 'function') {
          void (sweep as Promise<number>).catch((error: unknown) => {
            logClaimReleaseFailure('constructor orphan sweep', undefined, error);
          });
        }
      } catch (error) {
        logClaimReleaseFailure('constructor orphan sweep', undefined, error);
      }
    }
    this.maxConcurrency = clampConcurrency(
      options.maxConcurrency ?? DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS.maxConcurrency,
    );
  }

  /** Releases `runId`'s file claims; never throws (sync or async failures are logged). */
  private async releaseClaimsQuietly(runId: string, context: string): Promise<void> {
    if (!this.store) return;
    try {
      await this.store.releaseFileClaims(runId);
    } catch (error) {
      logClaimReleaseFailure(context, runId, error);
    }
  }

  /** Subscribes to live coalesced and terminal `SubagentRunState` emissions (unsubscribe returned). */
  subscribeUpdates(listener: (state: SubagentRunState) => void): () => void {
    this.updateListeners.add(listener);
    return () => {
      this.updateListeners.delete(listener);
    };
  }

  private emitUpdate(state: SubagentRunState): void {
    this.onSubagentUpdate?.(state);
    for (const listener of this.updateListeners) {
      try {
        listener(state);
      } catch {
        // Outbound subscribers must never interrupt worker execution or persistence.
      }
    }
  }

  /** Looks up a persisted subagent profile by id when backed by a store. */
  async getStoredProfile(profileId: string): Promise<SubagentProfile | null> {
    if (!this.store) return null;
    return await this.store.getProfile(profileId);
  }

  /** Updates the `1..4` concurrency cap dynamically (e.g. from Settings); non-finite input is ignored. */
  configureConcurrency(input: { readonly maxConcurrency: number }): void {
    if (Number.isFinite(input.maxConcurrency)) {
      this.maxConcurrency = clampConcurrency(input.maxConcurrency);
    }
  }

  /** Effective concurrent active subagent limit: `maxConcurrency` clamped to `1..SUBAGENT_MAX_PARALLEL`. */
  getEffectiveMaxParallel(): number {
    return clampConcurrency(this.maxConcurrency);
  }

  private pruneReservations(): void {
    const t = this.now();
    for (const [id, expiry] of this.reservations) {
      if (expiry <= t) this.reservations.delete(id);
    }
  }

  private activeCount(): number {
    let n = 0;
    for (const run of this.activeRuns.values()) if (isActiveStatus(run.status)) n += 1;
    return n;
  }

  /**
   * Validates depth (`<= 1`) and the `maxConcurrency` parallelism cap before spawning a subagent run.
   * Planned-but-untracked runs (reservations) count toward the parallel limit.
   */
  assertSpawnAllowed(depth: number): void {
    if (depth > SUBAGENT_MAX_DEPTH) {
      throw new SubagentOrchestratorError(
        'max_depth_exceeded',
        `Subagent depth ${depth} exceeds maxDepth=${SUBAGENT_MAX_DEPTH}`,
      );
    }
    this.pruneReservations();
    const limit = this.getEffectiveMaxParallel();
    const running = this.activeCount() + this.reservations.size;
    if (running >= limit) {
      throw new SubagentOrchestratorError(
        'max_parallel_exceeded',
        `Active subagents (${running}) reached maxParallel=${limit}`,
      );
    }
  }

  /**
   * Plans a subagent run's two-tier route, sanitized allowlist, execution mode, and shared static
   * cache prefix, and reserves a parallel slot so concurrent plans cannot overshoot the limit.
   */
  planRun(input: {
    readonly profile: SubagentProfile;
    readonly staticInstructions: string;
    readonly depth?: number;
    readonly routing?: SubagentRoutingOptions;
  }): ResolvedSubagentRoute & { readonly reservationId: string } {
    this.assertSpawnAllowed(input.depth ?? 1);
    const route = resolveSubagentRoute(input.profile, input.staticInstructions, input.routing);
    const reservationId = `res-${String(this.nextReservation++)}`;
    this.reservations.set(reservationId, this.now() + SUBAGENT_RESERVATION_TTL_MS);
    return { ...route, reservationId };
  }

  /** Frees a slot reserved by `planRun` when the run is abandoned before spawning. */
  releaseReservation(reservationId: string): void {
    this.reservations.delete(reservationId);
  }

  /**
   * Bounds any subagent return payload to BOTH `<= 300` `gpt-tokenizer` tokens and
   * `<= 1200` chars (`SUBAGENT_MAX_RETURN_CHARS`), surrogate-safe.
   */
  formatReturnEnvelope(rawText: string): string {
    let bounded = surrogateSafeSlice(rawText, SUBAGENT_MAX_RETURN_CHARS);
    if (this.tokenCounter.countTokens(bounded) <= SUBAGENT_MAX_RETURN_TOKENS) {
      return bounded;
    }
    let lo = 0;
    let hi = bounded.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      const candidate = surrogateSafeSlice(rawText, mid + 3);
      if (this.tokenCounter.countTokens(candidate) <= SUBAGENT_MAX_RETURN_TOKENS) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    bounded = surrogateSafeSlice(rawText, Math.min(SUBAGENT_MAX_RETURN_CHARS, lo + 3));
    return bounded;
  }

  /**
   * Runs a subagent end-to-end under hub-and-spoke governance:
   * - Strips `spawn_subagent` from child allowlist (`maxDepth = 1`).
   * - Acquires transactional SQLite `subagent_file_claims` advisory locks for write workers.
   * - Runs the injected `worker` (the wired `DurableChatService` worker launches an ACP subprocess for every role; `executionMode` is a route label).
   * - Tracks `1/5 -> 5/5` steps in memory via `StepTracker` (`16ms` coalesced IPC) and flushes once to SQLite on completion.
   * - Truncates return envelope to `<= 300` tokens and always attempts to release file claims after the worker settles (failures are logged, never thrown).
   */
  async executeRun(input: ExecuteSubagentInput): Promise<SubagentExecutionResult> {
    const startMark = performance.now();
    const planned =
      input.reservationId !== undefined
        ? {
            ...resolveSubagentRoute(input.profile, input.staticInstructions, input.routing),
            reservationId: input.reservationId,
          }
        : this.planRun({
            profile: input.profile,
            staticInstructions: input.staticInstructions,
            depth: input.depth ?? 1,
            routing: input.routing,
          });
    const runId = input.runId ?? `sub-${randomUUID()}`;
    const claimPaths = input.claimFilePaths ?? [];
    let claimsAcquired = false;
    let worktreePath: string | undefined;

    // Write workers never run unguarded in the shared tree.
    if (planned.sandboxPolicy !== 'read-only') {
      const missing =
        !this.store || claimPaths.length === 0
          ? 'a SubagentStore and claimFilePaths'
          : input.profile.workspaceMode === 'worktree' && !input.prepareWorktree
            ? 'prepareWorktree for worktree isolation'
            : null;
      if (missing) {
        this.releaseReservation(planned.reservationId);
        throw new SubagentOrchestratorError(
          'write_guard_required',
          `${planned.roleKind} worker with a '${planned.sandboxPolicy}' sandbox needs ${missing}`,
        );
      }
    }

    const controller = new AbortController();
    this.pendingSetup.set(runId, {
      controller,
      parentThreadId: input.parentThreadId,
      parentTurnId: input.parentTurnId,
    });
    try {
      if (claimPaths.length > 0 && this.store) {
        await this.store.acquireFileClaims({
          runId,
          parentThreadId: input.parentThreadId,
          filePaths: claimPaths,
        });
        claimsAcquired = true;
      }

      if (controller.signal.aborted) {
        throw new SubagentOrchestratorError(
          'aborted_during_setup',
          'Subagent run was aborted before launch.',
        );
      }

      if (input.profile.workspaceMode === 'worktree' && input.prepareWorktree) {
        worktreePath = await input.prepareWorktree(runId);
      }

      if (controller.signal.aborted) {
        throw new SubagentOrchestratorError(
          'aborted_during_setup',
          'Subagent run was aborted during worktree setup.',
        );
      }
    } catch (err) {
      if (worktreePath && input.cleanupWorktree) {
        await settleWithin(
          input.cleanupWorktree(worktreePath),
          SUBAGENT_WORKTREE_CLEANUP_TIMEOUT_MS,
        );
      }
      if (claimsAcquired) {
        await this.releaseClaimsQuietly(runId, 'setup rollback');
      }
      this.releaseReservation(planned.reservationId);
      throw err;
    } finally {
      this.pendingSetup.delete(runId);
    }

    let pendingPersist: Promise<void> | undefined;
    const tracker = new StepTracker({
      runId,
      profileId: input.profile.id,
      profileName: input.profile.name,
      roleKind: planned.roleKind,
      parentThreadId: input.parentThreadId,
      parentTurnId: input.parentTurnId,
      executionMode: planned.executionMode,
      stepLabels: input.stepLabels,
      batchIntervalMs: this.batchIntervalMs,
      now: this.now,
      timers: this.timers,
      onEmit: (state) => {
        this.trackRun(state);
        this.emitUpdate(state);
      },
      onFlushTerminal: (finalState) => {
        this.trackRun(finalState);
        if (!this.store) return;
        try {
          const saved = this.store.saveRun(finalState);
          if (saved && typeof (saved as Promise<void>).then === 'function') {
            pendingPersist = (saved as Promise<void>).catch((err) => {
              this.onPersistError?.(err, finalState);
            });
          }
        } catch (err) {
          this.onPersistError?.(err, finalState);
        }
      },
    });

    const handle: ActiveExecutionHandle = {
      runId,
      controller,
      tracker,
      onAbortTeardown: input.onAbortTeardown,
      worktreePath,
      cleanupWorktree: input.cleanupWorktree,
    };
    this.executions.set(runId, handle);
    const initialSnap = tracker.snapshot();
    this.trackRun(initialSnap);
    try {
      this.emitUpdate(initialSnap);
    } catch {
      // Never abort a newly started run due to an initial listener error.
    }
    // The run now counts as active itself; free exactly the slot it reserved.
    this.releaseReservation(planned.reservationId);

    const spawnLatencyMs = performance.now() - startMark;

    const hooks = new AgentHookRunner({
      profile: input.profile,
      cwd: worktreePath ?? input.hookCwd ?? process.cwd(),
      sandboxPolicy: planned.sandboxPolicy,
      signal: controller.signal,
      ...(this.hookExecutor ? { executor: this.hookExecutor } : {}),
    });
    const advanceStep = async (
      stepInput: SubagentAdvanceStepInput = {},
    ): Promise<{ readonly ok: boolean; readonly failures: readonly string[] }> => {
      const outcome = await hooks.flushFileMutations();
      if (!outcome.ok) return { ok: false, failures: outcome.failures };
      tracker.advanceStep(stepInput);
      return { ok: true, failures: [] };
    };

    try {
      const rawOutput = await input.worker({
        runId,
        route: planned,
        profile: {
          ...input.profile,
          toolPolicies: { ...planned.toolPolicies },
        },
        parentThreadId: input.parentThreadId,
        parentTurnId: input.parentTurnId,
        task: input.task,
        worktreePath,
        claimedFiles: claimPaths,
        signal: controller.signal,
        tracker,
        advanceStepTool: ADVANCE_STEP_TOOL_DEFINITION,
        hooks,
        advanceStep,
      });

      if (!controller.signal.aborted) {
        // Hooks gate completion: queued file mutations, then `onTurnCompleted`, before `done`.
        // (Idempotent: a worker that already ran `completeTurn`, e.g. before a worktree merge-back,
        // gets its recorded outcome back without commands running twice.)
        const turn = await hooks.completeTurn();
        if (!controller.signal.aborted && !turn.ok) {
          const failed = tracker.fail(
            this.formatReturnEnvelope(`Hook check failed: ${turn.failures.join('; ')}`),
          );
          return {
            state: failed,
            route: planned,
            spawnLatencyMs,
            returnTokens: failed.returnEnvelope
              ? this.tokenCounter.countTokens(failed.returnEnvelope)
              : 0,
          };
        }
      }

      const finalState = controller.signal.aborted
        ? tracker.cancel()
        : tracker.complete(this.formatReturnEnvelope(rawOutput));
      return {
        state: finalState,
        route: planned,
        spawnLatencyMs,
        returnTokens: finalState.returnEnvelope
          ? this.tokenCounter.countTokens(finalState.returnEnvelope)
          : 0,
      };
    } catch (err) {
      if (controller.signal.aborted) {
        const cancelled = tracker.cancel();
        return {
          state: cancelled,
          route: planned,
          spawnLatencyMs,
          returnTokens: 0,
        };
      }
      const message = err instanceof Error ? err.message : String(err);
      const failed = tracker.fail(this.formatReturnEnvelope(message));
      return {
        state: failed,
        route: planned,
        spawnLatencyMs,
        returnTokens: failed.returnEnvelope
          ? this.tokenCounter.countTokens(failed.returnEnvelope)
          : 0,
      };
    } finally {
      this.executions.delete(runId);
      if (pendingPersist) {
        await pendingPersist;
      }
      if (claimsAcquired) {
        await this.releaseClaimsQuietly(runId, 'post-run release');
      }
      if (worktreePath && input.cleanupWorktree) {
        await settleWithin(
          input.cleanupWorktree(worktreePath),
          SUBAGENT_WORKTREE_CLEANUP_TIMEOUT_MS,
        );
      }
      tracker.dispose();
    }
  }

  /**
   * Aborts an active subagent run: signals the worker, runs teardown within `<250ms`, and flushes
   * terminal `'cancelled'` state. File claims are released by `executeRun` only once the worker
   * promise settles, so a worker that is slow to stop cannot race another run on the same files.
   */
  async abortRun(runId: string): Promise<boolean> {
    const setup = this.pendingSetup.get(runId);
    if (setup) {
      setup.controller.abort();
      return true;
    }
    const handle = this.executions.get(runId);
    if (!handle) return false;
    handle.controller.abort();
    if (handle.onAbortTeardown) {
      await settleWithin(
        Promise.resolve().then(() => handle.onAbortTeardown?.()),
        SUBAGENT_ABORT_DEADLINE_MS - 25,
      );
    }
    handle.tracker.cancel();
    return true;
  }

  /** Aborts every active subagent run owned by `(parentThreadId, parentTurnId)`. */
  async abortRunsForTurn(parentThreadId: string, parentTurnId: string): Promise<number> {
    let setupAborted = 0;
    for (const setup of this.pendingSetup.values()) {
      if (setup.parentThreadId === parentThreadId && setup.parentTurnId === parentTurnId) {
        setup.controller.abort();
        setupAborted += 1;
      }
    }
    const ids: string[] = [];
    for (const [runId] of this.executions) {
      const state = this.activeRuns.get(runId);
      if (state?.parentThreadId === parentThreadId && state.parentTurnId === parentTurnId) {
        ids.push(runId);
      }
    }
    const results = await Promise.all(ids.map((id) => this.abortRun(id)));
    return setupAborted + results.filter(Boolean).length;
  }

  /** Aborts every active subagent run concurrently within `<250ms`. */
  async abortAll(): Promise<number> {
    let setupAborted = 0;
    for (const setup of this.pendingSetup.values()) {
      setup.controller.abort();
      setupAborted += 1;
    }
    const ids = [...this.executions.keys()];
    const results = await Promise.all(ids.map((id) => this.abortRun(id)));
    return setupAborted + results.filter(Boolean).length;
  }

  trackRun(state: SubagentRunState): void {
    // Re-insert so Map order reflects recency for terminal-run eviction.
    this.activeRuns.delete(state.runId);
    this.activeRuns.set(state.runId, {
      ...state,
      returnEnvelope:
        state.returnEnvelope !== undefined
          ? this.formatReturnEnvelope(state.returnEnvelope)
          : undefined,
    });
    this.evictTerminalRuns();
  }

  private evictTerminalRuns(): void {
    let terminal = 0;
    for (const run of this.activeRuns.values()) if (!isActiveStatus(run.status)) terminal += 1;
    for (const [runId, run] of this.activeRuns) {
      if (terminal <= SUBAGENT_MAX_RETAINED_TERMINAL_RUNS) break;
      if (!isActiveStatus(run.status)) {
        this.activeRuns.delete(runId);
        terminal -= 1;
      }
    }
  }

  /**
   * Startup maintenance: sweeps orphaned file claims from a prior crash, prunes terminal runs
   * older than `retentionMs` (default 30 days, R5 / A4), and applies the persisted `maxConcurrency` cap (R11).
   * @primitive SubagentOrchestrator.startupMaintenance
   * @invariants Call once at engine boot, before any run starts (it releases every claim). Store
   * errors propagate to the caller (`main.ts` logs and continues). Without a store it returns zeros.
   * @consumers `main.ts`, `packages/engine/test/subagent-worker-store.test.ts`
   */
  async startupMaintenance(retentionMs: number = 30 * 24 * 60 * 60 * 1000): Promise<{
    readonly releasedClaims: number;
    readonly prunedRuns: number;
  }> {
    if (!this.store) return { releasedClaims: 0, prunedRuns: 0 };
    const releasedClaims = await this.store.releaseAllFileClaims();
    const prunedRuns = await this.store.pruneFinishedRuns(retentionMs);
    const loaded = await this.store.getSettings();
    this.configureConcurrency({ maxConcurrency: loaded.settings.maxConcurrency });
    return { releasedClaims, prunedRuns };
  }

  /**
   * Reads persisted subagent settings (`isDefault: true` when SQLite has no saved row yet).
   * @primitive SubagentOrchestrator.getSettings
   * @invariants Read-only; never mutates live concurrency state. Without a store returns a deep copy
   * of the last in-memory `saveSettings` value (`isDefault: false`), or of
   * `DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS` (`enableSubagents: true`) with `isDefault: true`.
   * @consumers `DurableChatService` (`subagents.settings.get`, per-turn `enableSubagents` gate for the
   * `spawn_subagent` bridge, `subagent.spawn` refusal and profile lookup)
   */
  async getSettings(): Promise<{
    readonly settings: SubagentOrchestrationSettings;
    readonly isDefault: boolean;
  }> {
    if (!this.store) {
      const source = this.memorySettings ?? DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS;
      return {
        settings: {
          enableSubagents: source.enableSubagents,
          maxConcurrency: source.maxConcurrency,
          profiles: source.profiles.map((p) => ({
            ...p,
            ...(p.toolPolicies ? { toolPolicies: { ...p.toolPolicies } } : {}),
            ...(p.hooks ? { hooks: p.hooks.map((h) => ({ ...h })) } : {}),
          })),
        },
        isDefault: this.memorySettings === undefined,
      };
    }
    return await this.store.getSettings();
  }

  /**
   * Persists subagent settings to SQLite and applies the concurrency cap live (R11).
   * @primitive SubagentOrchestrator.saveSettings
   * @invariants Applies `maxConcurrency` only from the value the store returned (clamped to
   * `1..4`); a store error propagates and leaves live state unchanged. Without a store it keeps the
   * input in memory only (returned by later `getSettings` calls). `enableSubagents` is read per turn by
   * `DurableChatService`, so a toggle takes effect on the next turn. Queued behind any pending
   * `saveSettings` / `updateSettings` call, so writes land in call order.
   * @consumers `DurableChatService` (`subagents.settings.set`)
   */
  async saveSettings(
    settings: SubagentOrchestrationSettings,
  ): Promise<SubagentOrchestrationSettings> {
    return await this.enqueueSettingsWrite(() => this.writeSettings(settings));
  }

  /**
   * Read-modify-write of the saved settings as one step: `mutate` receives the settings as they
   * are when this write's turn comes, and its result is saved before any later
   * `saveSettings` / `updateSettings` call reads or writes.
   * @primitive SubagentOrchestrator.updateSettings
   * @invariants Writes run one at a time in call order, so a `saveSettings` issued while an update
   * is pending lands after it, and an update queued after a save reads that save's value. A throw
   * from `mutate` (or the store) rejects this call only, writes nothing and never blocks later
   * writes. `getSettings` itself is not queued.
   * @consumers `DurableChatService` (`subagents.repoAgents.import`, so an import never restores a
   * role switch that was turned off while the import was in flight),
   * `packages/engine/test/subagents.test.ts`
   */
  async updateSettings(
    mutate: (current: SubagentOrchestrationSettings) => SubagentOrchestrationSettings,
  ): Promise<SubagentOrchestrationSettings> {
    return await this.enqueueSettingsWrite(async () => {
      const { settings: current } = await this.getSettings();
      return await this.writeSettings(mutate(current));
    });
  }

  private enqueueSettingsWrite<T>(write: () => Promise<T>): Promise<T> {
    const result = this.settingsWriteChain.then(write, write);
    this.settingsWriteChain = result.catch(() => undefined);
    return result;
  }

  private async writeSettings(
    settings: SubagentOrchestrationSettings,
  ): Promise<SubagentOrchestrationSettings> {
    const saved = this.store ? await this.store.saveSettings(settings) : settings;
    if (!this.store) this.memorySettings = saved;
    this.configureConcurrency({ maxConcurrency: saved.maxConcurrency });
    return saved;
  }

  /**
   * Lists runs for `parentThreadId` (optionally narrowed to `parentTurnId`), merging persisted
   * terminal runs from SQLite with any live in-memory runs (in-memory state wins on `runId`).
   */
  async listRunsForThread(
    parentThreadId: string,
    parentTurnId?: string,
  ): Promise<SubagentRunState[]> {
    const byId = new Map<string, SubagentRunState>();
    if (this.store) {
      const stored = await this.store.listRunsByThread(parentThreadId, parentTurnId);
      for (const run of stored) {
        byId.set(run.runId, run);
      }
    }
    for (const run of this.activeRuns.values()) {
      if (run.parentThreadId !== parentThreadId) continue;
      if (parentTurnId && run.parentTurnId !== parentTurnId) continue;
      byId.set(run.runId, run);
    }
    return [...byId.values()].sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0));
  }

  listRuns(): readonly SubagentRunState[] {
    return [...this.activeRuns.values()];
  }
}
