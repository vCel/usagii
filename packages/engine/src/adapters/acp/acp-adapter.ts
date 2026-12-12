import { type ChildProcess, spawn } from 'node:child_process';
import { z } from 'zod';
import type { ApprovalPolicyEngine } from '../../acp/approvals';
import type { AcpDialect } from '../../acp/dialects';
import { extractUsageReport, normalizeSessionUpdate, sanitizeToolText } from '../../acp/normalize';
import type { LaunchResolution } from '../../acp/registry';
import { AcpAgentError, AcpAuthRequiredError, AcpRpcError } from '../../acp/transport/errors';
import { AcpJsonRpcPeer } from '../../acp/transport/json-rpc-peer';
import {
  attachProcessTreeGuard,
  buildWorktreeSpawnSpec,
  killAndReapProcess,
  type ProcessTreeGuard,
} from '../../acp/transport/process-tree';
import {
  resolveContainedPath,
  WorktreeBroker,
  WorktreeBrokerError,
  type WritePreparation,
} from '../../acp/worktree-broker';
import { type ProfileCliHomeOptions, sanitizeChildEnv } from '../../process/env-sanitizer';
import type { ManagedChildHandle, ProcessRunner } from '../../process/process-runner';
import {
  extractAcpToolCallPaths,
  permissionCallFromAcpToolCall,
} from '../../security/permission-rules';
import type { SessionReadHashTracker } from '../../tools/read-hashes';
import type {
  AdapterCapabilities,
  AdapterContract,
  AdapterEvent,
  SettleResult,
  StopStatus,
  TurnInput,
  TurnPolicy,
  UsageReport,
} from '../contract';
import { isThinkingBudgetExhausted, THINKING_EXHAUSTION_NUDGE_PROMPT } from '../thinking-nudge';
import {
  CURSOR_ASK_QUESTION_METHOD,
  formatCursorReply,
  formatGrokReply,
  formatPiReply,
  formatQwenReply,
  GROK_ASK_USER_QUESTION_METHODS,
  GROK_MCP_ELICIT_METHOD,
  type NativeAnswers,
  type NativeQuestion,
  parseCursorAskQuestion,
  parseGrokAskUserQuestion,
  parsePiQuestion,
  parseQwenUserQuestion,
  questionsToElicitation,
  readNativeAnswers,
} from './native-questions';

/**
 * @primitive AcpAdapter
 * @invariants
 * - Locks `initialize` strictly to ACP v1 (`protocolVersion: 1`) and rejects non-v1 server
 *   handshakes (`-32002`) before starting any session.
 * - Opts into stabilized v1 extensions (`systemPrompt` injection on `session/new`/`session/resume`/
 *   `session/load`, `elicitation` via `session/elicit` & `elicitation/create`, and `session/resume`
 *   with `session/load` -> `session/new` fallback).
 * - Advertises `clientCapabilities.elicitation = { form: {} }` only when `onElicitation` is wired
 *   (never `url`). Form elicitations (`elicitation/create`; legacy `session/elicit`) go to
 *   `onElicitation` first: that is the native ask-user path for Claude Code, OpenCode, Codex,
 *   oh-my-pi and Goose (premade Choice/Form cards); a `null` result, `mode: 'url'`, or no handler
 *   keeps the built-in behaviour (schema/url => `cancel`, field-less => approval). Harness-gated
 *   non-standard question paths (`native-questions.ts`) synthesize the same form elicitation:
 *   `cursor-agent` `cursor/ask_question`, `grok-build` `_x.ai/ask_user_question` (+ `x.ai/mcp/elicit`
 *   in standard form shape), `qwen-code` `user_question` permissions, and `pi` (pi-acp) `choice-<n>`
 *   select / `pi-ui-*` confirm permissions. Real tool permissions, mixed option ids, and the same
 *   methods/ids on any other harness keep today's behaviour (approval / unknown method).
 * - Routes `session/request_permission` and field-less `elicitation` through
 *   `ApprovalPolicyEngine` (emitting
 *   `InlineBlockRegistry`-compatible `approval_requested`/`approval_resolved` events) and enforces
 *   strict `WorktreeBroker` path containment on all `fs/*` and `terminal/*` callbacks.
 * - An approved native permission awaits `onBeforeApprovedPermission` (all async preparation),
 *   then re-checks stop/abort once: a cancelled reply awaits `onApprovedPermissionCancelled`; a
 *   selected reply calls `onApprovedPermissionReleased` synchronously with no await before the
 *   reply (errors swallowed). The call carries the worktree-contained files the request names
 *   (`paths`, from `locations` / `rawInput`, exact names; names the host cannot represent are
 *   dropped) if any.
 * - `fs/write_text_file` passes its RPC `signal` to `WorktreeBroker.writeTextFile`, so a write
 *   still awaiting `onBeforeWrite` when the turn stops is never performed.
 * - `requestStop()`, `dispose()` and every process teardown call `WorktreeBroker.disposeAll()`
 *   (and close the peer, aborting in-flight callback signals), so an approved `terminal/create`
 *   still awaiting approval or `onBeforeTerminal` never spawns after a stop.
 * - Scrubs provider API keys via `sanitizeChildEnv` (`OfficialBinaryRoute`) and binds child
 *   processes via `ProcessRunner` / Win32 Job Objects for `<250ms` p95 tree termination.
 * @consumers `DurableChatService`, `HarnessRegistry`, `SubagentOrchestrator`, `acp/adapter.ts`
 */

export const ACP_PROTOCOL_VERSION = 1 as const;

const permissionRequestSchema = z.looseObject({
  sessionId: z.string().optional(),
  toolCall: z
    .looseObject({
      toolCallId: z.string().min(1).optional(),
      title: z.string().optional(),
      kind: z.string().optional(),
    })
    .optional(),
  options: z
    .array(
      z.looseObject({
        optionId: z.string().min(1),
        name: z.string().optional(),
        kind: z.string().optional(),
      }),
    )
    .optional(),
});

// Stable ACP method is `elicitation/create` (`mode` required by the spec, `sessionId` + optional
// `toolCallId`, or a `requestId`; `elicitationId` is URL-mode only). `session/elicit` and a
// missing `mode` are still accepted for compatibility with older agents.
const elicitationRequestSchema = z.looseObject({
  sessionId: z.string().optional(),
  toolCallId: z.string().min(1).optional(),
  requestId: z.union([z.string(), z.number()]).optional(),
  elicitationId: z.string().optional(),
  message: z.string().min(1),
  mode: z.enum(['form', 'url']).optional(),
  requestedSchema: z.record(z.string(), z.unknown()).optional(),
  _meta: z.record(z.string(), z.unknown()).optional(),
});

const fsReadSchema = z.strictObject({
  sessionId: z.string().optional(),
  path: z.string().min(1),
  line: z.number().int().positive().optional(),
  limit: z.number().int().positive().optional(),
});

const fsWriteSchema = z.strictObject({
  sessionId: z.string().optional(),
  path: z.string().min(1),
  content: z.string(),
});

const termCreateSchema = z.looseObject({
  sessionId: z.string().optional(),
  command: z.string().min(1),
  args: z.array(z.string()).optional(),
  cwd: z.string().optional(),
  outputByteLimit: z.number().int().positive().optional(),
});

const termIdSchema = z.strictObject({
  sessionId: z.string().optional(),
  terminalId: z.string().min(1),
});

