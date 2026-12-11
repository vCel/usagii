import {
  type AhpEnvelope,
  type AhpErrorCode,
  type ApprovalDecision,
  AUTO_VERIFY_ROW_KIND,
  type AutoVerifyStatus,
  autoVerifyResultPayloadSchema,
  type BlobMediaType,
  type ChecklistItem,
  type CommittedRow,
  type HarnessSummary,
  type HydratedMessagePart,
  type JsonPatchOp,
  modelIdSchema,
  type PendingApprovalItem,
  type PermissionLevel,
  permissionLevelSchema,
  type QueuedFollowUpItem,
  type ReasoningEffort,
  type RewindScope,
  reasoningEffortSchema,
  SafeJsonSchema,
  type SearchHitItem,
  type SendQueueMode,
  type SwitchReplayMode,
  type ThreadFilter,
  type ThreadListItem,
  type ToolOutputRef,
  toolOutputRefSchema,
  UiCapabilityTierSchema,
  UiSpecPatchWirePayloadSchema,
} from '@usagii/shared';
import type { Accessor } from 'solid-js';
import type { AhpClient, AhpDispatchResult } from './ahp-client';
import {
  type ComposerPreferences,
  type ComposerRoute,
  type ComposerStoragePort,
  type ComposerTarget,
  composerTargetKey,
  createLocalStorageComposerPort,
  type HarnessPickerPreferences,
  readComposerPreferences,
  type SavedSessionModel,
} from './composer-preferences';
import { AppearanceIpcError, type ChatSessionIpc, type PayloadOf } from './engine-ipc';
import {
  applyLocalPatchesToBlock,
  applyUiActionResultToBlock,
  applyUiSpecPatchToBlock,
  applyUiTransportErrorToBlock,
  extractSubmittedComponentKey,
  type GenUiBlockState,
  mergeGenUiBlocks,
} from './genui-store';
import {
  createOrderedDraft,
  type DraftPosition,
  failImageSlot,
  type OrderedDraftState,
  reserveImageSlotAt,
  resolveImageSlot,
  toPlainPrompt,
  toWireParts,
} from './ordered-draft';
import { formatAnchoredPassageQuote, type PassageAnchor } from './passage-anchor';
import { createSyncedSignal } from './sync-signal';

export interface HydratedToolCall {
  readonly toolCallId: string;
  readonly title: string;
  readonly toolKind: string;
  readonly status: string;
  readonly summary?: string;
  /** Full tool output when persisted inline (display-only; never sent back as context). */
  readonly fullOutput?: string;
  /** Reference to a large tool output kept in the engine text-blob store; fetch lazily on expand. */
  readonly outputRef?: ToolOutputRef;
  readonly exitCode?: number;
}

export type HydratedActivity =
  | {
      readonly kind: 'thought';
      readonly id: string;
      readonly text: string;
      readonly createdAt?: number;
    }
  | (HydratedToolCall & {
      readonly kind: 'tool';
      readonly id: string;
      readonly createdAt?: number;
      readonly updatedAt?: number;
      readonly paths?: readonly string[];
      readonly query?: string;
      readonly urls?: readonly string[];
      readonly command?: string;
      readonly description?: string;
    });

export interface HydratedPlanEntry {
  readonly content: string;
  readonly status: string;
  readonly priority: string;
}

export interface HydratedApprovalEvent {
  readonly requestId: string;
  readonly toolCallId: string;
  readonly toolKey: string;
  readonly title: string;
  readonly toolKind: string;
  readonly decision?: ApprovalDecision;
  readonly reason?: string;
}

export interface HydratedHandoffNotice {
  readonly packetId: string;
  readonly digest: string;
  readonly selectedCount: number;
  readonly omittedCount: number;
  readonly targetRoute: string;
  readonly targetHarnessId: string | null;
}

/** Latest `auto_verify.result` receipt of one verification attempt (running → passed/failed). */
export interface HydratedAutoVerifyReceipt {
  readonly status: AutoVerifyStatus;
  readonly passed: boolean;
  readonly attempt: number;
  readonly maxRetries: number;
  readonly command: string;
  readonly summary: string;
  readonly willRetry?: boolean;
}

export interface HydratedTurn {
  readonly turnId: string;
  readonly presetId: 'builder' | 'reviewer';
  readonly presetVersion: number;
  readonly route: 'fake' | 'openrouter' | 'acp';
  readonly harnessId: string | null;
  readonly providerId?: string | null;
  readonly startedAt?: number;
  readonly endedAt?: number;
  readonly reasoningDuration?: number;
  readonly model: string;
  readonly effort: ReasoningEffort | null;
  readonly permission: PermissionLevel | null;
  readonly prompt: string;
  readonly parts: readonly HydratedMessagePart[];
  readonly assistantText: string;
  readonly thoughtText: string;
  readonly tools: readonly HydratedToolCall[];
  readonly activity: readonly HydratedActivity[];
  readonly plan: readonly HydratedPlanEntry[];
  readonly approvals: readonly HydratedApprovalEvent[];
  /** `Stop` Auto-Verify receipts, one per verification attempt (absent on older turns). */
  readonly autoVerify?: readonly HydratedAutoVerifyReceipt[];
  readonly handoffs: readonly HydratedHandoffNotice[];
  readonly genUiBlocks?: readonly GenUiBlockState[];
  readonly unknownVariants: readonly string[];
  readonly status: 'open' | 'completed' | 'stopped';
  readonly needsReview: boolean;
  readonly reason: string | null;
  readonly errorCode?: string | null;
  readonly errorMessage?: string | null;
  readonly lastSeq: string;
  readonly byteEnd: number;
}

export interface HydratedThread {
  readonly threadId: string;
  readonly title: string;
  readonly archived: boolean;
  readonly pinned: boolean;
  readonly turns: readonly HydratedTurn[];
}

export interface SavedNote {
  readonly id: string;
  readonly anchor: PassageAnchor;
  readonly createdAt: number;
}

export interface SideChatEntry {
  readonly id: string;
  readonly role: 'user' | 'assistant';
  readonly text: string;
}

export interface SideChatState {
  readonly open: boolean;
  readonly anchor: PassageAnchor | null;
  readonly entries: readonly SideChatEntry[];
}

export interface ChatSessionOptions {
  readonly pollIntervalMs?: number;
  readonly composerStorage?: ComposerStoragePort;
  /**
   * AHP client (desktop). When live, stop, approvals, checklist toggles and AHP-expressible sends
   * go through AHP; v1 stays authoritative for snapshots, streamed text and checklist revisions,
   * and every other case falls back to v1.
   */
  readonly ahp?: AhpClient;
  /** Optional dynamic render mode resolver (`auto` vs `text-only` when visual responses are disabled). */
  readonly renderMode?: () => 'auto' | 'cards' | 'text-only';
}

const AHP_GATE_DECISION: Readonly<
  Record<ApprovalDecision, 'allow' | 'deny' | 'allow_for_session'>
> = {
  allow_once: 'allow',
  reject_once: 'deny',
  allow_tool_in_thread: 'allow_for_session',
};

/** AHP rejection codes in the chat's existing error-code vocabulary. */
const AHP_ERROR_CODE: Readonly<Record<AhpErrorCode, string>> = {
  CONFLICT_STALE_ACTION: 'approval_stale',
  MUTEX_LOCKED: 'thread_busy',
  THREAD_NOT_FOUND: 'not_found',
  INVALID_PERMISSIONS: 'invalid_permissions',
  INTERNAL_ERROR: 'worker_failed',
};

const KNOWN_REFS = ['issue:42', 'pr:7', 'issue:1'] as const;
const EMPTY_DRAFT_KEY = '__empty__';

const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/**
 * Truncates to at most `maxGraphemes` grapheme clusters, never splitting a surrogate pair,
 * ZWJ emoji sequence, flag, or combining cluster (unlike a UTF-16 `slice`).
 */
export function truncateToGraphemes(text: string, maxGraphemes: number): string {
  if (maxGraphemes <= 0) return '';
  let out = '';
  let count = 0;
  for (const part of graphemeSegmenter.segment(text)) {
    if (count >= maxGraphemes) break;
    out += part.segment;
    count += 1;
  }
  return out;
}

type ToolActivity = Extract<HydratedActivity, { kind: 'tool' }>;

const GENERIC_EXECUTE_TITLES = new Set([
  'shell',
  'bash',
  'sh',
  'cmd',
  'powershell',
  'pwsh',
  'terminal',
  'execute',
  'run',
]);

function isGenericToolTitle(title: string | undefined): boolean {
  if (!title) return true;
  return GENERIC_EXECUTE_TITLES.has(title.trim().toLowerCase());
}

function toolActivityMetadata(payload: Record<string, unknown>, previous?: ToolActivity) {
  const record = (value: unknown) =>
    value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
  const text = (value: unknown) =>
    typeof value === 'string' ? value.trim() || undefined : undefined;
  const strings = (value: unknown) =>
    (Array.isArray(value) ? value : [value]).flatMap((entry) => text(entry) ?? []);
  const commandText = (value: unknown): string | undefined => {
    const direct = text(value);
    if (direct) return direct;
    if (Array.isArray(value)) {
      const joined = strings(value).join(' ').trim();
      return joined || undefined;
    }
    return undefined;
  };
  const input = record(payload.rawInput);
  const locations = Array.isArray(payload.locations)
    ? payload.locations.flatMap((location) => strings(record(location)?.path ?? location))
    : [];
  const paths = [
    ...new Set([
      ...locations,
      ...strings(payload.paths),
      ...strings(input?.path ?? input?.filePath ?? input?.paths),
    ]),
  ];
  const urls = [
    ...new Set([...strings(payload.urls), ...strings(input?.url), ...strings(input?.urls)]),
  ];
  return {
    paths: paths.length > 0 ? paths : previous?.paths,
    urls: urls.length > 0 ? urls : previous?.urls,
    query: text(payload.query) ?? text(input?.query) ?? previous?.query,
    command:
      text(payload.command) ??
      // Separate lookups, so an empty `command` cannot shadow a populated `cmd`/`script`.
      commandText(input?.command) ??
      commandText(input?.cmd) ??
      commandText(input?.script) ??
      previous?.command,
    description:
      text(payload.description) ??
      text(input?.description ?? input?.purpose ?? input?.reason) ??
      previous?.description,
  };
}

