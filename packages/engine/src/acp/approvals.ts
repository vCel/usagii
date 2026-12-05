import { randomUUID } from 'node:crypto';
import type { ApprovalDecision } from '@usagii/shared';

export type ApprovalMode = 'deny' | 'ask' | 'allow';

export interface PendingApprovalRecord {
  readonly requestId: string;
  readonly threadId: string;
  readonly turnId: string;
  readonly sessionId: string;
  readonly toolCallId: string;
  readonly toolKey: string;
  readonly title: string;
  readonly toolKind: string;
}

export interface ApprovalResolution {
  readonly decision: ApprovalDecision;
  readonly optionId: string | null;
  readonly reason: string;
}

interface InternalPending {
  readonly record: PendingApprovalRecord;
  readonly resolve: (res: ApprovalResolution) => void;
  timer?: ReturnType<typeof setTimeout>;
  settled: boolean;
}

/** Observes interactive (pending) requests only; policy auto-decisions never open a gate. */
export interface ApprovalObserver {
  readonly onPending?: (record: PendingApprovalRecord) => void;
  readonly onSettled?: (record: PendingApprovalRecord, resolution: ApprovalResolution) => void;
}

export interface ApprovalPolicyOptions {
  readonly defaultMode?: ApprovalMode;
  readonly timeoutMs?: number;
  readonly initialThreadGrants?: ReadonlySet<string>;
  readonly observer?: ApprovalObserver;
}

/**
 * Engine-owned Deny/Ask/Allow policy and single-resolution latch for ACP
 * `session/request_permission` and worktree mutation authorization (R8).
 */
export class ApprovalPolicyEngine {
  private readonly defaultMode: ApprovalMode;
  private readonly timeoutMs: number;
  private readonly threadToolGrants: Set<string>;
  private readonly pending = new Map<string, InternalPending>();
  private readonly retiredIds = new Set<string>();
  private readonly observer: ApprovalObserver | undefined;

  constructor(options: ApprovalPolicyOptions = {}) {
    this.observer = options.observer;
    this.defaultMode = options.defaultMode ?? 'ask';
    this.timeoutMs = options.timeoutMs ?? 120_000;
    this.threadToolGrants = new Set(options.initialThreadGrants ?? []);
  }

  hasThreadGrant(toolKey: string): boolean {
    return this.threadToolGrants.has(toolKey);
  }

  seedThreadGrants(grants: Iterable<string>): void {
    for (const g of grants) {
      this.threadToolGrants.add(g);
    }
  }

  listPending(threadId?: string): PendingApprovalRecord[] {
    const out: PendingApprovalRecord[] = [];
    for (const entry of this.pending.values()) {
      if (!entry.settled && (!threadId || entry.record.threadId === threadId)) {
        out.push(entry.record);
      }
    }
    return out;
  }

  /** Evaluates non-interactive policy or pauses cleanly on an engine-correlated pending request. */
  requestApproval(
    input: Omit<PendingApprovalRecord, 'requestId'> & { readonly requestId?: string },
    callbacks?: {
      readonly onRequested?: (record: PendingApprovalRecord) => void;
      readonly onResolved?: (requestId: string, resolution: ApprovalResolution) => void;
    },
  ): Promise<ApprovalResolution> {
    const requestId = input.requestId ?? `apr-${randomUUID()}`;
    if (this.pending.has(requestId) || this.retiredIds.has(requestId)) {
      return Promise.resolve({
        decision: 'reject_once',
        optionId: null,
        reason: 'duplicate_or_reused_id',
      });
    }

    if (this.defaultMode === 'deny') {
      const res: ApprovalResolution = {
        decision: 'reject_once',
        optionId: null,
        reason: 'policy_deny',
      };
      this.retiredIds.add(requestId);
      callbacks?.onResolved?.(requestId, res);
      return Promise.resolve(res);
    }

    if (this.threadToolGrants.has(input.toolKey) || this.defaultMode === 'allow') {
      const res: ApprovalResolution = {
        decision: 'allow_once',
        optionId: 'allow_once',
        reason: this.threadToolGrants.has(input.toolKey) ? 'thread_grant' : 'policy_allow',
      };
      this.retiredIds.add(requestId);
      callbacks?.onResolved?.(requestId, res);
      return Promise.resolve(res);
    }

    const record: PendingApprovalRecord = {
      requestId,
      threadId: input.threadId,
      turnId: input.turnId,
      sessionId: input.sessionId,
      toolCallId: input.toolCallId,
      toolKey: input.toolKey,
      title: input.title,
      toolKind: input.toolKind,
    };

    return new Promise<ApprovalResolution>((resolve) => {
      const entry: InternalPending = {
        record,
        settled: false,
        resolve: (res) => {
          resolve(res);
          callbacks?.onResolved?.(requestId, res);
        },
      };

      entry.timer = setTimeout(() => {
        this.settleInternal(requestId, 'reject_once', null, 'timeout');
      }, this.timeoutMs);

      this.pending.set(requestId, entry);
      callbacks?.onRequested?.(record);
      this.notify(() => this.observer?.onPending?.(record));
    });
  }