export interface AcpElicitationRequest {
  readonly sessionId: string;
  /** Tool call the elicitation belongs to (e.g. Claude Code `AskUserQuestion`), when given. */
  readonly toolCallId?: string;
  readonly requestId?: string | number;
  readonly elicitationId?: string;
  readonly message: string;
  readonly mode?: 'form' | 'url';
  readonly requestedSchema?: Readonly<Record<string, unknown>>;
  /** Request `_meta` (e.g. `codex.isSecret`, `codex.autoResolutionMs`). */
  readonly meta?: Readonly<Record<string, unknown>>;
}

export interface AcpElicitationResponse {
  readonly action: 'accept' | 'decline' | 'cancel';
  readonly content?: Readonly<Record<string, unknown>>;
}

export interface AcpAdapterOptions {
  readonly launch: LaunchResolution;
  readonly dialect: AcpDialect;
  readonly worktreeRoot: string;
  readonly threadId: string;
  readonly approvals: ApprovalPolicyEngine;
  readonly spawnImpl?: typeof spawn;
  readonly processRunner?: ProcessRunner;
  readonly baseEnv?: Readonly<Record<string, string | undefined>>;
  /**
   * Per-launch overlay for a custom endpoint (D4): applied on top of the filtered child env for
   * this process only. It bypasses neither the allowlist nor the secret-name guard for the
   * inherited environment, and the worktree broker's tool processes never receive it.
   */
  readonly endpointEnv?: Readonly<Record<string, string>>;
  readonly profileIsolation?: ProfileCliHomeOptions;
  readonly systemPrompt?: string;
  readonly distro?: string;
  readonly requestTimeoutMs?: number;
  readonly resumeSessionId?: string;
  readonly maxFileBytes?: number;
  readonly onFileTouch?: (filePath: string) => void;
  /** See `WorktreeBrokerOptions.onBeforeWrite`: a returned preparation is committed or cancelled. */
  readonly onBeforeWrite?: (
    safePath: string,
    turnId: string,
  ) => WritePreparation | undefined | void | Promise<WritePreparation | undefined> | Promise<void>;
  /** Approved `terminal/create` about to spawn (command line); may return a preparation. */
  readonly onBeforeTerminal?: (
    commandLine: string,
    turnId: string,
  ) => WritePreparation | undefined | void | Promise<WritePreparation | undefined> | Promise<void>;
  readonly interceptToolCall?: (input: {
    readonly callId: string;
    readonly name: string;
    readonly arguments: Record<string, unknown>;
  }) => Promise<{ readonly blocked: boolean }>;
  /**
   * When true (subagent child adapters), refuse all native user-question paths (elicitation,
   * Qwen user_question, pi-acp select/confirm) before ordinary approval fallback so children
   * never prompt the user directly.
   */
  readonly denyNativeQuestions?: boolean;
  /**
   * Form-elicitation handler (advertised as `clientCapabilities.elicitation.form`). Receives the
   * ACP request's abort signal (agent cancel / connection close). Returns `null` to fall back to
   * the built-in behaviour (field-less => approval; schema/url => `cancel`). Never called for
   * `mode: 'url'`.
   */
  readonly onElicitation?: (
    request: AcpElicitationRequest,
    signal: AbortSignal,
  ) => Promise<AcpElicitationResponse | null>;
  readonly mcpServers?: ReadonlyArray<{
    readonly name: string;
    readonly command: string;
    readonly args: readonly string[];
    readonly env?: Readonly<Record<string, string>>;
  }>;
  readonly onResumeFallback?: () => Promise<string | null>;
  readonly readHashTracker?: SessionReadHashTracker;
  readonly collapsePassingChecks?: boolean;
  /**
   * Called after a native `session/request_permission` is approved with an allow option and before
   * the final stop/cancel check. Must finish every asynchronous preparation (e.g. a provisional
   * turn checkpoint) here: nothing is awaited between that check and the allow reply.
   */
  readonly onBeforeApprovedPermission?: (call: AcpApprovedPermissionCall) => Promise<void> | void;
  /**
   * Called (awaited, errors swallowed) when a native permission request ends `cancelled` after
   * `onBeforeApprovedPermission` ran (stop requested or the harness cancelled while the hook was
   * awaiting), so the caller can discard whatever the hook prepared (e.g. a turn checkpoint).
   */
  readonly onApprovedPermissionCancelled?: (
    call: AcpApprovedPermissionCall,
  ) => Promise<void> | void;
  /**
   * Called synchronously (errors swallowed, a returned promise is not awaited) when the allow reply
   * is ready to send: after `onBeforeApprovedPermission` ran and the final stop/cancel check
   * passed, with no await in between. Commits what the hook prepared (e.g. marks the checkpoint
   * released); it must not start new asynchronous preparation.
   */
  readonly onApprovedPermissionReleased?: (call: AcpApprovedPermissionCall) => void;
}

/** Native `session/request_permission` call passed to the approved-permission hooks. */
export interface AcpApprovedPermissionCall {
  readonly callId: string;
  readonly name: string;
  readonly title: string;
  readonly kind: string;
  readonly turnId: string;
  /**
   * Absolute files the tool call names (`toolCall.locations[].path`, `rawInput.path` /
   * `file_path` / `filePath` / `paths`), each contained in the worktree via `resolveContainedPath`
   * with `exact: true` (names kept verbatim, including trailing spaces; uncontained names and
   * names the host cannot represent are dropped). Absent when the harness names none.
   */
  readonly paths?: readonly string[];
}

const MAX_PERMISSION_PATHS = 32;

export interface ContainedPermissionPathsResult {
  readonly paths: string[];
  /** True when the request named more distinct contained (or raw) paths than the checkpoint cap. */
  readonly truncated: boolean;
}

/**
 * Contained absolute paths a native permission request names (see `AcpApprovedPermissionCall`),
 * plus `truncated: true` when the request exceeds {@link MAX_PERMISSION_PATHS} so callers can
 * refuse releasing an edit with an incomplete checkpoint.
 */
export function inspectContainedPermissionPaths(
  worktreeRoot: string,
  toolCall: unknown,
): ContainedPermissionPathsResult {
  const extracted = extractAcpToolCallPaths(toolCall);
  const out = new Set<string>();
  let truncated = extracted.truncated;
  for (const candidate of extracted.paths) {
    try {
      // Exact name (a trailing space is part of a POSIX filename); unrepresentable names refused.
      const resolved = resolveContainedPath(worktreeRoot, candidate, {
        forWrite: true,
        exact: true,
      });
      if (out.has(resolved)) continue;
      if (out.size >= MAX_PERMISSION_PATHS) {
        truncated = true;
        break;
      }
      out.add(resolved);
    } catch {
      // Outside the worktree, invalid, or not representable on the host: not something a
      // worktree checkpoint can restore.
    }
  }
  return { paths: [...out], truncated };
}

/** Contained absolute paths a native permission request names (see `AcpApprovedPermissionCall`). */
export function containedPermissionPaths(worktreeRoot: string, toolCall: unknown): string[] {
  return inspectContainedPermissionPaths(worktreeRoot, toolCall).paths;
}

class AsyncEventQueue<T> {
  private readonly items: T[] = [];
  private readonly waiters: Array<(next: IteratorResult<T>) => void> = [];
  private closed = false;