/** Folds committed journal rows into hydrated turns (exported for tests). */
export function parseRowsIntoTurns(
  rows: readonly CommittedRow[],
  partsByTurn: ReadonlyMap<string, readonly HydratedMessagePart[]>,
  threadId = '',
): HydratedTurn[] {
  interface MutableTurn {
    turnId: string;
    presetId: 'builder' | 'reviewer';
    presetVersion: number;
    route: 'fake' | 'openrouter' | 'acp';
    harnessId: string | null;
    providerId: string | null;
    startedAt?: number;
    endedAt?: number;
    firstThoughtAt?: number;
    lastThoughtAt?: number;
    firstTextAt?: number;
    lastActivityId?: string;
    model: string;
    effort: ReasoningEffort | null;
    permission: PermissionLevel | null;
    prompt: string;
    textChunks: Array<{ startByte: number; text: string }>;
    thoughtChunks: Array<{ startByte: number; text: string }>;
    toolOrder: string[];
    tools: Map<string, HydratedToolCall>;
    activity: Map<string, HydratedActivity>;
    plan: HydratedPlanEntry[];
    approvalOrder: string[];
    approvals: Map<string, HydratedApprovalEvent>;
    autoVerify: Map<number, HydratedAutoVerifyReceipt>;
    handoffs: HydratedHandoffNotice[];
    genUiOrder: string[];
    genUiBlocks: Map<string, GenUiBlockState>;
    unknownVariants: string[];
    status: 'open' | 'completed' | 'stopped';
    needsReview: boolean;
    reason: string | null;
    errorCode: string | null;
    errorMessage: string | null;
    lastSeq: string;
  }

  const order: string[] = [];
  const map = new Map<string, MutableTurn>();

  for (const row of rows) {
    const turnId = row.turnId;
    if (!turnId || !row.kind) continue;

    let payload: Record<string, unknown> = {};
    if (row.payloadJson) {
      try {
        payload = JSON.parse(row.payloadJson) as Record<string, unknown>;
      } catch {
        payload = {};
      }
    }

    if (row.kind === 'turn.started') {
      const agent = (payload.agent ?? {}) as {
        route?: string;
        model?: string;
        harnessId?: string | null;
        providerId?: unknown;
        effort?: unknown;
        permission?: unknown;
      };
      const effort = reasoningEffortSchema.safeParse(agent.effort);
      const permission = permissionLevelSchema.safeParse(agent.permission);
      const existing = map.get(turnId);
      if (!existing) {
        order.push(turnId);
      }
      const nextRoute: 'fake' | 'openrouter' | 'acp' =
        agent.route === 'acp' ? 'acp' : agent.route === 'openrouter' ? 'openrouter' : 'fake';
      map.set(turnId, {
        turnId,
        presetId: row.presetId ?? 'builder',
        presetVersion: row.presetVersion ?? 1,
        route: nextRoute,
        harnessId: typeof agent.harnessId === 'string' ? agent.harnessId : null,
        providerId: typeof agent.providerId === 'string' ? agent.providerId : null,
        startedAt: row.createdAt,
        model: typeof agent.model === 'string' ? agent.model : 'fake-v1',
        effort: effort.success ? effort.data : null,
        permission: permission.success ? permission.data : null,
        prompt: typeof payload.prompt === 'string' ? payload.prompt : '',
        textChunks: existing?.textChunks ?? [],
        thoughtChunks: existing?.thoughtChunks ?? [],
        toolOrder: existing?.toolOrder ?? [],
        tools: existing?.tools ?? new Map(),
        activity: existing?.activity ?? new Map(),
        plan: existing?.plan ?? [],
        approvalOrder: existing?.approvalOrder ?? [],
        approvals: existing?.approvals ?? new Map(),
        autoVerify: existing?.autoVerify ?? new Map(),
        handoffs: existing?.handoffs ?? [],
        genUiOrder: existing?.genUiOrder ?? [],
        genUiBlocks: existing?.genUiBlocks ?? new Map(),
        unknownVariants: existing?.unknownVariants ?? [],
        status: existing?.status ?? 'open',
        needsReview: existing?.needsReview ?? false,
        reason: existing?.reason ?? null,
        errorCode: existing?.errorCode ?? null,
        errorMessage: existing?.errorMessage ?? null,
        lastSeq: row.seq,
      });
      continue;
    }

    const turn = map.get(turnId);
    if (!turn) continue;
    turn.lastSeq = row.seq;

    if (row.kind === 'text.range') {
      const startByte = typeof payload.startByte === 'number' ? payload.startByte : 0;
      const text = typeof payload.text === 'string' ? payload.text : '';
      turn.textChunks.push({ startByte, text });
      if (text && row.createdAt !== undefined) {
        turn.firstTextAt ??= row.createdAt;
      }
    } else if (row.kind === 'thought.range') {
      const startByte = typeof payload.startByte === 'number' ? payload.startByte : 0;
      const text = typeof payload.text === 'string' ? payload.text : '';
      turn.thoughtChunks.push({ startByte, text });
      if (text) {
        const prev = turn.lastActivityId ? turn.activity.get(turn.lastActivityId) : undefined;
        if (prev?.kind === 'thought') {
          turn.activity.set(prev.id, { ...prev, text: prev.text + text });
        } else {
          const id = `thought:${row.seq}`;
          turn.activity.set(id, { kind: 'thought', id, text, createdAt: row.createdAt });
          turn.lastActivityId = id;
        }
      }
      if (text && row.createdAt !== undefined) {
        turn.firstThoughtAt ??= row.createdAt;
        turn.lastThoughtAt = row.createdAt;
      }
    } else if (row.kind === 'tool.call' || row.kind === 'tool.update') {
      const toolCallId = typeof payload.toolCallId === 'string' ? payload.toolCallId : '';
      if (!toolCallId) continue;
      const id = `tool:${toolCallId}`;
      const previous = turn.activity.get(id);
      const previousTool = previous?.kind === 'tool' ? previous : undefined;
      const prev = turn.tools.get(toolCallId);
      if (!prev) turn.toolOrder.push(toolCallId);
      const nextTitle =
        typeof payload.title === 'string' && payload.title.trim().length > 0
          ? !prev?.title || !isGenericToolTitle(payload.title) || isGenericToolTitle(prev.title)
            ? payload.title.trim()
            : prev.title
          : (prev?.title ?? toolCallId);
      const incomingOutput =
        typeof payload.output === 'string' && payload.output.length > 0
          ? payload.output
          : undefined;
      const outputRefParsed = toolOutputRefSchema.safeParse(payload.outputRef);
      const incomingOutputRef = outputRefParsed.success ? outputRefParsed.data : undefined;
      const tool: HydratedToolCall = {
        toolCallId,
        title: nextTitle,
        toolKind:
          typeof payload.toolKind === 'string' ? payload.toolKind : (prev?.toolKind ?? 'other'),
        status:
          typeof payload.status === 'string'
            ? payload.status
            : (prev?.status ?? (row.kind === 'tool.call' ? 'pending' : 'in_progress')),
        summary: typeof payload.summary === 'string' ? payload.summary : prev?.summary,
        // Inline output supersedes any earlier ref; a new ref supersedes earlier inline output.
        // A later update carrying neither keeps the previous full output/ref (old payloads
        // without either field simply leave both undefined).
        ...(incomingOutput !== undefined
          ? { fullOutput: incomingOutput }
          : incomingOutputRef
            ? {}
            : prev?.fullOutput
              ? { fullOutput: prev.fullOutput }
              : {}),
        ...(incomingOutputRef
          ? { outputRef: incomingOutputRef }
          : incomingOutput !== undefined
            ? {}
            : prev?.outputRef
              ? { outputRef: prev.outputRef }
              : {}),
        exitCode: typeof payload.exitCode === 'number' ? payload.exitCode : prev?.exitCode,
      };
      turn.tools.set(toolCallId, tool);
      turn.activity.set(id, {
        ...tool,
        ...toolActivityMetadata(payload, previousTool),
        kind: 'tool',
        id,
        createdAt:
          previousTool?.createdAt ?? (row.kind === 'tool.call' ? row.createdAt : undefined),
        updatedAt: row.createdAt ?? previousTool?.updatedAt,
      });
      turn.lastActivityId = id;
    } else if (row.kind === AUTO_VERIFY_ROW_KIND) {
      const parsed = autoVerifyResultPayloadSchema.safeParse(payload);
      if (parsed.success) {
        const r = parsed.data;
        turn.autoVerify.set(r.attempt, {
          status: r.status,
          passed: r.passed,
          attempt: r.attempt,
          maxRetries: r.maxRetries,
          command: r.command,
          summary: r.summary,
          ...(r.willRetry !== undefined ? { willRetry: r.willRetry } : {}),
        });
      }
    } else if (row.kind === 'plan.update' && Array.isArray(payload.entries)) {
      turn.plan = payload.entries
        .filter((e): e is Record<string, unknown> => Boolean(e) && typeof e === 'object')
        .map((e) => ({
          content: typeof e.content === 'string' ? e.content : '',
          status: typeof e.status === 'string' ? e.status : 'pending',
          priority: typeof e.priority === 'string' ? e.priority : 'medium',
        }))
        .filter((e) => e.content.length > 0);
    } else if (row.kind === 'approval.requested') {
      const requestId = typeof payload.requestId === 'string' ? payload.requestId : '';
      if (!requestId) continue;
      if (!turn.approvals.has(requestId)) {
        turn.approvalOrder.push(requestId);
      }
      const existing = turn.approvals.get(requestId);
      turn.approvals.set(requestId, {
        requestId,
        toolCallId: typeof payload.toolCallId === 'string' ? payload.toolCallId : '',
        toolKey: typeof payload.toolKey === 'string' ? payload.toolKey : '',
        title: typeof payload.title === 'string' ? payload.title : requestId,
        toolKind: typeof payload.toolKind === 'string' ? payload.toolKind : 'other',
        decision: existing?.decision,
        reason: existing?.reason,
      });
    } else if (row.kind === 'approval.resolved') {
      const requestId = typeof payload.requestId === 'string' ? payload.requestId : '';
      if (!requestId) continue;
      if (!turn.approvals.has(requestId)) {
        turn.approvalOrder.push(requestId);
      }
      const existing = turn.approvals.get(requestId);
      const dec = payload.decision;
      const validDecision: ApprovalDecision | undefined =
        dec === 'allow_once' || dec === 'allow_tool_in_thread' || dec === 'reject_once'
          ? dec
          : undefined;
      turn.approvals.set(requestId, {
        requestId,
        toolCallId: existing?.toolCallId ?? '',
        toolKey: existing?.toolKey ?? '',
        title: existing?.title ?? requestId,
        toolKind: existing?.toolKind ?? 'other',
        decision: validDecision,
        reason: typeof payload.reason === 'string' ? payload.reason : undefined,
      });
    } else if (row.kind === 'handoff.packet') {
      const packetId = typeof payload.packetId === 'string' ? payload.packetId : '';
      if (!packetId) continue;
      turn.handoffs.push({
        packetId,
        digest: typeof payload.digest === 'string' ? payload.digest : '',
        selectedCount: typeof payload.selectedCount === 'number' ? payload.selectedCount : 0,
        omittedCount: typeof payload.omittedCount === 'number' ? payload.omittedCount : 0,
        targetRoute: typeof payload.targetRoute === 'string' ? payload.targetRoute : 'acp',
        targetHarnessId:
          typeof payload.targetHarnessId === 'string' ? payload.targetHarnessId : null,
      });
    } else if (row.kind === 'acp.unknown') {
      const variant = typeof payload.variant === 'string' ? payload.variant : 'unknown';
      turn.unknownVariants.push(variant);
    } else if (row.kind === 'ui.spec_patch') {
      const blockId = typeof payload.blockId === 'string' ? payload.blockId : '';
      const tierCheck = UiCapabilityTierSchema.safeParse(payload.sourceTier);
      const parsedWire = UiSpecPatchWirePayloadSchema.safeParse({
        threadId: threadId || '00000000-0000-4000-8000-000000000000',
        turnId,
        blockId,
        sourceTier: tierCheck.success ? tierCheck.data : 'frontier-spec',
        patches: Array.isArray(payload.patches) ? payload.patches : [],
        isComplete: payload.isComplete !== false,
      });
      if (parsedWire.success) {
        if (!turn.genUiBlocks.has(blockId)) {
          turn.genUiOrder.push(blockId);
        }
        turn.genUiBlocks.set(
          blockId,
          applyUiSpecPatchToBlock(turn.genUiBlocks.get(blockId), {
            ...parsedWire.data,
            threadId,
          }),
        );
      }
    } else if (row.kind === 'ui.action_result') {
      const blockId = typeof payload.blockId === 'string' ? payload.blockId : '';
      const existing = blockId ? turn.genUiBlocks.get(blockId) : undefined;
      if (existing && payload.status === 'ok') {
        turn.genUiBlocks.set(
          blockId,
          applyUiActionResultToBlock(
            existing,
            {
              threadId,
              turnId,
              blockId,
              actionId: typeof payload.actionId === 'string' ? payload.actionId : 'hydrated',
              status: 'ok',
            },
            payload.submittedValue,
          ),
        );
      }
    } else if (row.kind === 'turn.ended') {
      turn.endedAt = row.createdAt;
      const status = payload.status;
      turn.status = status === 'stopped' ? 'stopped' : 'completed';
      turn.needsReview = Boolean(payload.needsReview);
      turn.reason = typeof payload.reason === 'string' ? payload.reason : null;
      turn.errorCode = typeof payload.errorCode === 'string' ? payload.errorCode : null;
      turn.errorMessage = typeof payload.errorMessage === 'string' ? payload.errorMessage : null;
    }
  }

  const encoder = new TextEncoder();
  return order.map((turnId) => {
    const t = map.get(turnId);
    if (!t) {
      throw new Error('unreachable');
    }
    const sortedText = [...t.textChunks].sort((a, b) => a.startByte - b.startByte);
    const assistantText = sortedText.map((c) => c.text).join('');
    const sortedThought = [...t.thoughtChunks].sort((a, b) => a.startByte - b.startByte);
    const thoughtText = sortedThought.map((c) => c.text).join('');
    const tools = t.toolOrder
      .map((id) => t.tools.get(id))
      .filter((item): item is HydratedToolCall => item !== undefined);
    const approvals = t.approvalOrder
      .map((id) => t.approvals.get(id))
      .filter((item): item is HydratedApprovalEvent => item !== undefined);
    let reasoningDuration: number | undefined;
    if (t.firstThoughtAt !== undefined) {
      if (t.lastThoughtAt !== undefined && t.lastThoughtAt > t.firstThoughtAt) {
        reasoningDuration = t.lastThoughtAt - t.firstThoughtAt;
      } else if (
        t.firstTextAt !== undefined &&
        t.startedAt !== undefined &&
        t.firstTextAt > t.startedAt
      ) {
        reasoningDuration = t.firstTextAt - t.startedAt;
      } else if (
        t.lastThoughtAt !== undefined &&
        t.startedAt !== undefined &&
        t.lastThoughtAt > t.startedAt
      ) {
        reasoningDuration = t.lastThoughtAt - t.startedAt;
      } else if (t.endedAt !== undefined && t.startedAt !== undefined && t.endedAt > t.startedAt) {
        reasoningDuration = t.endedAt - t.startedAt;
      }
    }
    return {
      turnId: t.turnId,
      presetId: t.presetId,
      presetVersion: t.presetVersion,
      route: t.route,
      harnessId: t.harnessId,
      providerId: t.providerId,
      startedAt: t.startedAt,
      endedAt: t.endedAt,
      reasoningDuration,
      model: t.model,
      effort: t.effort,
      permission: t.permission,
      prompt: t.prompt,
      parts: partsByTurn.get(t.turnId) ?? [],
      assistantText,
      thoughtText,
      tools,
      activity: [...t.activity.values()],
      plan: t.plan,
      approvals,
      ...(t.autoVerify.size > 0
        ? { autoVerify: [...t.autoVerify.values()].sort((a, b) => a.attempt - b.attempt) }
        : {}),
      handoffs: t.handoffs,
      genUiBlocks: t.genUiOrder
        .map((id) => t.genUiBlocks.get(id))
        .filter((item): item is GenUiBlockState => item !== undefined),
      unknownVariants: t.unknownVariants,
      status: t.status,
      needsReview: t.needsReview,
      reason: t.reason,
      errorCode: t.errorCode,
      errorMessage: t.errorMessage,
      lastSeq: t.lastSeq,
      byteEnd: encoder.encode(assistantText).length,
    };
  });
}