  /** Resolves a pending request exactly once; unknown/stale/already-resolved IDs fail closed. */
  resolveRequest(
    requestId: string,
    decision: ApprovalDecision,
    threadId?: string,
  ):
    | {
        readonly ok: true;
        readonly record: PendingApprovalRecord;
        readonly resolution: ApprovalResolution;
      }
    | { readonly ok: false; readonly code: 'not_found' | 'already_resolved' } {
    if (this.retiredIds.has(requestId)) {
      return { ok: false, code: 'already_resolved' };
    }
    const entry = this.pending.get(requestId);
    if (!entry || entry.settled) {
      return { ok: false, code: 'not_found' };
    }
    if (threadId && entry.record.threadId !== threadId) {
      return { ok: false, code: 'not_found' };
    }

    if (decision === 'allow_tool_in_thread') {
      this.threadToolGrants.add(entry.record.toolKey);
    }
    const optionId =
      decision === 'reject_once'
        ? 'reject_once'
        : decision === 'allow_tool_in_thread'
          ? 'allow_always'
          : 'allow_once';
    const resolution = this.settleInternal(requestId, decision, optionId, 'user_decision');
    if (!resolution) {
      return { ok: false, code: 'already_resolved' };
    }
    return { ok: true, record: entry.record, resolution };
  }

  /** Cancels a single open approval request with an explicit non-user reason (e.g. subagent stop). */
  cancelRequest(
    requestId: string,
    reason: 'stop' | 'switch' | 'shutdown' | 'timeout' = 'stop',
  ): boolean {
    return this.settleInternal(requestId, 'reject_once', null, reason) !== null;
  }

  /** Cancels every open approval request on abort, timeout, harness switch, or engine shutdown. */
  cancelAllPending(reason: 'stop' | 'switch' | 'shutdown' | 'timeout' = 'stop'): number {
    let count = 0;
    for (const requestId of [...this.pending.keys()]) {
      if (this.settleInternal(requestId, 'reject_once', null, reason)) {
        count += 1;
      }
    }
    return count;
  }

  private settleInternal(
    requestId: string,
    decision: ApprovalDecision,
    optionId: string | null,
    reason: string,
  ): ApprovalResolution | null {
    const entry = this.pending.get(requestId);
    if (!entry || entry.settled) {
      return null;
    }
    entry.settled = true;
    this.pending.delete(requestId);
    this.retiredIds.add(requestId);
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = undefined;
    }
    const resolution: ApprovalResolution = { decision, optionId, reason };
    entry.resolve(resolution);
    this.notify(() => this.observer?.onSettled?.(entry.record, resolution));
    return resolution;
  }

  /** Observer failures never affect the approval latch. */
  private notify(fn: () => void): void {
    try {
      fn();
    } catch {
      // Swallowed by design: observers are best-effort mirrors.
    }
  }
}