  push(item: T): void {
    if (this.closed) return;
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter({ value: item, done: false });
    } else {
      this.items.push(item);
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      waiter?.({ value: undefined as unknown as T, done: true });
    }
  }

  async *[Symbol.asyncIterator](): AsyncIterator<T> {
    for (;;) {
      if (this.items.length > 0) {
        const next = this.items.shift();
        if (next !== undefined) yield next;
        continue;
      }
      if (this.closed) return;
      const result = await new Promise<IteratorResult<T>>((resolve) => {
        this.waiters.push(resolve);
      });
      if (result.done) return;
      yield result.value;
    }
  }
}

function supportsSessionResume(initResult: unknown): boolean {
  if (typeof initResult !== 'object' || initResult === null) return false;
  const caps = (initResult as Record<string, unknown>).agentCapabilities;
  if (typeof caps !== 'object' || caps === null) return false;
  const rec = caps as Record<string, unknown>;
  if (rec.sessionResume === true || rec.resumeSession === true) return true;
  const sc = rec.sessionCapabilities;
  return typeof sc === 'object' && sc !== null && 'resume' in sc && sc.resume !== null;
}

function supportsSystemPrompt(initResult: unknown): boolean {
  if (typeof initResult !== 'object' || initResult === null) return false;
  const caps = (initResult as Record<string, unknown>).agentCapabilities;
  if (typeof caps !== 'object' || caps === null) return false;
  const rec = caps as Record<string, unknown>;
  if (rec.systemPrompt === true) return true;
  const sc = rec.sessionCapabilities;
  if (typeof sc !== 'object' || sc === null) return false;
  const sp = (sc as Record<string, unknown>).systemPrompt;
  return sp === true || (typeof sp === 'object' && sp !== null);
}

function formatSystemPromptParam(text: string): {
  readonly mode: 'append';
  readonly content: ReadonlyArray<{ readonly type: 'text'; readonly text: string }>;
} {
  return {
    mode: 'append',
    content: [{ type: 'text', text }],
  };
}

function hasRequestedElicitationFields(
  schema: Readonly<Record<string, unknown>> | undefined,
): boolean {
  if (!schema) return false;
  const props = schema.properties;
  if (typeof props === 'object' && props !== null && Object.keys(props).length > 0) {
    return true;
  }
  const required = schema.required;
  if (Array.isArray(required) && required.length > 0) {
    return true;
  }
  return Object.keys(schema).length > 0;
}

export class AcpAdapter implements AdapterContract {
  private readonly spawnImpl: typeof spawn;
  private readonly broker: WorktreeBroker;
  private child: ChildProcess | undefined;
  private managedChild: ManagedChildHandle | undefined;
  private jobGuard: ProcessTreeGuard | null = null;
  private peer: AcpJsonRpcPeer | undefined;
  private activeSessionId: string | undefined;
  private activeTurnId = '';
  private stopRequested = false;
  private settled = false;
  private signInBlocked = false;
  private readonly observedEffects: string[] = [];
  private usageReport: UsageReport = { inputTokens: 0, outputTokens: 0, provenance: 'unavailable' };
  private settlePromise: Promise<SettleResult> | undefined;
  private eventQueue: AsyncEventQueue<AdapterEvent> | undefined;
  private handoffInjectedForSession = false;
  private sessionLoaded = false;
  private loadingSession = false;
  private contextInjectedForSession = false;
  private systemPromptInjectedOnSession = false;
  private resumeFallbackPrefix: string | null = null;
  private turnActivity = { visibleText: '', thoughtText: '', toolCallCount: 0 };
  /** The teardown currently running (see `teardownProcess`), or `null`. */
  private teardownInFlight: Promise<void> | null = null;