export interface ChatSession {
  readonly threads: Accessor<readonly ThreadListItem[]>;
  readonly filter: Accessor<ThreadFilter>;
  readonly activeThreadId: Accessor<string | null>;
  readonly activeThread: Accessor<HydratedThread | null>;
  readonly streamingTextByTurn: Accessor<Readonly<Record<string, string>>>;
  readonly streamingReasoningByTurn?: Accessor<Readonly<Record<string, string>>>;
  readonly searchQuery: Accessor<string>;
  readonly searchHits: Accessor<readonly SearchHitItem[]>;
  readonly preset: Accessor<'builder' | 'reviewer'>;
  readonly setPreset: (preset: 'builder' | 'reviewer') => void;
  readonly route: Accessor<ComposerRoute>;
  readonly setRoute: (route: ComposerRoute) => void;
  readonly harnesses: Accessor<readonly HarnessSummary[]>;
  readonly harnessPicker: Accessor<HarnessPickerPreferences>;
  readonly setHarnessPicker: (preferences: HarnessPickerPreferences) => void;
  readonly selectedHarnessId: Accessor<string | null>;
  readonly setSelectedHarnessId: (harnessId: string | null) => void;
  readonly modelId: Accessor<string | null>;
  readonly setModelId: (modelId: string | null, target?: ComposerTarget) => void;
  /** Custom endpoint of the chosen model on the current target; null = built-in default. */
  readonly providerId: Accessor<string | null>;
  /** Chooses a model and the endpoint it belongs to in one step (D7). */
  readonly setModelSelection: (
    selection: { readonly modelId: string | null; readonly providerId?: string | null },
    target?: ComposerTarget,
  ) => void;
  /** Optional explicit default model/target for newly created sessions (null = use last used). */
  readonly defaultNewSession?: Accessor<SavedSessionModel | null>;
  readonly setDefaultNewSession?: (next: SavedSessionModel | null) => void;
  readonly effort: Accessor<ReasoningEffort>;
  readonly setEffort: (effort: ReasoningEffort) => void;
  readonly permission: Accessor<PermissionLevel | null>;
  readonly setPermission: (permission: PermissionLevel | null) => void;
  readonly isLocalFavorite: (modelId: string, target?: ComposerTarget) => boolean;
  readonly setLocalFavorite: (modelId: string, favorite: boolean, target?: ComposerTarget) => void;
  readonly pendingApprovals: Accessor<readonly PendingApprovalItem[]>;
  /**
   * Re-reads `approval.list` for `threadId` (default: the active thread) and updates
   * `pendingApprovals` when it is still active. For approvals that open without a running turn
   * (user `/spawn:` dispatches), which no AHP gate event announces.
   */
  readonly refreshApprovals: (threadId?: string) => Promise<void>;
  readonly lastHandoff: Accessor<PayloadOf<'harness.switched'> | null>;
  readonly switchReplayOverride: Accessor<SwitchReplayMode | null>;
  readonly setSwitchReplayOverride: (mode: SwitchReplayMode | null) => void;
  readonly currentDraft: Accessor<OrderedDraftState>;
  readonly checklistTurnId: Accessor<string | null>;
  readonly checklistItems: Accessor<readonly ChecklistItem[]>;
  readonly checklistStale: Accessor<boolean>;
  readonly attachments: Accessor<Readonly<Record<string, PayloadOf<'attachment.result'>>>>;
  readonly notes: Accessor<readonly SavedNote[]>;
  readonly highlightedAnchor: Accessor<PassageAnchor | null>;
  readonly thumbsUp: Accessor<Readonly<Record<string, boolean>>>;
  readonly sideChat: Accessor<SideChatState>;
  readonly errorCode: Accessor<string | null>;
  readonly load: () => Promise<void>;
  readonly refreshThreads: () => Promise<void>;
  readonly refreshHarnesses: () => Promise<void>;
  readonly switchThreadHarness: (
    targetRoute: ComposerRoute,
    targetHarnessId?: string | null,
    options?: {
      readonly replayMode?: SwitchReplayMode;
      readonly targetModelId?: string | null;
      readonly targetProviderId?: string | null;
    },
  ) => Promise<boolean>;
  readonly respondToApproval: (requestId: string, decision: ApprovalDecision) => Promise<void>;
  readonly setThreadWorktree: (rootPath: string) => Promise<boolean>;
  readonly setFilter: (next: ThreadFilter) => Promise<void>;
  readonly createAndOpenThread: (title: string) => Promise<string | null>;
  readonly selectThread: (threadId: string) => Promise<void>;
  readonly archiveThread: (threadId: string, archived: boolean) => Promise<void>;
  readonly pinThread: (threadId: string, pinned: boolean) => Promise<void>;
  readonly search: (query: string) => Promise<void>;
  readonly jumpToSearchHit: (hit: SearchHitItem) => Promise<void>;
  readonly updateCurrentDraft: (updater: (prev: OrderedDraftState) => OrderedDraftState) => void;
  /**
   * Updates the draft of a specific thread (`null` = the no-thread draft). Async flows resolve the
   * thread before awaiting and write back here, so a thread switch mid-flight never edits the
   * wrong draft. Optional so lightweight test doubles can omit it (callers fall back).
   */
  readonly updateDraftForThread?: (
    threadId: string | null,
    updater: (prev: OrderedDraftState) => OrderedDraftState,
  ) => void;
  readonly attachImageAsync: (input: {
    readonly mediaType: BlobMediaType;
    readonly width: number;
    readonly height: number;
    readonly contentBase64?: string;
    readonly readBase64?: () => Promise<string>;
    readonly label: string;
    readonly pos?: DraftPosition;
  }) => Promise<void>;
  readonly sendCurrentDraft: (
    effortOverride?: ReasoningEffort,
  ) => Promise<'accepted' | 'rejected' | 'unknown' | undefined>;
  readonly sendMidStream: (mode: SendQueueMode, prompt: string) => Promise<boolean>;
  readonly queuedItems: () => readonly QueuedFollowUpItem[];
  /**
   * `threadId` pins the thread captured when the rewind was requested, so a thread switch while
   * the confirm is open can never send one thread's turn id to another. Defaults to the active one.
   */
  readonly rewindTurn: (
    turnId: string,
    scope?: RewindScope,
    threadId?: string,
  ) => Promise<PayloadOf<'turn.rewind.result'> | null>;
  readonly listQueue: (threadId?: string) => Promise<readonly QueuedFollowUpItem[]>;
  /**
   * Resolves false when the item was already gone (dispatched/cancelled) or the call failed.
   * `threadId` (the item's own thread) defaults to the active thread.
   */
  readonly cancelQueued: (itemId: string, threadId?: string) => Promise<boolean>;
  /** Resolves false when the item was already gone or the call failed. */
  readonly promoteQueued: (itemId: string, threadId?: string) => Promise<boolean>;
  readonly stopActiveTurn: (turnId: string) => Promise<void>;
  readonly retryTurn: (turnId: string) => Promise<void>;
  readonly splitFromTurn: (turnId: string, caretByte: number) => Promise<void>;
  readonly toggleChecklistItem: (
    itemId: string,
    expectedRevision: number,
    checked: boolean,
  ) => Promise<void>;
  readonly refreshChecklist: () => Promise<void>;
  readonly refreshAttachments: (threadId?: string) => Promise<void>;
  readonly grantAttachment: (refId: string) => Promise<void>;
  readonly revokeAttachment: (refId: string) => Promise<void>;
  readonly commentOnPassage: (anchor: PassageAnchor) => void;
  readonly addPassageToNotes: (anchor: PassageAnchor) => void;
  readonly togglePassageThumbsUp: (messageId: string) => void;
  readonly jumpToNote: (note: SavedNote) => Promise<void>;
  /**
   * Lazily fetches the full output behind a tool step's `outputRef` (text blob). Resolves
   * `undefined` when the engine/IPC cannot serve it; callers keep showing `summary`.
   */
  readonly fetchToolOutput?: (ref: ToolOutputRef) => Promise<string | undefined>;
  readonly openSideChat: (anchor: PassageAnchor) => void;
  readonly hideSideChat: () => void;
  readonly discardSideChat: () => void;
  readonly askSideChat: (question: string) => void;
  readonly promoteSideChat: () => Promise<void>;
  readonly genUiBlocksForTurn?: (turnId: string) => readonly GenUiBlockState[];
  readonly submitUiInteraction?: (input: {
    readonly turnId: string;
    readonly blockId: string;
    readonly value: unknown;
  }) => Promise<PayloadOf<'ui_action_result'> | null>;
  readonly dispatchUiLocalPatch?: (input: {
    readonly turnId: string;
    readonly blockId: string;
    readonly patches: readonly JsonPatchOp[];
  }) => void;
  readonly dispose: () => void;
}

/** Reactive workspace session binding per-thread drafts, streaming display, search, grants and Side Chat. */
export function createChatSession(
  ipc: ChatSessionIpc,
  options: ChatSessionOptions = {},
): ChatSession {
  const pollIntervalMs = options.pollIntervalMs ?? 50;

  const [threads, setThreads] = createSyncedSignal<readonly ThreadListItem[]>([]);
  const [filter, setFilterSignal] = createSyncedSignal<ThreadFilter>('active');
  const [activeThreadId, setActiveThreadId] = createSyncedSignal<string | null>(null);
  const [activeThread, setActiveThread] = createSyncedSignal<HydratedThread | null>(null);
  const [streamingTextByTurn, setStreamingTextByTurn] = createSyncedSignal<
    Readonly<Record<string, string>>
  >({});
  const [streamingReasoningByTurn, setStreamingReasoningByTurn] = createSyncedSignal<
    Readonly<Record<string, string>>
  >({});
  const [liveGenUiByTurn, setLiveGenUiByTurn] = createSyncedSignal<
    Readonly<Record<string, readonly GenUiBlockState[]>>
  >({});
  const [queuedByThread, setQueuedByThread] = createSyncedSignal<
    Readonly<Record<string, readonly QueuedFollowUpItem[]>>
  >({});
  // Per-thread queue version, bumped by every `queue.updated` push. A request/reply snapshot
  // (queue.list / cancel / promote) is applied only if no push landed while it was in flight,
  // so an older reply can never overwrite a newer pushed state.
  const queueVersions = new Map<string, number>();
  const queueVersion = (tid: string): number => queueVersions.get(tid) ?? 0;
  const applyQueuePush = (tid: string, items: readonly QueuedFollowUpItem[]): void => {
    queueVersions.set(tid, queueVersion(tid) + 1);
    setQueuedByThread((prev) => ({ ...prev, [tid]: items }));
  };
  const applyQueueReply = (
    tid: string,
    items: readonly QueuedFollowUpItem[],
    versionAtRequest: number,
  ): void => {
    if (queueVersion(tid) !== versionAtRequest) return;
    setQueuedByThread((prev) => ({ ...prev, [tid]: items }));
  };
  const queuedItems = (): readonly QueuedFollowUpItem[] => {
    const tid = activeThreadId();
    return tid ? (queuedByThread()[tid] ?? []) : [];
  };
  let genUiActionSeq = 0;
  const [searchQuery, setSearchQuery] = createSyncedSignal('');
  const [searchHits, setSearchHits] = createSyncedSignal<readonly SearchHitItem[]>([]);
  const [preset, setPreset] = createSyncedSignal<'builder' | 'reviewer'>('builder');
  const composerStorage = options.composerStorage ?? createLocalStorageComposerPort();
  const initialComposer = readComposerPreferences(composerStorage);
  const [composer, setComposer] = createSyncedSignal(initialComposer);
  // readComposerPreferences turns a saved legacy `openrouter` target into `acp` with no harness,
  // and applyHarnesses() then auto-selects the first available harness.
  const [route, setRouteSignal] = createSyncedSignal<ComposerRoute>(
    initialComposer.lastTarget?.route ?? 'fake',
  );
  const [harnesses, setHarnesses] = createSyncedSignal<readonly HarnessSummary[]>([]);
  const [selectedHarnessId, setSelectedHarnessIdSignal] = createSyncedSignal<string | null>(
    initialComposer.lastTarget?.harnessId ?? null,
  );
  const [pendingApprovals, setPendingApprovals] = createSyncedSignal<
    readonly PendingApprovalItem[]
  >([]);
  const [lastHandoff, setLastHandoff] = createSyncedSignal<PayloadOf<'harness.switched'> | null>(
    null,
  );
  const [switchReplayOverride, setSwitchReplayOverride] =
    createSyncedSignal<SwitchReplayMode | null>(null);
  const [checklistTurnId, setChecklistTurnId] = createSyncedSignal<string | null>(null);
  const [checklistItems, setChecklistItems] = createSyncedSignal<readonly ChecklistItem[]>([]);
  const [checklistStale, setChecklistStale] = createSyncedSignal(false);
  const [attachments, setAttachments] = createSyncedSignal<
    Readonly<Record<string, PayloadOf<'attachment.result'>>>
  >({});
  const [notes, setNotes] = createSyncedSignal<readonly SavedNote[]>([]);
  const [highlightedAnchor, setHighlightedAnchor] = createSyncedSignal<PassageAnchor | null>(null);
  const [thumbsUp, setThumbsUp] = createSyncedSignal<Readonly<Record<string, boolean>>>({});
  const [sideChat, setSideChat] = createSyncedSignal<SideChatState>({
    open: false,
    anchor: null,
    entries: [],
  });
  const [errorCode, setErrorCode] = createSyncedSignal<string | null>(null);

  const currentTarget = (): ComposerTarget => ({ route: route(), harnessId: selectedHarnessId() });
  const modelId = () => composer().models[composerTargetKey(currentTarget())] ?? null;
  const providerId = () => composer().providers?.[composerTargetKey(currentTarget())] ?? null;
  const effort = () => composer().effort ?? 'default';
  const permission = () => composer().permission;
  const saveComposer = (next: ComposerPreferences): void => {
    setComposer(next);
    composerStorage.save(next);
  };
  const setRoute = (nextRoute: ComposerRoute): void => {
    setRouteSignal(nextRoute);
    saveComposer({
      ...composer(),
      lastTarget: {
        route: nextRoute,
        harnessId: nextRoute === 'acp' ? selectedHarnessId() : null,
      },
    });
  };
  const setSelectedHarnessId = (nextHarnessId: string | null): void => {
    setSelectedHarnessIdSignal(nextHarnessId);
    if (
      composer().lastTarget?.harnessId === nextHarnessId &&
      composer().lastTarget?.route === route()
    ) {
      return;
    }
    saveComposer({
      ...composer(),
      lastTarget: { route: route(), harnessId: nextHarnessId },
    });
  };
  const defaultNewSession = (): SavedSessionModel | null => composer().defaultNewSession ?? null;
  const setDefaultNewSession = (next: SavedSessionModel | null): void => {
    const { defaultNewSession: _prev, ...rest } = composer();
    saveComposer(next ? { ...rest, defaultNewSession: next } : rest);
  };
  const setModelSelection: ChatSession['setModelSelection'] = (
    selection,
    target = currentTarget(),
  ) => {
    const id = selection.modelId;
    const endpoint = selection.providerId ?? null;
    if (id !== null && !modelIdSchema.safeParse(id).success) return;
    if (endpoint !== null && !/^[A-Za-z0-9._:+-]{1,64}$/.test(endpoint)) return;
    const key = composerTargetKey(target);
    const models = { ...composer().models };
    const providers = { ...(composer().providers ?? {}) };
    if (id === null) delete models[key];
    else models[key] = id;
    if (id === null || endpoint === null) delete providers[key];
    else providers[key] = endpoint;
    saveComposer({ ...composer(), models, providers, lastTarget: target });
  };
  const setModelId: ChatSession['setModelId'] = (id, target = currentTarget()) =>
    setModelSelection({ modelId: id, providerId: null }, target);
  const localFavoriteKey = (id: string, target: ComposerTarget) =>
    JSON.stringify([composerTargetKey(target), id]);
  const isLocalFavorite: ChatSession['isLocalFavorite'] = (id, target = currentTarget()) =>
    composer().favorites[localFavoriteKey(id, target)] === true;
  const setLocalFavorite: ChatSession['setLocalFavorite'] = (
    id,
    favorite,
    target = currentTarget(),
  ) => {
    if (!modelIdSchema.safeParse(id).success) return;
    const key = localFavoriteKey(id, target);
    const favorites = { ...composer().favorites };
    if (favorite) favorites[key] = true;
    else delete favorites[key];
    saveComposer({ ...composer(), favorites });
  };
  const turnSelection = (effortOverride?: ReasoningEffort) => {
    const activeRoute = route();
    const chosenModel = modelId();
    const chosenProvider = providerId();
    const chosenEffort = effortOverride ?? composer().effort;
    const chosenPermission = permission();
    return {
      presetId: preset(),
      route: activeRoute,
      harnessId: activeRoute === 'acp' ? selectedHarnessId() : null,
      ...(chosenModel !== null ? { modelId: chosenModel } : {}),
      ...(chosenModel !== null && chosenProvider !== null && activeRoute !== 'fake'
        ? { providerId: chosenProvider }
        : {}),
      ...(chosenEffort !== null ? { effort: chosenEffort } : {}),
      ...(chosenPermission !== null ? { permission: chosenPermission } : {}),
      ...(options.renderMode ? { renderMode: options.renderMode() } : {}),
    };
  };

  const drafts = new Map<string, OrderedDraftState>();
  const [draftVersion, setDraftVersion] = createSyncedSignal(0);
  const displayBytes = new Map<string, number>();
  const thoughtDisplayBytes = new Map<string, number>();

  let disposed = false;
  let sendingDraft = false;
  let pollHandle: ReturnType<typeof setInterval> | undefined;
  let pollingBusy = false;
  let lastCompletionCheckAt = 0;

  const draftKey = (): string => activeThreadId() ?? EMPTY_DRAFT_KEY;

  const getDraftForKey = (key: string): OrderedDraftState => {
    const existing = drafts.get(key);
    if (existing) return existing;
    const created = createOrderedDraft();
    drafts.set(key, created);
    return created;
  };

  const currentDraft = (): OrderedDraftState => {
    draftVersion();
    return getDraftForKey(draftKey());
  };

  const updateDraftForKey = (
    key: string,
    updater: (prev: OrderedDraftState) => OrderedDraftState,
  ): void => {
    const prev = getDraftForKey(key);
    const next = updater(prev);
    drafts.set(key, next);
    setDraftVersion((v) => v + 1);
  };

  const updateCurrentDraft = (updater: (prev: OrderedDraftState) => OrderedDraftState): void => {
    updateDraftForKey(draftKey(), updater);
  };

  const updateDraftForThread: NonNullable<ChatSession['updateDraftForThread']> = (
    threadId,
    updater,
  ) => {
    updateDraftForKey(threadId ?? EMPTY_DRAFT_KEY, updater);
  };

  const captureError = (err: unknown): void => {
    if (err instanceof AppearanceIpcError) {
      setErrorCode(err.code);
      return;
    }
    setErrorCode('worker_failed');
  };

  const ahp = options.ahp;
  /**
   * True when AHP settled the action (ok, or rejected with its code shown). False means "use
   * v1": not live, invalid input, failed send, or no ACK in time for an idempotent action.
   */
  const ahpSettled = (result: AhpDispatchResult): boolean => {
    if (result.status === 'rejected') {
      setErrorCode(AHP_ERROR_CODE[result.errorCode]);
      return true;
    }
    return result.status === 'ok';
  };

  /** AHP `send_turn` carries only prompt, harness and model; anything more goes over v1. */
  const ahpSendable = (
    selection: ReturnType<typeof turnSelection>,
    parts: readonly { readonly kind: string }[],
  ): { readonly harnessId: string; readonly modelId: string } | null => {
    if (selection.presetId !== 'builder') return null;
    if (selection.providerId !== undefined || selection.permission !== undefined) return null;
    if (selection.effort !== undefined && selection.effort !== 'default') return null;
    if (parts.some((part) => part.kind !== 'text')) return null;
    if (selection.route === 'fake') return { harnessId: 'fake', modelId: 'fake' };
    if (!selection.modelId) return null;
    return selection.harnessId
      ? { harnessId: selection.harnessId, modelId: selection.modelId }
      : null;
  };

  const stopPolling = (): void => {
    if (pollHandle !== undefined) {
      clearInterval(pollHandle);
      pollHandle = undefined;
    }
  };

  const fetchAllThreadRows = async (
    threadId: string,
  ): Promise<{
    title: string;
    archived: boolean;
    pinned: boolean;
    rows: CommittedRow[];
  }> => {
    let afterSeq: string | null = null;
    const allRows: CommittedRow[] = [];
    let title = '';
    let archived = false;
    let pinned = false;

    for (let page = 0; page < 64; page++) {
      const snap = await ipc.openThread(threadId, afterSeq, 16);
      title = snap.title;
      archived = Boolean(snap.archived);
      pinned = Boolean(snap.pinned);
      allRows.push(...snap.rows);
      if (!snap.nextAfterSeq) {
        break;
      }
      afterSeq = snap.nextAfterSeq;
    }
    return { title, archived, pinned, rows: allRows };
  };

  const hydrateAttachmentsForThread = async (
    threadId: string,
    isCurrent = () => !disposed,
  ): Promise<void> => {
    const entries: Record<string, PayloadOf<'attachment.result'>> = {};
    for (const refId of KNOWN_REFS) {
      try {
        entries[refId] = await ipc.readAttachment(threadId, refId);
      } catch {
        entries[refId] = { threadId, refId, granted: false };
      }
    }
    if (isCurrent()) {
      setAttachments(entries);
    }
  };

  let hydrationSelection = 0;
  let requestedThreadId: string | null = null;
  const hydrateThread = async (threadId: string, refreshOnly = false): Promise<void> => {
    if (!refreshOnly) {
      hydrationSelection += 1;
      requestedThreadId = threadId;
    }
    const selection = hydrationSelection;
    const isCurrent = (): boolean =>
      !disposed &&
      selection === hydrationSelection &&
      (!refreshOnly || (activeThreadId() === threadId && requestedThreadId === threadId));
    if (!isCurrent()) return;
    const { title, archived, pinned, rows } = await fetchAllThreadRows(threadId);
    const turnIds = new Set<string>();
    for (const row of rows) {
      if (row.turnId && row.kind === 'turn.started') {
        turnIds.add(row.turnId);
      }
    }

    const partsByTurn = new Map<string, readonly HydratedMessagePart[]>();
    await Promise.all(
      [...turnIds].map(async (turnId) => {
        try {
          const parts = await ipc.getMessageParts(threadId, turnId, 0);
          if (parts.length > 0) {
            partsByTurn.set(turnId, parts);
          }
        } catch {
          // Non-fatal if turn has no parts yet.
        }
      }),
    );

    const turns = parseRowsIntoTurns(rows, partsByTurn, threadId);
    const latestTurn = turns[turns.length - 1] ?? null;
    const nextChecklistTurnId = latestTurn?.turnId ?? null;
    const [checklist, approvals] = await Promise.all([
      nextChecklistTurnId !== null
        ? ipc.getChecklist(threadId, nextChecklistTurnId).catch(() => [])
        : Promise.resolve([]),
      ipc.listApprovals(threadId).catch(() => []),
    ]);

    if (!isCurrent()) return;

    const encoder = new TextEncoder();
    setActiveThreadId(threadId);
    setActiveThread({ threadId, title, archived, pinned, turns });
    setChecklistTurnId(nextChecklistTurnId);
    setChecklistItems(checklist);
    setChecklistStale(false);
    setPendingApprovals(approvals);
    for (const turn of turns) {
      if (turn.status === 'open') {
        const currentLive = streamingTextByTurn()[turn.turnId] ?? turn.assistantText;
        if (encoder.encode(currentLive).length < turn.byteEnd) {
          setStreamingTextByTurn((prev) => ({ ...prev, [turn.turnId]: turn.assistantText }));
          displayBytes.set(turn.turnId, turn.byteEnd);
        }
        const thoughtByteEnd = encoder.encode(turn.thoughtText).length;
        const currentLiveThought = streamingReasoningByTurn()[turn.turnId] ?? turn.thoughtText;
        if (encoder.encode(currentLiveThought).length < thoughtByteEnd) {
          setStreamingReasoningByTurn((prev) => ({ ...prev, [turn.turnId]: turn.thoughtText }));
          thoughtDisplayBytes.set(turn.turnId, thoughtByteEnd);
        }
      } else {
        if (turn.turnId in streamingReasoningByTurn()) {
          setStreamingReasoningByTurn((prev) => {
            const next = { ...prev };
            delete next[turn.turnId];
            return next;
          });
        }
        thoughtDisplayBytes.delete(turn.turnId);
      }
    }

    await hydrateAttachmentsForThread(threadId, isCurrent);
    if (!isCurrent()) return;
    const hasOpenTurn = turns.some((t) => t.status === 'open');
    if (hasOpenTurn) {
      ensurePolling(threadId);
    } else {
      stopPolling();
    }
  };

  const pollActiveTurn = async (threadId: string): Promise<void> => {
    if (disposed || pollingBusy || activeThreadId() !== threadId) {
      return;
    }
    const thread = activeThread();
    const openTurn = thread?.turns.find((t) => t.status === 'open');
    if (!openTurn) {
      stopPolling();
      return;
    }
    pollingBusy = true;
    try {
      const encoder = new TextEncoder();
      const afterByte = displayBytes.get(openTurn.turnId) ?? openTurn.byteEnd;
      const afterThoughtByte =
        thoughtDisplayBytes.get(openTurn.turnId) ?? encoder.encode(openTurn.thoughtText).length;
      const [disp, approvals] = await Promise.all([
        ipc.getTurnDisplay(threadId, openTurn.turnId, afterByte, afterThoughtByte),
        ipc.listApprovals(threadId).catch(() => []),
      ]);
      if (disposed || activeThreadId() !== threadId) return;
      const latestOpenTurn = activeThread()?.turns.find(
        (t) => t.turnId === openTurn.turnId && t.status === 'open',
      );
      if (!latestOpenTurn) return;
      setPendingApprovals(approvals);

      let needsHydrate = false;
      let anyDelta = false;

      if (disp.delivery.kind === 'delta') {
        anyDelta = true;
        const deltaText = disp.delivery.text;
        const deltaBytes = encoder.encode(deltaText).length;
        const nextEnd = disp.delivery.startByte + deltaBytes;
        displayBytes.set(latestOpenTurn.turnId, nextEnd);
        setStreamingTextByTurn((prev) => ({
          ...prev,
          [latestOpenTurn.turnId]: `${prev[latestOpenTurn.turnId] ?? latestOpenTurn.assistantText}${deltaText}`,
        }));
      } else if (disp.delivery.kind === 'reset') {
        displayBytes.delete(latestOpenTurn.turnId);
        setStreamingTextByTurn((prev) => {
          if (!(latestOpenTurn.turnId in prev)) return prev;
          const next = { ...prev };
          delete next[latestOpenTurn.turnId];
          return next;
        });
        needsHydrate = true;
      }

      if (disp.thoughtDelivery?.kind === 'delta') {
        anyDelta = true;
        const deltaThought = disp.thoughtDelivery.text;
        const deltaBytes = encoder.encode(deltaThought).length;
        const nextEnd = disp.thoughtDelivery.startByte + deltaBytes;
        thoughtDisplayBytes.set(latestOpenTurn.turnId, nextEnd);
        setStreamingReasoningByTurn((prev) => ({
          ...prev,
          [latestOpenTurn.turnId]: `${prev[latestOpenTurn.turnId] ?? latestOpenTurn.thoughtText}${deltaThought}`,
        }));
      } else if (disp.thoughtDelivery?.kind === 'reset') {
        thoughtDisplayBytes.delete(latestOpenTurn.turnId);
        setStreamingReasoningByTurn((prev) => {
          if (!(latestOpenTurn.turnId in prev)) return prev;
          const next = { ...prev };
          delete next[latestOpenTurn.turnId];
          return next;
        });
        needsHydrate = true;
      }

      if (needsHydrate) {
        await hydrateThread(threadId);
      } else if (anyDelta) {
        lastCompletionCheckAt = 0;
      } else if (Date.now() - lastCompletionCheckAt >= 1000) {
        // Throttle the persisted-completion recheck. Doing this on every 50ms poll replaces the
        // thread list objects, which recreates sidebar rows (~20x/s): that eats clicks mid-flight
        // and restarts the Running-pill spinner animation on every frame.
        lastCompletionCheckAt = Date.now();
        await hydrateThread(threadId);
        await refreshThreads();
      }
    } catch {
      // Ignore transient poll error; next tick or manual action recovers.
    } finally {
      pollingBusy = false;
    }
  };

  const ensurePolling = (threadId: string): void => {
    stopPolling();
    pollHandle = setInterval(() => {
      void pollActiveTurn(threadId);
    }, pollIntervalMs);
  };

  const applyHarnesses = (list: readonly HarnessSummary[]): void => {
    const currentId = selectedHarnessId();
    const current = list.find((h) => h.harnessId === currentId);
    setHarnesses(list);
    if (current?.availability === 'available') return;

    // The selected harness is missing or unavailable (uninstalled, or a restored target from an
    // older build). Auto-select the first available harness so Send is never silently blocked;
    // this is in-memory only, so the saved target is not overwritten. With nothing available, a
    // listed-but-unavailable harness stays selected (the composer's no-harness alert explains);
    // one missing from the roster is cleared so no phantom tab is shown.
    const nextId = list.find((h) => h.availability === 'available')?.harnessId ?? null;
    if (nextId === null && current !== undefined) return;
    if (nextId !== currentId) {
      setSelectedHarnessIdSignal(nextId);
    }
  };

  const refreshHarnesses = async (): Promise<void> => {
    try {
      const list = await ipc.listHarnesses();
      if (!disposed) {
        applyHarnesses(list);
      }
    } catch (err) {
      captureError(err);
    }
  };

  const switchThreadHarness = async (
    targetRoute: ComposerRoute,
    targetHarnessId?: string | null,
    options?: {
      readonly replayMode?: SwitchReplayMode;
      readonly targetModelId?: string | null;
      readonly targetProviderId?: string | null;
    },
  ): Promise<boolean> => {
    const threadId = activeThreadId();
    if (!threadId) return false;
    try {
      setErrorCode(null);
      const replayMode = options?.replayMode ?? switchReplayOverride() ?? undefined;
      const switched = await ipc.switchHarness({
        threadId,
        targetRoute,
        targetHarnessId: targetHarnessId ?? null,
        ...(replayMode ? { replayMode } : {}),
        ...(options?.targetModelId ? { targetModelId: options.targetModelId } : {}),
        ...(options?.targetProviderId ? { targetProviderId: options.targetProviderId } : {}),
      });
      if (disposed || activeThreadId() !== threadId) return false;
      setLastHandoff(switched);
      setSwitchReplayOverride(null);
      await hydrateThread(threadId);
      return !disposed;
    } catch (err) {
      captureError(err);
      return false;
    }
  };

  const respondToApproval = async (
    requestId: string,
    decision: ApprovalDecision,
  ): Promise<void> => {
    const threadId = activeThreadId();
    if (!threadId) return;
    try {
      setErrorCode(null);
      const before = pendingApprovals();
      const viaAhp = ahp
        ? ahpSettled(
            await ahp.dispatch(
              {
                type: 'approve_gate',
                threadId,
                gateId: requestId,
                decision: AHP_GATE_DECISION[decision],
              },
              {
                apply: () => setPendingApprovals(before.filter((p) => p.requestId !== requestId)),
                rollback: () => setPendingApprovals(before),
              },
            ),
          )
        : false;
      if (!viaAhp) {
        await ipc.respondApproval({ threadId, requestId, decision });
      }
      const pending = await ipc.listApprovals(threadId).catch(() => []);
      if (!disposed) {
        setPendingApprovals(pending);
      }
      await hydrateThread(threadId);
    } catch (err) {
      captureError(err);
    }
  };

  const setThreadWorktree = async (rootPath: string): Promise<boolean> => {
    const threadId = activeThreadId();
    if (!threadId) return false;
    try {
      setErrorCode(null);
      await ipc.setThreadWorktree(threadId, rootPath);
      return true;
    } catch (err) {
      captureError(err);
      return false;
    }
  };

  const refreshThreads = async (): Promise<void> => {
    try {
      const list = await ipc.listThreads(null, 64);
      if (!disposed) {
        // Preserve existing references for unchanged rows so `<For>` in the sidebar does not
        // recreate DOM nodes (which restarts the Running-pill spinner and eats in-flight clicks).
        setThreads((prev) => mergeThreadItems(prev, list.items));
      }
    } catch (err) {
      captureError(err);
    }
  };

  const mergeThreadItems = (
    prev: readonly ThreadListItem[],
    next: readonly ThreadListItem[],
  ): readonly ThreadListItem[] => {
    const byId = new Map(prev.map((item) => [item.threadId, item]));
    return next.map((item) => {
      const old = byId.get(item.threadId);
      if (
        old &&
        old.title === item.title &&
        old.archived === item.archived &&
        old.pinned === item.pinned &&
        old.updatedAt === item.updatedAt &&
        old.activeTurnId === item.activeTurnId
      ) {
        return old;
      }
      return item;
    });
  };

  const load = async (): Promise<void> => {
    try {
      const [currentFilter, list, harnessList] = await Promise.all([
        ipc.getThreadFilter(),
        ipc.listThreads(null, 64),
        ipc.listHarnesses().catch(() => []),
      ]);
      if (disposed) return;
      setFilterSignal(currentFilter);
      setThreads(list.items);
      applyHarnesses(harnessList);

      const firstId = list.items[0]?.threadId;
      if (firstId && !activeThreadId()) {
        await hydrateThread(firstId);
      }
    } catch (err) {
      captureError(err);
    }
  };

  const setFilter = async (next: ThreadFilter): Promise<void> => {
    try {
      setErrorCode(null);
      const saved = await ipc.setThreadFilter(next);
      setFilterSignal(saved);
      await refreshThreads();
    } catch (err) {
      captureError(err);
    }
  };

  const createAndOpenThread = async (title: string): Promise<string | null> => {
    try {
      setErrorCode(null);
      const cleanTitle = title.trim() || 'New conversation';
      const accepted = await ipc.createThread(cleanTitle);
      const pinnedDefault = defaultNewSession();
      if (
        pinnedDefault &&
        (pinnedDefault.route !== 'acp' ||
          harnesses().some(
            (h) => h.harnessId === pinnedDefault.harnessId && h.availability === 'available',
          ))
      ) {
        const harnessId = pinnedDefault.route === 'acp' ? (pinnedDefault.harnessId ?? null) : null;
        setRouteSignal(pinnedDefault.route);
        setSelectedHarnessIdSignal(harnessId);
        if (pinnedDefault.modelId !== undefined) {
          setModelSelection(
            {
              modelId: pinnedDefault.modelId ?? null,
              providerId: pinnedDefault.providerId ?? null,
            },
            { route: pinnedDefault.route, harnessId },
          );
        }
      }
      await refreshThreads();
      await hydrateThread(accepted.threadId);
      return accepted.threadId;
    } catch (err) {
      captureError(err);
      return null;
    }
  };

  const selectThread = async (threadId: string): Promise<void> => {
    try {
      setErrorCode(null);
      await hydrateThread(threadId);
      await listQueue(threadId);
    } catch (err) {
      captureError(err);
    }
  };

  const archiveThread = async (threadId: string, archived: boolean): Promise<void> => {
    try {
      setErrorCode(null);
      await ipc.archiveThread(threadId, archived);
      await refreshThreads();
      if (activeThreadId() === threadId) {
        await hydrateThread(threadId);
      }
    } catch (err) {
      captureError(err);
    }
  };

  const pinThread = async (threadId: string, pinned: boolean): Promise<void> => {
    try {
      setErrorCode(null);
      await ipc.pinThread(threadId, pinned);
      await refreshThreads();
      if (activeThreadId() === threadId) {
        await hydrateThread(threadId);
      }
    } catch (err) {
      captureError(err);
    }
  };

  const search = async (query: string): Promise<void> => {
    setSearchQuery(query);
    if (!query.trim()) {
      setSearchHits([]);
      return;
    }
    try {
      setErrorCode(null);
      const hits = await ipc.searchThreads(query, 20);
      if (!disposed) {
        setSearchHits(hits);
      }
    } catch (err) {
      captureError(err);
    }
  };

  const jumpToSearchHit = async (hit: SearchHitItem): Promise<void> => {
    await selectThread(hit.threadId);
  };

  const attachImageAsync = async (input: {
    readonly mediaType: BlobMediaType;
    readonly width: number;
    readonly height: number;
    readonly contentBase64?: string;
    readonly readBase64?: () => Promise<string>;
    readonly label: string;
    readonly pos?: DraftPosition;
  }): Promise<void> => {
    const key = draftKey();
    let slotId = '';
    updateDraftForKey(key, (prev) => {
      const reserved = reserveImageSlotAt(prev, { label: input.label }, input.pos);
      slotId = reserved.slotId;
      return reserved.state;
    });

    try {
      const base64 = input.contentBase64 ?? (await input.readBase64?.());
      if (!base64) {
        throw new AppearanceIpcError('decode_failed');
      }
      const stored = await ipc.putBlob({
        mediaType: input.mediaType,
        width: input.width,
        height: input.height,
        contentBase64: base64,
      });
      if (disposed) return;
      updateDraftForKey(key, (prev) =>
        resolveImageSlot(prev, slotId, {
          digest: stored.digest,
          mediaType: stored.mediaType,
          width: stored.width,
          height: stored.height,
        }),
      );
    } catch (err) {
      if (disposed) return;
      const code = err instanceof AppearanceIpcError ? err.code : 'upload_failed';
      updateDraftForKey(key, (prev) => failImageSlot(prev, slotId, code));
    }
  };

  const sendCurrentDraft: ChatSession['sendCurrentDraft'] = async (effortOverride) => {
    if (sendingDraft) return 'rejected';
    const keyBefore = draftKey();
    const draft = getDraftForKey(keyBefore);
    const prompt = toPlainPrompt(draft);
    if (!prompt) return 'rejected';

    let parts: ReturnType<typeof toWireParts>;
    try {
      parts = toWireParts(draft);
    } catch {
      setErrorCode('pending_images');
      return 'rejected';
    }

    sendingDraft = true;
    let settledOutcome: 'accepted' | 'unknown' | null = null;
    try {
      setErrorCode(null);
      const selection = turnSelection(effortOverride);
      let targetThreadId = activeThreadId();
      const lastTurn = activeThread()?.turns.at(-1);
      const handoff = lastTurn?.handoffs.at(-1);
      const currentRoute = handoff?.targetRoute ?? lastTurn?.route;
      const currentHarnessId = handoff ? handoff.targetHarnessId : lastTurn?.harnessId;
      if (
        targetThreadId &&
        currentRoute &&
        (currentRoute !== selection.route ||
          (selection.route === 'acp' && currentHarnessId !== selection.harnessId))
      ) {
        if (
          !(await switchThreadHarness(selection.route, selection.harnessId, {
            replayMode: switchReplayOverride() ?? undefined,
            targetModelId: selection.modelId,
            targetProviderId: selection.providerId,
          }))
        ) {
          return 'rejected';
        }
      }
      if (!targetThreadId) {
        const accepted = await ipc.createThread(prompt.slice(0, 64));
        targetThreadId = accepted.threadId;
      }
      let sentViaAhp = false;
      const ahpTurn = ahp ? ahpSendable(selection, parts) : null;
      if (ahp && ahpTurn) {
        const result = await ahp.dispatch({
          type: 'send_turn',
          threadId: targetThreadId,
          prompt,
          ...ahpTurn,
        });
        if (result.status === 'rejected') {
          setErrorCode(AHP_ERROR_CODE[result.errorCode]);
          return 'rejected';
        }
        // No ACK in time: the turn may already have started, so never resend it over v1.
        if (result.status === 'timeout') {
          setErrorCode('ahp_timeout');
          settledOutcome = 'unknown';
          await hydrateThread(targetThreadId);
          return 'unknown';
        }
        sentViaAhp = result.status === 'ok';
      }
      let turnId: string | null = null;
      if (!sentViaAhp) {
        const res = await ipc.sendTurn({
          threadId: targetThreadId,
          prompt,
          ...selection,
          parts,
        });
        turnId = res.turnId;
      }
      settledOutcome = 'accepted';
      drafts.set(keyBefore, createOrderedDraft());
      drafts.set(targetThreadId, createOrderedDraft());
      setDraftVersion((v) => v + 1);
      if (turnId) {
        displayBytes.set(turnId, 0);
        thoughtDisplayBytes.set(turnId, 0);
      }
      await refreshThreads();
      await hydrateThread(targetThreadId);
      return 'accepted';
    } catch (err) {
      captureError(err);
      return settledOutcome ?? 'rejected';
    } finally {
      sendingDraft = false;
    }
  };

  const listQueue: ChatSession['listQueue'] = async (threadIdOverride) => {
    const tid = threadIdOverride ?? activeThreadId();
    if (!tid || !ipc.listQueue) return [];
    const since = queueVersion(tid);
    try {
      const res = await ipc.listQueue(tid);
      applyQueueReply(tid, res.items, since);
      return queuedByThread()[tid] ?? res.items;
    } catch {
      return queuedByThread()[tid] ?? [];
    }
  };

  const sendMidStream: ChatSession['sendMidStream'] = async (mode, prompt) => {
    const clean = prompt.trim();
    const tid = activeThreadId();
    if (!clean || !tid) return false;
    try {
      setErrorCode(null);
      const selection = turnSelection();
      const accepted = await ipc.sendTurn({
        threadId: tid,
        prompt: clean,
        ...selection,
        queueMode: mode,
      });
      // The turn can end just before this send lands; the engine then starts a fresh turn
      // instead of buffering (no `queue.updated`, `firstSeq` past the `'0'` buffered marker).
      // Hydrate like a regular send so that turn shows up and streams.
      if (accepted.firstSeq !== '0') {
        if (accepted.turnId) {
          displayBytes.set(accepted.turnId, 0);
          thoughtDisplayBytes.set(accepted.turnId, 0);
        }
        await refreshThreads();
        await hydrateThread(tid);
        return true;
      }
      // No follow-up queue.list: the engine pushes `queue.updated` for the enqueue, and a
      // racing list reply could only be older than that push. Clients without the push
      // channel still refresh explicitly.
      if (!ipc.subscribeQueue) await listQueue(tid);
      return true;
    } catch (err) {
      captureError(err);
      return false;
    }
  };

  const cancelQueued: ChatSession['cancelQueued'] = async (itemId, threadId) => {
    const tid = threadId ?? activeThreadId();
    if (!tid || !ipc.cancelQueued) return false;
    const since = queueVersion(tid);
    try {
      setErrorCode(null);
      const res = await ipc.cancelQueued(tid, itemId);
      applyQueueReply(tid, res.items, since);
      return res.changed ?? true;
    } catch (err) {
      captureError(err);
      return false;
    }
  };

  const promoteQueued: ChatSession['promoteQueued'] = async (itemId, threadId) => {
    const tid = threadId ?? activeThreadId();
    if (!tid || !ipc.promoteQueued) return false;
    const since = queueVersion(tid);
    try {
      setErrorCode(null);
      const res = await ipc.promoteQueued(tid, itemId);
      applyQueueReply(tid, res.items, since);
      return res.changed ?? true;
    } catch (err) {
      captureError(err);
      return false;
    }
  };

  const rewindTurn: ChatSession['rewindTurn'] = async (turnId, scope, threadId) => {
    const tid = threadId ?? activeThreadId();
    if (!tid || !ipc.rewindTurn) return null;
    try {
      setErrorCode(null);
      return await ipc.rewindTurn({
        threadId: tid,
        turnId,
        ...(scope ? { scope } : {}),
      });
    } catch (err) {
      captureError(err);
      return null;
    }
  };

  const stopActiveTurn = async (turnId: string): Promise<void> => {
    const threadId = activeThreadId();
    if (!threadId) return;
    try {
      setErrorCode(null);
      const viaAhp = ahp ? ahpSettled(await ahp.dispatch({ type: 'abort_turn', threadId })) : false;
      if (!viaAhp) {
        await ipc.stopTurn(threadId, turnId);
      }
      await hydrateThread(threadId);
      await refreshThreads();
    } catch (err) {
      captureError(err);
    }
  };

  const retryTurn = async (turnId: string): Promise<void> => {
    const threadId = activeThreadId();
    if (!threadId) return;
    try {
      setErrorCode(null);
      const res = await ipc.retryTurn(threadId, turnId);
      if (res.turnId) {
        displayBytes.set(res.turnId, 0);
        thoughtDisplayBytes.set(res.turnId, 0);
      }
      await hydrateThread(threadId);
      await refreshThreads();
    } catch (err) {
      captureError(err);
    }
  };

  const splitFromTurn = async (turnId: string, caretByte: number): Promise<void> => {
    const threadId = activeThreadId();
    if (!threadId) return;
    try {
      setErrorCode(null);
      const split = await ipc.splitTurn(threadId, turnId, caretByte);
      await refreshThreads();
      await hydrateThread(split.threadId);
    } catch (err) {
      captureError(err);
    }
  };

  const toggleChecklistItem = async (
    itemId: string,
    expectedRevision: number,
    checked: boolean,
  ): Promise<void> => {
    const threadId = activeThreadId();
    const turnId = checklistTurnId();
    if (!threadId || !turnId) return;
    try {
      setErrorCode(null);
      const before = checklistItems();
      const viaAhp = ahp
        ? ahpSettled(
            await ahp.dispatch(
              { type: 'toggle_checklist', threadId, checklistItemId: itemId, completed: checked },
              {
                apply: () =>
                  setChecklistItems(
                    before.map((item) => (item.itemId === itemId ? { ...item, checked } : item)),
                  ),
                rollback: () => setChecklistItems(before),
              },
            ),
          )
        : false;
      if (viaAhp) {
        // Last-write-wins on the engine; v1 stays authoritative for the new revision.
        setChecklistStale(false);
        await refreshChecklist();
        return;
      }
      const res = await ipc.toggleChecklist({
        threadId,
        turnId,
        itemId,
        expectedRevision,
        checked,
      });
      if (res.kind === 'stale') {
        setChecklistStale(true);
        setChecklistItems((prev) =>
          prev.map((item) =>
            item.itemId === itemId
              ? {
                  ...item,
                  revision: res.payload.currentRevision,
                  checked: res.payload.checked,
                }
              : item,
          ),
        );
        return;
      }
      setChecklistStale(false);
      await refreshChecklist();
    } catch (err) {
      captureError(err);
    }
  };

  const refreshChecklist = async (): Promise<void> => {
    const threadId = activeThreadId();
    const turnId = checklistTurnId();
    if (!threadId || !turnId) return;
    try {
      const items = await ipc.getChecklist(threadId, turnId);
      if (!disposed) {
        setChecklistItems(items);
        setChecklistStale(false);
      }
    } catch (err) {
      captureError(err);
    }
  };

  const refreshAttachments = async (explicitThreadId?: string): Promise<void> => {
    const threadId = explicitThreadId ?? activeThreadId();
    if (!threadId) return;
    await hydrateAttachmentsForThread(threadId);
  };

  const grantAttachment = async (refId: string): Promise<void> => {
    try {
      setErrorCode(null);
      await ipc.issueGrant(refId, 'read');
      const threadId = activeThreadId();
      if (threadId) {
        await hydrateThread(threadId);
      }
    } catch (err) {
      captureError(err);
    }
  };

  const revokeAttachment = async (refId: string): Promise<void> => {
    try {
      setErrorCode(null);
      await ipc.revokeGrant(refId);
      const threadId = activeThreadId();
      if (threadId) {
        await hydrateThread(threadId);
      }
    } catch (err) {
      captureError(err);
    }
  };

  const commentOnPassage = (anchor: PassageAnchor): void => {
    const quote = formatAnchoredPassageQuote(anchor);
    updateCurrentDraft((prev) => ({
      ...prev,
      parts: [...prev.parts, { id: `quote-${prev.nextSeq}`, kind: 'text', text: quote }],
      nextSeq: prev.nextSeq + 1,
    }));
  };

  const addPassageToNotes = (anchor: PassageAnchor): void => {
    const id = `note-${anchor.messageId}-${anchor.utf16Start}-${notes().length + 1}`;
    setNotes((prev) => [...prev, { id, anchor, createdAt: Date.now() }]);
  };

  const togglePassageThumbsUp = (messageId: string): void => {
    setThumbsUp((prev) => ({
      ...prev,
      [messageId]: !prev[messageId],
    }));
  };

  const jumpToNote = async (note: SavedNote): Promise<void> => {
    setHighlightedAnchor(note.anchor);
  };

  const openSideChat = (anchor: PassageAnchor): void => {
    setSideChat((prev) => ({
      open: true,
      anchor,
      entries: prev.entries,
    }));
  };

  const hideSideChat = (): void => {
    setSideChat((prev) => ({ ...prev, open: false }));
  };

  const discardSideChat = (): void => {
    setSideChat({ open: false, anchor: null, entries: [] });
  };

  const askSideChat = (question: string): void => {
    const trimmed = question.trim();
    if (!trimmed) return;
    setSideChat((prev) => {
      const nextEntries: SideChatEntry[] = [
        ...prev.entries,
        { id: `sc-u-${prev.entries.length + 1}`, role: 'user', text: trimmed },
        {
          id: `sc-a-${prev.entries.length + 2}`,
          role: 'assistant',
          text: prev.anchor
            ? `Aside on "${truncateToGraphemes(prev.anchor.text, 64)}": ${trimmed}`
            : `Scratch reply: ${trimmed}`,
        },
      ];
      return { ...prev, entries: nextEntries };
    });
  };

  const promoteSideChat = async (): Promise<void> => {
    const state = sideChat();
    const lines: string[] = [];
    if (state.anchor) {
      lines.push(formatAnchoredPassageQuote(state.anchor).trimEnd());
    }
    for (const entry of state.entries) {
      lines.push(`${entry.role === 'user' ? 'Question' : 'Note'}: ${entry.text}`);
    }
    const prompt = lines.join('\n').trim();
    if (!prompt) {
      discardSideChat();
      return;
    }
    const selection = turnSelection();
    let threadId = activeThreadId();
    if (!threadId) {
      threadId = await createAndOpenThread(truncateToGraphemes(prompt, 64));
    }
    if (!threadId) return;
    try {
      await ipc.sendTurn({
        threadId,
        prompt,
        ...selection,
      });
      discardSideChat();
      await refreshThreads();
      await hydrateThread(threadId);
    } catch (err) {
      captureError(err);
    }
  };

  /** One v1 refresh per AHP tick: frames say *what* changed; v1 stays the source of truth. */
  const onAhpEnvelopes = async (envelopes: readonly AhpEnvelope[]): Promise<void> => {
    if (disposed) return;
    const active = activeThreadId();
    let turnChanged = false;
    let gatesChanged = false;
    let checklistChanged = false;
    let otherThreadTurn = false;
    for (const envelope of envelopes) {
      const kind = envelope.payload.kind;
      if (envelope.threadId !== active) {
        if (kind === 'turn.status') otherThreadTurn = true;
        continue;
      }
      if (kind === 'turn.status') turnChanged = true;
      else if (kind === 'gate.status') gatesChanged = true;
      else if (kind === 'checklist.status') checklistChanged = true;
    }
    try {
      if (active && turnChanged) {
        await hydrateThread(active);
      } else if (active) {
        if (gatesChanged) {
          const pending = await ipc.listApprovals(active).catch(() => pendingApprovals());
          if (!disposed && activeThreadId() === active) setPendingApprovals(pending);
        }
        if (checklistChanged) await refreshChecklist();
      }
      if (turnChanged || otherThreadTurn) await refreshThreads();
    } catch (err) {
      captureError(err);
    }
  };

  const unsubscribeAhp = ahp?.subscribe({
    envelopes: (envelopes) => {
      void onAhpEnvelopes(envelopes);
    },
    fullReload: () => {
      const active = activeThreadId();
      if (active) void hydrateThread(active);
      void refreshThreads();
    },
  });

  const genUiBlocksForTurn = (turnId: string): readonly GenUiBlockState[] => {
    const thread = activeThread();
    const currentThreadId = activeThreadId();
    const hydrated = thread?.turns.find((t) => t.turnId === turnId)?.genUiBlocks ?? [];
    const live = (liveGenUiByTurn()[turnId] ?? []).filter(
      (b) => !currentThreadId || b.threadId === currentThreadId,
    );
    return mergeGenUiBlocks(hydrated, live);
  };

  const updateLiveGenUiBlock = (
    turnId: string,
    blockId: string,
    updater: (existing: GenUiBlockState) => GenUiBlockState,
  ): void => {
    const currentList = genUiBlocksForTurn(turnId);
    const existing = currentList.find((b) => b.blockId === blockId);
    if (!existing) return;
    const nextBlock = updater(existing);
    setLiveGenUiByTurn((prev) => {
      const turnList = prev[turnId] ?? currentList;
      const idx = turnList.findIndex((b) => b.blockId === blockId);
      const updated =
        idx >= 0 ? turnList.map((b, i) => (i === idx ? nextBlock : b)) : [...turnList, nextBlock];
      return { ...prev, [turnId]: updated };
    });
  };

  const latestUiActionByBlock = new Map<string, string>();

  const submitUiInteraction = async (input: {
    readonly turnId: string;
    readonly blockId: string;
    readonly value: unknown;
  }): Promise<PayloadOf<'ui_action_result'> | null> => {
    const threadId = activeThreadId();
    if (!threadId || !SafeJsonSchema.safeParse(input.value).success) return null;
    const actionId = `act-${Date.now().toString(36)}-${++genUiActionSeq}`;
    const componentKey = extractSubmittedComponentKey(input.value);
    updateLiveGenUiBlock(input.turnId, input.blockId, (existing) => {
      if (componentKey) {
        return {
          ...existing,
          childSubmissions: {
            ...(existing.childSubmissions ?? {}),
            [componentKey]: {
              status: 'submitting',
              rejectionCode: undefined,
              transportError: undefined,
            },
          },
        };
      }
      return {
        ...existing,
        status: 'submitting',
        rejectionCode: undefined,
        transportError: undefined,
      };
    });

    const blockKey = componentKey
      ? `${input.turnId}:${input.blockId}:${componentKey}`
      : `${input.turnId}:${input.blockId}`;
    latestUiActionByBlock.set(blockKey, actionId);

    let transportFailed = false;
    const result: PayloadOf<'ui_action_result'> = ipc.submitUiInteraction
      ? await ipc
          .submitUiInteraction({
            threadId,
            turnId: input.turnId,
            blockId: input.blockId,
            actionId,
            interaction: { kind: 'submit', value: input.value },
          })
          .catch(() => {
            transportFailed = true;
            return {
              threadId,
              turnId: input.turnId,
              blockId: input.blockId,
              actionId,
              status: 'rejected' as const,
              code: 'invalid_value' as const,
            };
          })
      : {
          threadId,
          turnId: input.turnId,
          blockId: input.blockId,
          actionId,
          status: 'ok',
        };

    if (!disposed && latestUiActionByBlock.get(blockKey) === actionId) {
      if (transportFailed) {
        // Distinguish uncertain IPC transport failure from a confirmed `stale_action`:
        // keep the card retryable and reconcile with the engine via hydrateThread.
        updateLiveGenUiBlock(input.turnId, input.blockId, (existing) =>
          applyUiTransportErrorToBlock(existing, componentKey),
        );
        void hydrateThread(threadId, true).catch(() => undefined);
      } else {
        updateLiveGenUiBlock(input.turnId, input.blockId, (existing) =>
          applyUiActionResultToBlock(existing, result, input.value, componentKey),
        );
        if (result.status === 'ok') {
          void hydrateThread(threadId, true).catch(() => undefined);
        }
      }
    }
    return result;
  };

  const dispatchUiLocalPatch = (input: {
    readonly turnId: string;
    readonly blockId: string;
    readonly patches: readonly JsonPatchOp[];
  }): void => {
    const safePatches = input.patches.filter(
      (op) =>
        (op.path === '/state' || op.path.startsWith('/state/')) &&
        ((op.op !== 'move' && op.op !== 'copy') ||
          op.from === '/state' ||
          op.from.startsWith('/state/')),
    );
    if (safePatches.length === 0) return;
    updateLiveGenUiBlock(input.turnId, input.blockId, (existing) => ({
      ...applyLocalPatchesToBlock(existing, safePatches),
      localSaveError: undefined,
    }));
    const threadId = activeThreadId();
    if (!threadId || !ipc.submitUiInteraction) return;
    const actionId = `loc-${Date.now().toString(36)}-${++genUiActionSeq}`;
    void ipc
      .submitUiInteraction({
        threadId,
        turnId: input.turnId,
        blockId: input.blockId,
        actionId,
        interaction: { kind: 'local', patches: safePatches },
      })
      .then((res) => {
        if (disposed) return;
        if (res.status === 'rejected') {
          updateLiveGenUiBlock(input.turnId, input.blockId, (existing) => ({
            ...existing,
            localSaveError: true,
          }));
        }
      })
      .catch(() => {
        if (disposed) return;
        updateLiveGenUiBlock(input.turnId, input.blockId, (existing) => ({
          ...existing,
          localSaveError: true,
        }));
      });
  };

  const unsubscribeGenUi = ipc.subscribeGenUi?.((payload, frameId) => {
    if (disposed) return;
    setLiveGenUiByTurn((prev) => {
      const existingList = prev[payload.turnId] ?? [];
      const idx = existingList.findIndex(
        (b) => b.blockId === payload.blockId && b.threadId === payload.threadId,
      );
      const nextBlock = applyUiSpecPatchToBlock(
        idx >= 0 ? existingList[idx] : undefined,
        payload,
        frameId,
      );
      const nextList =
        idx >= 0
          ? existingList.map((b, i) => (i === idx ? nextBlock : b))
          : [...existingList, nextBlock];
      return { ...prev, [payload.turnId]: nextList };
    });
  });

  const unsubscribeQueue = ipc.subscribeQueue?.((payload) => {
    if (disposed) return;
    applyQueuePush(payload.threadId, payload.items);
  });

  const dispose = (): void => {
    disposed = true;
    stopPolling();
    unsubscribeAhp?.();
    unsubscribeGenUi?.();
    unsubscribeQueue?.();
  };

  return {
    threads,
    filter,
    activeThreadId,
    activeThread,
    streamingTextByTurn,
    streamingReasoningByTurn,
    searchQuery,
    searchHits,
    preset,
    setPreset,
    route,
    setRoute,
    harnesses,
    harnessPicker: () => composer().harnessPicker,
    setHarnessPicker: (harnessPicker) => saveComposer({ ...composer(), harnessPicker }),
    selectedHarnessId,
    setSelectedHarnessId,
    modelId,
    setModelId,
    providerId,
    setModelSelection,
    defaultNewSession,
    setDefaultNewSession,
    effort,
    setEffort: (value) => saveComposer({ ...composer(), effort: value }),
    permission,
    setPermission: (value) => saveComposer({ ...composer(), permission: value }),
    isLocalFavorite,
    setLocalFavorite,
    pendingApprovals,
    refreshApprovals: async (threadId) => {
      const target = threadId ?? activeThreadId();
      if (!target || disposed) return;
      const pending = await ipc.listApprovals(target).catch(() => null);
      if (pending && !disposed && activeThreadId() === target) setPendingApprovals(pending);
    },
    lastHandoff,
    switchReplayOverride,
    setSwitchReplayOverride,
    currentDraft,
    checklistTurnId,
    checklistItems,
    checklistStale,
    attachments,
    notes,
    highlightedAnchor,
    thumbsUp,
    sideChat,
    errorCode,
    load,
    refreshThreads,
    refreshHarnesses,
    switchThreadHarness,
    respondToApproval,
    setThreadWorktree,
    setFilter,
    createAndOpenThread,
    selectThread,
    archiveThread,
    pinThread,
    search,
    jumpToSearchHit,
    updateCurrentDraft,
    updateDraftForThread,
    attachImageAsync,
    sendCurrentDraft,
    sendMidStream,
    queuedItems,
    rewindTurn,
    listQueue,
    cancelQueued,
    promoteQueued,
    stopActiveTurn,
    retryTurn,
    splitFromTurn,
    toggleChecklistItem,
    refreshChecklist,
    refreshAttachments,
    grantAttachment,
    revokeAttachment,
    fetchToolOutput: async (ref: ToolOutputRef): Promise<string | undefined> => {
      try {
        const loaded = await ipc.getTextBlob?.(ref.digest);
        return loaded?.contentText;
      } catch {
        return undefined;
      }
    },
    commentOnPassage,
    addPassageToNotes,
    togglePassageThumbsUp,
    jumpToNote,
    openSideChat,
    hideSideChat,
    discardSideChat,
    askSideChat,
    promoteSideChat,
    genUiBlocksForTurn,
    submitUiInteraction,
    dispatchUiLocalPatch,
    dispose,
  };
}