  constructor(private readonly options: AcpAdapterOptions) {
    this.spawnImpl = options.spawnImpl ?? spawn;
    this.broker = new WorktreeBroker({
      worktreeRoot: options.worktreeRoot,
      baseEnv: options.baseEnv,
      envAllowlist: options.launch.envAllowlist,
      maxFileBytes: options.maxFileBytes,
      readHashTracker: options.readHashTracker,
      sessionKey: options.threadId,
      collapsePassingChecks: options.collapsePassingChecks,
      ...(options.onBeforeWrite
        ? {
            onBeforeWrite: (safePath: string) =>
              options.onBeforeWrite?.(safePath, this.activeTurnId || 'turn-init'),
          }
        : {}),
      ...(options.onBeforeTerminal
        ? {
            onBeforeTerminal: (commandLine: string) =>
              options.onBeforeTerminal?.(commandLine, this.activeTurnId || 'turn-init'),
          }
        : {}),
      authorizeRead: (relPath, signal) => this.authorizeRuleGatedRead(relPath, signal),
      authorizeMutation: async (kind, toolKey, detail, subject, gateOptions) => {
        const signal = gateOptions?.signal;
        if (signal?.aborted) return false;
        if (this.options.interceptToolCall) {
          const gate = await this.options.interceptToolCall({
            callId: `${kind}:${toolKey}`,
            name: toolKey,
            arguments: { kind, ...(detail ? { detail } : {}) },
          });
          if (gate.blocked) return false;
        }
        if (signal?.aborted) return false;
        // A harness cancel (the RPC signal) dismisses this request's own card at once, so it never
        // waits for the user or the timeout while holding a terminal slot.
        let pendingRequestId: string | null = null;
        const onAbort = (): void => {
          if (pendingRequestId) this.options.approvals.cancelRequest(pendingRequestId, 'stop');
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        try {
          const res = await this.options.approvals.requestApproval(
            {
              threadId: this.options.threadId,
              turnId: this.activeTurnId || 'turn-init',
              sessionId: this.activeSessionId ?? 'acp-session',
              toolCallId: `${kind}:${toolKey}`,
              toolKey,
              title: `${kind === 'fs.write' ? 'Write worktree file' : 'Execute worktree command'}${
                detail ? `: ${detail}` : ''
              }`,
              toolKind: kind === 'fs.write' ? 'edit' : 'execute',
              permissionCall: {
                toolName: toolKey,
                argument: subject ?? detail ?? null,
                worktreeRoot: options.worktreeRoot,
                ...(gateOptions?.opaqueSubject ? { opaque: true } : {}),
              },
            },
            {
              onRequested: (rec) => {
                pendingRequestId = rec.requestId;
                if (signal?.aborted) {
                  this.options.approvals.cancelRequest(rec.requestId, 'stop');
                  return;
                }
                this.eventQueue?.push({
                  kind: 'approval_requested',
                  requestId: rec.requestId,
                  sessionId: rec.sessionId,
                  toolCallId: rec.toolCallId,
                  toolKey: rec.toolKey,
                  title: rec.title,
                  toolKind: rec.toolKind,
                });
              },
              onResolved: (requestId, resolution) => {
                this.eventQueue?.push({
                  kind: 'approval_resolved',
                  requestId,
                  decision: resolution.decision,
                  reason: resolution.reason,
                });
              },
            },
          );
          if (signal?.aborted) return false;
          return res.decision === 'allow_once' || res.decision === 'allow_tool_in_thread';
        } finally {
          signal?.removeEventListener('abort', onAbort);
        }
      },
    });
  }

  /**
   * `fs/read_text_file` rule gate: a matching `deny` rule refuses the read, an `ask` rule opens the
   * approval card (allowed even in a `read_only` turn, since reading is permitted there), and
   * anything else keeps reads ungated as before.
   */
  private async authorizeRuleGatedRead(relPath: string, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted || this.stopRequested) return false;
    const call = {
      toolName: 'fs/read_text_file',
      argument: relPath,
      worktreeRoot: this.options.worktreeRoot,
    } as const;
    const verdict = this.options.approvals.evaluateRules(call);
    if (verdict.decision === 'deny') return false;
    if (verdict.decision !== 'ask') return true;
    let pendingRequestId: string | null = null;
    const onAbort = (): void => {
      if (pendingRequestId) {
        this.options.approvals.cancelRequest(pendingRequestId, 'stop');
      }
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const res = await this.options.approvals.requestApproval(
        {
          threadId: this.options.threadId,
          turnId: this.activeTurnId || 'turn-init',
          sessionId: this.activeSessionId ?? 'acp-session',
          toolCallId: `fs.read:fs/read_text_file`,
          toolKey: 'fs/read_text_file',
          title: `Read worktree file: ${relPath.slice(0, 480)}`,
          toolKind: 'read',
          permissionCall: call,
        },
        {
          onRequested: (rec) => {
            pendingRequestId = rec.requestId;
            if (signal?.aborted || this.stopRequested) {
              this.options.approvals.cancelRequest(rec.requestId, 'stop');
              return;
            }
            this.eventQueue?.push({
              kind: 'approval_requested',
              requestId: rec.requestId,
              sessionId: rec.sessionId,
              toolCallId: rec.toolCallId,
              toolKey: rec.toolKey,
              title: rec.title,
              toolKind: rec.toolKind,
            });
          },
          onResolved: (requestId, resolution) => {
            this.eventQueue?.push({
              kind: 'approval_resolved',
              requestId,
              decision: resolution.decision,
              reason: resolution.reason,
            });
          },
        },
      );
      if (signal?.aborted || this.stopRequested) return false;
      return res.decision === 'allow_once' || res.decision === 'allow_tool_in_thread';
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  }

  get sessionId(): string | undefined {
    return this.activeSessionId;
  }

  async probe(): Promise<AdapterCapabilities> {
    const caps = this.options.launch.manifest.capabilities;
    return {
      routeKind: 'officialBinary',
      observableTurnEnd: caps.observableTurnEnd,
      toolIntents: caps.toolIntents,
      enforceableReadOnly: caps.enforceableReadOnly,
      modelSelection: caps.modelSelection,
      systemPrefixControl: caps.systemPrefixControl,
      images: caps.images,
      usage: caps.usage,
      nativeApprovals: caps.nativeApprovals,
    };
  }

  start(turnInput: TurnInput, policy: TurnPolicy): AsyncIterable<AdapterEvent> {
    this.activeTurnId = turnInput.turnId;
    this.stopRequested = false;
    this.settled = false;
    this.turnActivity = { visibleText: '', thoughtText: '', toolCallCount: 0 };
    const queue = new AsyncEventQueue<AdapterEvent>();
    this.eventQueue = queue;

    const counters = { tokenIndex: 0, ordinal: 0 };
    const effectiveSystemPrompt = this.options.systemPrompt ?? policy.instructions;

    const runTurn = async (): Promise<SettleResult> => {
      try {
        await this.ensureSessionStarted(counters, queue, effectiveSystemPrompt);
        if (this.stopRequested || this.signInBlocked || !this.peer || !this.activeSessionId) {
          const stopped: SettleResult = {
            outcome: 'stopped',
            observedEffects: [...this.observedEffects],
            usage: this.usageReport,
          };
          queue.push({ kind: 'done', reason: 'stopped', usage: this.usageReport });
          return stopped;
        }

        const promptParts: string[] = [];
        // A failed warm resume replaces the warm-delta `handoffPrefix` with the lean fallback replay.
        const replacedByResumeFallback = this.resumeFallbackPrefix !== null;
        if (this.resumeFallbackPrefix) {
          promptParts.push(this.resumeFallbackPrefix);
          this.resumeFallbackPrefix = null;
          this.handoffInjectedForSession = true;
        }
        const canSkipPromptInstructions =
          this.systemPromptInjectedOnSession &&
          (this.options.systemPrompt === undefined ||
            this.options.launch.manifest.capabilities.systemPrefixControl);
        if (
          policy.instructions &&
          !canSkipPromptInstructions &&
          !this.handoffInjectedForSession &&
          !this.sessionLoaded
        ) {
          promptParts.push(policy.instructions);
        }
        if (policy.handoffPrefix && !this.handoffInjectedForSession) {
          if (!replacedByResumeFallback) promptParts.push(policy.handoffPrefix);
          this.handoffInjectedForSession = true;
        }
        if (
          !this.sessionLoaded &&
          !this.handoffInjectedForSession &&
          !this.contextInjectedForSession &&
          policy.context &&
          policy.context.length > 0
        ) {
          const MAX_CONTEXT_BYTES = 32 * 1024;
          const selected: string[] = [];
          let usedBytes = 0;
          for (let i = policy.context.length - 1; i >= 0; i -= 1) {
            const msg = policy.context[i];
            if (!msg || msg.content.trim().length === 0) continue;
            const line = `${msg.role === 'user' ? 'User' : 'Assistant'}: ${msg.content.trim()}`;
            const lineBytes = Buffer.byteLength(line, 'utf8') + 2;
            if (usedBytes + lineBytes > MAX_CONTEXT_BYTES && !msg.pinned) continue;
            selected.push(line);
            usedBytes += lineBytes;
          }
          selected.reverse();
          if (selected.length > 0) {
            promptParts.push(
              `<prior_conversation>\n${selected.join('\n\n')}\n</prior_conversation>`,
            );
            this.contextInjectedForSession = true;
          }
        }
        if (policy.uiAnswerDelta?.length) {
          promptParts.push(`<ui_responses>\n${policy.uiAnswerDelta.join('\n')}\n</ui_responses>`);
        }
        promptParts.push(turnInput.prompt);
        const combinedPrompt = promptParts.join('\n\n');

        const promptTimeoutOptions =
          this.options.requestTimeoutMs !== undefined
            ? { timeoutMs: null, idleTimeoutMs: this.options.requestTimeoutMs }
            : { timeoutMs: 15 * 60_000, idleTimeoutMs: 120_000 };
        let promptResult = await this.peer.request<unknown>(
          'session/prompt',
          {
            sessionId: this.activeSessionId,
            prompt: [{ type: 'text', text: combinedPrompt }],
          },
          promptTimeoutOptions,
        );

        this.usageReport = extractUsageReport(promptResult);
        let stopReason =
          typeof promptResult === 'object' && promptResult !== null && 'stopReason' in promptResult
            ? String((promptResult as { stopReason: unknown }).stopReason)
            : 'end_turn';

        if (
          !this.stopRequested &&
          isThinkingBudgetExhausted({
            finishReason: stopReason,
            visibleText: this.turnActivity.visibleText,
            thoughtText: this.turnActivity.thoughtText,
            toolCallCount: this.turnActivity.toolCallCount,
          })
        ) {
          promptResult = await this.peer.request<unknown>(
            'session/prompt',
            {
              sessionId: this.activeSessionId,
              prompt: [{ type: 'text', text: THINKING_EXHAUSTION_NUDGE_PROMPT }],
              reasoningEffort: 'low',
            },
            promptTimeoutOptions,
          );
          const recoveryUsage = extractUsageReport(promptResult);
          if (recoveryUsage.provenance === 'reported') {
            this.usageReport =
              this.usageReport.provenance === 'reported'
                ? {
                    inputTokens: this.usageReport.inputTokens + recoveryUsage.inputTokens,
                    outputTokens: this.usageReport.outputTokens + recoveryUsage.outputTokens,
                    ...(this.usageReport.cacheReadTokens !== undefined ||
                    recoveryUsage.cacheReadTokens !== undefined
                      ? {
                          cacheReadTokens:
                            (this.usageReport.cacheReadTokens ?? 0) +
                            (recoveryUsage.cacheReadTokens ?? 0),
                        }
                      : {}),
                    ...(this.usageReport.cacheWriteTokens !== undefined ||
                    recoveryUsage.cacheWriteTokens !== undefined
                      ? {
                          cacheWriteTokens:
                            (this.usageReport.cacheWriteTokens ?? 0) +
                            (recoveryUsage.cacheWriteTokens ?? 0),
                        }
                      : {}),
                    provenance: 'reported',
                  }
                : recoveryUsage;
          }
          stopReason =
            typeof promptResult === 'object' &&
            promptResult !== null &&
            'stopReason' in promptResult
              ? String((promptResult as { stopReason: unknown }).stopReason)
              : 'end_turn';
        }

        const outcome =
          this.stopRequested || stopReason === 'cancelled' || stopReason === 'refusal'
            ? 'stopped'
            : 'completed';
        queue.push({ kind: 'done', reason: outcome, usage: this.usageReport });
        return {
          outcome,
          observedEffects: [...this.observedEffects],
          usage: this.usageReport,
        };
      } catch (err) {
        const errMessage = err instanceof Error ? err.message : '';
        // A structured agent error is classified only by the dialect's declared auth signals, so
        // a generic server error (e.g. bare -32000) surfaces as an agent error with its message.
        // The message heuristic remains only for non-RPC failures (spawn/transport errors).
        const looksLikeAuthError =
          this.signInBlocked ||
          (err instanceof AcpAgentError
            ? this.options.dialect.isAuthRequired(err)
            : /\b(api[_ -]?key|invalid[_ -]?key|expired[_ -]?(api[_ -]?key|token|credential)|unauthorized|authentication[_ -]?(failed|required)|(?:http|status)\s*(?:401|403))\b/i.test(
                errMessage,
              ));
        if (looksLikeAuthError) {
          this.usageReport = { inputTokens: 0, outputTokens: 0, provenance: 'unavailable' };
          queue.push({ kind: 'done', reason: 'stopped', usage: this.usageReport });
          throw new AcpAuthRequiredError();
        }
        queue.push({ kind: 'done', reason: 'stopped', usage: this.usageReport });
        if (this.stopRequested) {
          return {
            outcome: 'stopped',
            observedEffects: [...this.observedEffects],
            usage: this.usageReport,
          };
        }
        throw err;
      } finally {
        this.settled = true;
        queue.close();
      }
    };

    this.settlePromise = runTurn();
    return queue;
  }

  async requestStop(): Promise<StopStatus> {
    if (this.settled) {
      return { stopped: false, reason: 'already_done' };
    }
    this.stopRequested = true;
    this.options.approvals.cancelAllPending('stop');

    if (this.peer && this.activeSessionId) {
      void this.peer
        .notify('session/cancel', { sessionId: this.activeSessionId })
        .catch(() => undefined);
    }
    this.peer?.close();
    await this.teardownProcess();
    return { stopped: true, reason: 'requested' };
  }

  async settle(): Promise<SettleResult> {
    if (!this.settlePromise) {
      return {
        outcome: 'completed',
        observedEffects: [...this.observedEffects],
        usage: this.usageReport,
      };
    }
    return this.settlePromise;
  }

  /**
   * Brokered terminals whose process survived termination (possible orphans). Non-zero after
   * `dispose()` means the worktree may still be written to, so rewinds must keep waiting.
   */
  get survivingTerminalCount(): number {
    return this.broker.survivingTerminalCount;
  }

  /** Resolves once no brokered terminal that survived termination is still alive. */
  whenNoSurvivingTerminals(): Promise<void> {
    return this.broker.whenNoSurvivingTerminals();
  }

  async dispose(): Promise<void> {
    this.options.approvals.cancelAllPending('shutdown');
    this.peer?.close();
    await this.teardownProcess();
    await this.broker.disposeAll();
  }

  /**
   * Tears the process down. A call while another teardown runs shares (and returns) that one's
   * promise, so `dispose()` after a stop still waits for the stop-initiated reap; the stored
   * promise is cleared once it settles, so a later teardown (e.g. after a respawn) runs normally.
   */
  private teardownProcess(): Promise<void> {
    if (this.teardownInFlight) return this.teardownInFlight;
    const run = this.runTeardown().finally(() => {
      if (this.teardownInFlight === run) this.teardownInFlight = null;
    });
    this.teardownInFlight = run;
    return run;
  }

  private async runTeardown(): Promise<void> {
    const managed = this.managedChild;
    const proc = this.child;
    const job = this.jobGuard;
    this.managedChild = undefined;
    this.child = undefined;
    this.jobGuard = null;
    // The peer and session die with the process; clear them so a later start() respawns
    // instead of issuing requests on a closed peer.
    this.peer?.close();
    this.peer = undefined;
    this.activeSessionId = undefined;
    this.sessionLoaded = false;
    this.loadingSession = false;
    this.handoffInjectedForSession = false;
    this.contextInjectedForSession = false;
    this.systemPromptInjectedOnSession = false;
    this.resumeFallbackPrefix = null;
    if (managed) {
      await managed.requestStop();
    } else if (proc) {
      // killAndReapProcess already warns on a surviving pid; never throw from teardown.
      await killAndReapProcess(proc, {
        job,
        label: `acp:${this.options.launch.manifest.harnessId}`,
      });
    } else {
      job?.close();
    }
    await this.broker.disposeAll();
  }

  private async ensureSessionStarted(
    counters: { tokenIndex: number; ordinal: number },
    queue: AsyncEventQueue<AdapterEvent>,
    systemPrompt?: string,
  ): Promise<void> {
    if (this.peer && this.activeSessionId) {
      return;
    }
    // A half-started process (peer without session) must never be overwritten by a second spawn.
    if (this.peer || this.child || this.managedChild || this.jobGuard) {
      await this.teardownProcess();
    }
    this.signInBlocked = false;

    try {
      await this.spawnAndOpenSession(counters, queue, systemPrompt);
      if (this.activeSessionId) await this.applySessionConfig(this.activeSessionId);
    } catch (err) {
      await this.teardownProcess();
      throw err;
    }
    if (!this.activeSessionId) {
      // Stopped or sign-in blocked during initialize: no session, so the child must not linger.
      await this.teardownProcess();
    }
  }

  /**
   * Sends the turn's composer controls as ACP session config options (`launch.sessionConfig`) on a
   * new, loaded or resumed session. A refused option fails the turn: running on the agent's default
   * model while the turn records the chosen one would misreport what ran.
   */
  private async applySessionConfig(sessionId: string): Promise<void> {
    const peer = this.peer;
    if (!peer) return;
    for (const entry of this.options.launch.sessionConfig ?? []) {
      if (this.stopRequested) return;
      try {
        await peer.request('session/set_config_option', {
          sessionId,
          configId: entry.configId,
          value: entry.value,
        });
      } catch (err) {
        const code = err instanceof AcpRpcError ? err.code : -32603;
        const reason = err instanceof Error ? err.message : String(err);
        throw new AcpRpcError(
          code,
          `ACP agent refused session config ${entry.configId}=${entry.value}: ${reason}`,
        );
      }
    }
  }

  private async spawnAndOpenSession(
    counters: { tokenIndex: number; ordinal: number },
    queue: AsyncEventQueue<AdapterEvent>,
    systemPrompt?: string,
  ): Promise<void> {
    const env = sanitizeChildEnv({
      route: 'OfficialBinaryRoute',
      baseEnv: this.options.baseEnv ?? {},
      allowlist: this.options.launch.envAllowlist,
      endpointEnv: this.options.endpointEnv,
      allowEndpointOverlay: Boolean(this.options.endpointEnv),
      profileIsolation: this.options.profileIsolation,
    });

    let proc: ChildProcess;
    const spec = buildWorktreeSpawnSpec({
      worktreeRoot: this.options.worktreeRoot,
      command: this.options.launch.binaryPath,
      args: this.options.launch.args,
      distro: this.options.distro,
    });
    // ACP `cwd` must be the path the agent sees: the Linux path inside WSL, not the UNC root.
    const cdIdx = spec.kind === 'wsl' ? spec.args.indexOf('--cd') : -1;
    const specCwd = cdIdx !== -1 ? spec.args[cdIdx + 1] : spec.cwd;
    if (this.options.processRunner) {
      const managed = this.options.processRunner.spawnManaged({
        worktreeRoot: this.options.worktreeRoot,
        command: this.options.launch.binaryPath,
        args: this.options.launch.args,
        env,
        distro: this.options.distro,
        label: `acp:${this.options.launch.manifest.harnessId}`,
      });
      this.managedChild = managed;
      proc = managed.process;
    } else {
      proc = this.spawnImpl(spec.command, [...spec.args], {
        cwd: spec.cwd,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      this.child = proc;
      this.jobGuard = proc.pid ? attachProcessTreeGuard(proc.pid) : null;
    }

    if (!proc.stdin || !proc.stdout) {
      throw new Error('ACP child missing stdio');
    }

    this.peer = new AcpJsonRpcPeer(
      proc.stdout,
      proc.stdin,
      {
        onNotification: (method, params) => {
          if (this.loadingSession || method !== 'session/update') return;
          // Keep alive only the requests of the session this update belongs to. ACP requires
          // `sessionId` on session/update; an agent that omits it is attributed to our session.
          const updateSessionId =
            typeof params === 'object' &&
            params !== null &&
            typeof (params as { sessionId?: unknown }).sessionId === 'string'
              ? (params as { sessionId: string }).sessionId
              : this.activeSessionId;
          if (updateSessionId) this.peer?.touchIdleKey(updateSessionId);
          const mappedParams = this.applyDialectUpdate(params);
          const ev = normalizeSessionUpdate(mappedParams, counters, this.activeSessionId);
          if (!ev) return;
          if (ev.kind === 'tool_call') {
            this.turnActivity.toolCallCount += 1;
            this.observedEffects.push(`${ev.toolCallId}:${ev.title}`);
          } else if (ev.kind === 'thought') {
            this.turnActivity.thoughtText += ev.text;
          } else if (ev.kind === 'text') {
            this.turnActivity.visibleText += ev.text;
          }
          queue.push(ev);
        },
        onOtherLine: (line) => {
          if (this.options.dialect.detectSignInPrompt?.(line)) {
            this.signInBlocked = true;
          }
        },
        onRequest: (method, params, ctx) => this.handleClientCallback(method, params, ctx.signal),
      },
      {
        requestTimeoutMs: this.options.requestTimeoutMs ?? 30_000,
        maxLineBytes: this.options.dialect.maxLineBytes,
      },
    );

    const initRes = await this.peer.request<unknown>('initialize', {
      protocolVersion: ACP_PROTOCOL_VERSION,
      clientCapabilities: {
        fs: { readTextFile: true, writeTextFile: true },
        terminal: true,
        // Each elicitation mode must be listed explicitly (`{}` advertises nothing). Only `form`
        // is handled; without it Claude Code disables AskUserQuestion and OpenCode cancels.
        ...(this.options.onElicitation ? { elicitation: { form: {} } } : {}),
      },
      clientInfo: { name: 'usagii', version: '0.1.0' },
    });

    if (
      typeof initRes === 'object' &&
      initRes !== null &&
      'protocolVersion' in initRes &&
      typeof (initRes as { protocolVersion?: unknown }).protocolVersion === 'number' &&
      (initRes as { protocolVersion: number }).protocolVersion !== ACP_PROTOCOL_VERSION
    ) {
      throw new AcpRpcError(
        -32002,
        `Unsupported ACP protocolVersion: ${String((initRes as { protocolVersion: number }).protocolVersion)} (expected ${ACP_PROTOCOL_VERSION})`,
      );
    }

    if (this.stopRequested || this.signInBlocked) {
      return;
    }

    const sessionCwd = specCwd ?? this.options.worktreeRoot;
    const mcpServers = this.options.mcpServers ?? [];
    const sendSystemPrompt = Boolean(systemPrompt && supportsSystemPrompt(initRes));
    const promptPatch =
      sendSystemPrompt && systemPrompt
        ? { systemPrompt: formatSystemPromptParam(systemPrompt) }
        : {};

    if (this.options.resumeSessionId && supportsSessionResume(initRes)) {
      this.loadingSession = true;
      try {
        await this.peer.request('session/resume', {
          sessionId: this.options.resumeSessionId,
          cwd: sessionCwd,
          mcpServers,
          ...promptPatch,
        });
        this.activeSessionId = this.options.resumeSessionId;
        this.sessionLoaded = true;
        this.systemPromptInjectedOnSession = sendSystemPrompt;
        return;
      } catch {
        this.sessionLoaded = false;
      } finally {
        this.loadingSession = false;
      }
    }

    if (this.options.resumeSessionId && this.options.dialect.supportsSessionLoad(initRes)) {
      this.loadingSession = true;
      try {
        await this.peer.request('session/load', {
          sessionId: this.options.resumeSessionId,
          cwd: sessionCwd,
          mcpServers,
          ...promptPatch,
        });
        this.activeSessionId = this.options.resumeSessionId;
        this.sessionLoaded = true;
        this.systemPromptInjectedOnSession = sendSystemPrompt;
        return;
      } catch {
        this.sessionLoaded = false;
      } finally {
        this.loadingSession = false;
      }
    }

    const created = await this.peer.request<{ sessionId?: string }>('session/new', {
      cwd: sessionCwd,
      mcpServers,
      ...promptPatch,
    });
    if (!created || typeof created.sessionId !== 'string' || created.sessionId.length === 0) {
      throw new AcpRpcError(-32603, 'ACP session/new returned invalid sessionId');
    }
    this.activeSessionId = created.sessionId;
    this.systemPromptInjectedOnSession = sendSystemPrompt;
    if (this.options.resumeSessionId && this.options.onResumeFallback) {
      const fallback = await this.options.onResumeFallback();
      this.resumeFallbackPrefix =
        typeof fallback === 'string' && fallback.length > 0 ? fallback : null;
    }
  }

  /** Runs the cancel callback of an approved permission; its failure never changes the RPC reply. */
  private async notifyApprovedPermissionCancelled(call: AcpApprovedPermissionCall): Promise<void> {
    try {
      await this.options.onApprovedPermissionCancelled?.(call);
    } catch {
      // Swallowed: cleanup bookkeeping must not turn a decided permission into an error.
    }
  }

  /** Synchronous release commit of an approved permission (never awaited, never throws). */
  private commitApprovedPermission(call: AcpApprovedPermissionCall): void {
    try {
      const res: unknown = this.options.onApprovedPermissionReleased?.(call);
      if (res instanceof Promise) res.catch(() => undefined);
    } catch {
      // Swallowed: release bookkeeping must not turn a decided permission into an error.
    }
  }

  /**
   * Shows harness-native questions on the premade cards: synthesizes a flat form elicitation
   * (`questionsToElicitation`) and runs it through `onElicitation` (same coordinator path as
   * `elicitation/create`). No handler, unsupported shape or no live turn => `cancelled`.
   */
  private async askNativeQuestions(
    message: string,
    questions: readonly NativeQuestion[],
    params: unknown,
    signal: AbortSignal,
  ): Promise<NativeAnswers> {
    if (!this.options.onElicitation) return { kind: 'cancelled' };
    const synthesized = questionsToElicitation(message, questions);
    const rec =
      typeof params === 'object' && params !== null ? (params as Record<string, unknown>) : {};
    const toolCallId =
      typeof rec.toolCallId === 'string' && rec.toolCallId.length > 0 ? rec.toolCallId : undefined;
    const response = await this.options.onElicitation(
      {
        sessionId:
          (typeof rec.sessionId === 'string' ? rec.sessionId : undefined) ??
          this.activeSessionId ??
          'acp-session',
        ...(toolCallId ? { toolCallId } : {}),
        message: synthesized.message,
        mode: 'form',
        requestedSchema: synthesized.requestedSchema,
      },
      signal,
    );
    return response ? readNativeAnswers(questions, response) : { kind: 'cancelled' };
  }

  private applyDialectUpdate(params: unknown): unknown {
    if (typeof params !== 'object' || params === null || !('update' in params)) {
      return params;
    }
    const rec = params as Record<string, unknown>;
    const update = rec.update;
    if (typeof update !== 'object' || update === null) {
      return params;
    }
    const normalized = this.options.dialect.normalizeToolUpdate(update as Record<string, unknown>);
    return normalized === update ? params : { ...rec, update: normalized };
  }

  private async handleClientCallback(
    method: string,
    params: unknown,
    signal: AbortSignal,
  ): Promise<unknown> {
    const harnessId = this.options.launch.manifest.harnessId;

    // Harness-specific (non-standard) ask-user methods, each gated to its own harness id; for
    // any other harness these stay unknown methods exactly as before.
    if (harnessId === 'cursor-agent' && method === CURSOR_ASK_QUESTION_METHOD) {
      const request = parseCursorAskQuestion(params);
      if (!request) throw new AcpRpcError(-32602, 'Invalid cursor/ask_question parameters');
      const answers = await this.askNativeQuestions(
        sanitizeToolText(request.title),
        request.questions,
        params,
        signal,
      );
      return formatCursorReply(request, answers);
    }
    if (harnessId === 'grok-build' && GROK_ASK_USER_QUESTION_METHODS.has(method)) {
      // TODO(grok-build): Grok auto-cancels questions for clients it considers `nonInteractive`
      // (its headless default). How it decides (initialize param or `_meta`) is not determinable
      // from this codebase; we do not guess a field. Verify against Grok Build before relying on it.
      const questions = parseGrokAskUserQuestion(params);
      if (!questions) throw new AcpRpcError(-32602, 'Invalid ask_user_question parameters');
      const answers = await this.askNativeQuestions('Questions', questions, params, signal);
      return formatGrokReply(questions, answers);
    }
    const isGrokMcpElicit = harnessId === 'grok-build' && method === GROK_MCP_ELICIT_METHOD;

    if (method === 'session/elicit' || method === 'elicitation/create' || isGrokMcpElicit) {
      const parsed = elicitationRequestSchema.safeParse(params);
      if (!parsed.success) {
        if (isGrokMcpElicit) {
          // Not the standard form shape: keep the unknown-method behaviour.
          throw new AcpRpcError(-32601, `Unsupported ACP client method: ${method}`);
        }
        throw new AcpRpcError(-32602, 'Invalid elicitation request parameters');
      }
      const req: AcpElicitationRequest = {
        sessionId: parsed.data.sessionId ?? this.activeSessionId ?? 'acp-session',
        ...(parsed.data.toolCallId ? { toolCallId: parsed.data.toolCallId } : {}),
        ...(parsed.data.requestId !== undefined ? { requestId: parsed.data.requestId } : {}),
        elicitationId: parsed.data.elicitationId,
        message: sanitizeToolText(parsed.data.message),
        mode: parsed.data.mode,
        requestedSchema: parsed.data.requestedSchema,
        ...(parsed.data._meta ? { meta: parsed.data._meta } : {}),
      };
      // Form elicitations (the native ask-user tools of Claude Code, OpenCode, Codex, oh-my-pi,
      // Goose, Hermes, Droid, Antigravity, Kimi, Vibe, Copilot, ...) go to the premade-card
      // handler; it returns null for schemas it cannot represent (incl. secrets).
      if (this.options.onElicitation && req.mode !== 'url') {
        const handled = await this.options.onElicitation(req, signal);
        if (handled) return handled;
      }
      if (this.options.denyNativeQuestions) {
        return { action: 'cancel' };
      }
      // Without a handler (or for unsupported schemas), never fabricate empty form answers or
      // silently "accept" URL-based flows.
      if (req.mode === 'url' || hasRequestedElicitationFields(req.requestedSchema)) {
        return { action: 'cancel' };
      }
      const toolCallId = req.elicitationId ?? `elicitation-${Date.now()}`;
      const resolution = await this.options.approvals.requestApproval(
        {
          threadId: this.options.threadId,
          turnId: this.activeTurnId || 'turn-init',
          sessionId: req.sessionId,
          toolCallId,
          toolKey: `elicitation:${toolCallId}`,
          title: req.message,
          toolKind: 'other',
        },
        {
          onRequested: (rec) => {
            this.eventQueue?.push({
              kind: 'approval_requested',
              requestId: rec.requestId,
              sessionId: rec.sessionId,
              toolCallId: rec.toolCallId,
              toolKey: rec.toolKey,
              title: rec.title,
              toolKind: rec.toolKind,
            });
          },
          onResolved: (requestId, res) => {
            this.eventQueue?.push({
              kind: 'approval_resolved',
              requestId,
              decision: res.decision,
              reason: res.reason,
            });
          },
        },
      );
      return resolution.decision === 'reject_once'
        ? { action: 'cancel' }
        : { action: 'accept', content: {} };
    }

    if (method === 'session/request_permission') {
      const parsed = permissionRequestSchema.safeParse(params);
      if (!parsed.success) {
        throw new AcpRpcError(-32602, 'Invalid permission request parameters');
      }
      const toolCallId = parsed.data.toolCall?.toolCallId ?? 'unknown-tool';
      const title = sanitizeToolText(parsed.data.toolCall?.title ?? toolCallId);
      const toolKind = parsed.data.toolCall?.kind ?? 'other';
      const toolKey = `${toolKind}:${title.slice(0, 48)}`;

      // Harness-gated question paths over `session/request_permission`. Each parser accepts only
      // an unmistakable user question (Qwen `qwenInteractionKind: user_question`; pi-acp
      // `choice-<n>` select / `pi-ui-*` confirm), so real tool permissions keep the approval path.
      const permissionOptions = parsed.data.options ?? [];
      if (
        (this.options.onElicitation || this.options.denyNativeQuestions) &&
        harnessId === 'qwen-code'
      ) {
        const qwen = parseQwenUserQuestion(parsed.data.toolCall, permissionOptions);
        if (qwen) {
          if (this.options.denyNativeQuestions) {
            return { outcome: { outcome: 'cancelled' } };
          }
          const answers = await this.askNativeQuestions(title, qwen.questions, params, signal);
          return formatQwenReply(qwen, answers);
        }
      }
      if ((this.options.onElicitation || this.options.denyNativeQuestions) && harnessId === 'pi') {
        const pi = parsePiQuestion(parsed.data.toolCall, permissionOptions, title);
        if (pi) {
          if (this.options.denyNativeQuestions) {
            return { outcome: { outcome: 'cancelled' } };
          }
          const answers = await this.askNativeQuestions(pi.message, [pi.question], params, signal);
          return formatPiReply(pi, answers);
        }
      }
      if (this.options.interceptToolCall) {
        const gate = await this.options.interceptToolCall({
          callId: toolCallId,
          name: toolKey,
          arguments: { title, kind: toolKind },
        });
        if (gate.blocked) {
          const rejectOpt = parsed.data.options?.find((o) => o.kind === 'reject_once');
          return rejectOpt
            ? { outcome: { outcome: 'selected', optionId: rejectOpt.optionId } }
            : { outcome: { outcome: 'cancelled' } };
        }
      }

      const resolution = await this.options.approvals.requestApproval(
        {
          threadId: this.options.threadId,
          turnId: this.activeTurnId || 'turn-init',
          sessionId: parsed.data.sessionId ?? this.activeSessionId ?? 'acp-session',
          toolCallId,
          toolKey,
          title,
          toolKind,
          permissionCall: permissionCallFromAcpToolCall(
            parsed.data.toolCall as Parameters<typeof permissionCallFromAcpToolCall>[0],
            this.options.worktreeRoot,
          ),
        },
        {
          onRequested: (rec) => {
            this.eventQueue?.push({
              kind: 'approval_requested',
              requestId: rec.requestId,
              sessionId: rec.sessionId,
              toolCallId: rec.toolCallId,
              toolKey: rec.toolKey,
              title: rec.title,
              toolKind: rec.toolKind,
            });
          },
          onResolved: (requestId, res) => {
            this.eventQueue?.push({
              kind: 'approval_resolved',
              requestId,
              decision: res.decision,
              reason: res.reason,
            });
          },
        },
      );

      if (resolution.decision === 'reject_once') {
        const rejectOpt = parsed.data.options?.find((o) => o.kind === 'reject_once');
        // A declarative `deny` rule is a definitive refusal, like the user's: answer with the
        // reject option so the agent sees "rejected", not a cancelled turn.
        if (
          rejectOpt &&
          (resolution.reason === 'user_decision' || resolution.reason === 'rule_deny')
        ) {
          return { outcome: { outcome: 'selected', optionId: rejectOpt.optionId } };
        }
        return { outcome: { outcome: 'cancelled' } };
      }

      const preferredKind =
        resolution.decision === 'allow_tool_in_thread' ? 'allow_always' : 'allow_once';
      const matched =
        parsed.data.options?.find((o) => o.kind === preferredKind) ??
        parsed.data.options?.find((o) => o.kind === 'allow_once') ??
        parsed.data.options?.find((o) => o.kind === 'allow_always');
      if (!matched) {
        return { outcome: { outcome: 'cancelled' } };
      }
      if (this.stopRequested || signal.aborted) {
        return { outcome: { outcome: 'cancelled' } };
      }
      const inspectedPaths = inspectContainedPermissionPaths(
        this.options.worktreeRoot,
        parsed.data.toolCall,
      );
      const isReadOnlyKind =
        toolKind === 'read' ||
        toolKind === 'search' ||
        toolKind === 'fetch' ||
        toolKind === 'think';
      if (inspectedPaths.truncated && this.options.onBeforeApprovedPermission && !isReadOnlyKind) {
        return { outcome: { outcome: 'cancelled' } };
      }
      const affectedPaths = inspectedPaths.paths;
      const approvedCall: AcpApprovedPermissionCall = {
        callId: toolCallId,
        name: toolKey,
        title,
        kind: toolKind,
        turnId: this.activeTurnId || 'turn-init',
        ...(affectedPaths.length > 0 ? { paths: affectedPaths } : {}),
      };
      try {
        await this.options.onBeforeApprovedPermission?.(approvedCall);
      } catch (err) {
        // A failed preparation is still this request's to clean up.
        await this.notifyApprovedPermissionCancelled(approvedCall);
        throw err;
      }
      // Final check: all asynchronous preparation is done, and nothing is awaited from here until
      // the allow reply is returned, so a stop either wins here or the mutation is committed.
      if (this.stopRequested || signal.aborted) {
        if (this.options.onBeforeApprovedPermission) {
          await this.notifyApprovedPermissionCancelled(approvedCall);
        }
        return { outcome: { outcome: 'cancelled' } };
      }
      this.commitApprovedPermission(approvedCall);
      return { outcome: { outcome: 'selected', optionId: matched.optionId } };
    }

    try {
      if (method === 'fs/read_text_file') {
        const parsed = fsReadSchema.safeParse(params);
        if (!parsed.success) throw new AcpRpcError(-32602, 'Invalid fs/read_text_file params');
        const res = await this.broker.readTextFile(parsed.data, { signal });
        this.options.onFileTouch?.(parsed.data.path);
        return res;
      }
      if (method === 'fs/write_text_file') {
        const parsed = fsWriteSchema.safeParse(params);
        if (!parsed.success) throw new AcpRpcError(-32602, 'Invalid fs/write_text_file params');
        const res = await this.broker.writeTextFile(parsed.data, { signal });
        this.options.onFileTouch?.(parsed.data.path);
        return res;
      }
      if (method === 'terminal/create') {
        const parsed = termCreateSchema.safeParse(params);
        if (!parsed.success) throw new AcpRpcError(-32602, 'Invalid terminal/create params');
        return await this.broker.terminalCreate(parsed.data, { signal });
      }
      if (method === 'terminal/output') {
        const parsed = termIdSchema.safeParse(params);
        if (!parsed.success) throw new AcpRpcError(-32602, 'Invalid terminal/output params');
        return this.broker.terminalOutput(parsed.data.terminalId);
      }
      if (method === 'terminal/wait_for_exit') {
        const parsed = termIdSchema.safeParse(params);
        if (!parsed.success) throw new AcpRpcError(-32602, 'Invalid terminal/wait_for_exit params');
        return await this.broker.terminalWaitForExit(parsed.data.terminalId);
      }
      if (method === 'terminal/kill') {
        const parsed = termIdSchema.safeParse(params);
        if (!parsed.success) throw new AcpRpcError(-32602, 'Invalid terminal/kill params');
        return await this.broker.terminalKill(parsed.data.terminalId);
      }
      if (method === 'terminal/release') {
        const parsed = termIdSchema.safeParse(params);
        if (!parsed.success) throw new AcpRpcError(-32602, 'Invalid terminal/release params');
        return await this.broker.terminalRelease(parsed.data.terminalId);
      }
    } catch (err) {
      if (err instanceof WorktreeBrokerError) {
        throw new AcpRpcError(-32001, `Worktree broker blocked: ${err.code}`);
      }
      throw err;
    }

    throw new AcpRpcError(-32601, `Unsupported ACP client method: ${method}`);
  }
}
