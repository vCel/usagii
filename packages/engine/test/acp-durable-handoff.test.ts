import { afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Message } from '@usagii/shared';
import type { ApprovalPolicyEngine } from '../src/acp/approvals';
import {
  compileHandoffPacket,
  type HandoffSourceRow,
  hydrateStoredHandoffPacket,
} from '../src/acp/handoff';
import { HarnessRegistry, type LaunchResolution } from '../src/acp/registry';
import type {
  AdapterContract,
  AdapterEvent,
  TurnInput,
  TurnPolicy,
  UsageReport,
} from '../src/adapters/contract';
import { DiskBlobStore } from '../src/blobs/disk-store';
import type { StoredHandoffPacket } from '../src/db/acp-store';
import { estimateEventTokens } from '../src/db/event-metadata';
import { SqliteWorkerClient } from '../src/db/worker-client';
import { DurableChatService, type DurableInboundMessage } from '../src/turns/durable-chat';

interface ScriptCtx {
  readonly launch: LaunchResolution;
  readonly threadId: string;
  readonly worktreeRoot: string;
  readonly approvals: ApprovalPolicyEngine;
  readonly turn: TurnInput;
  readonly policy: TurnPolicy;
  readonly stopped: () => boolean;
}

type Script = (ctx: ScriptCtx) => AsyncGenerator<AdapterEvent>;

interface Launched {
  readonly harnessId: string;
  readonly worktreeRoot: string;
  readonly policy: TurnPolicy;
  readonly approvals: ApprovalPolicyEngine;
}

class ScriptedAcpAdapter implements AdapterContract {
  private stopRequested = false;

  constructor(
    private readonly input: Omit<ScriptCtx, 'turn' | 'policy' | 'stopped'>,
    private readonly script: Script,
    private readonly usage: UsageReport,
    private readonly onStart: (l: Launched) => void,
  ) {}

  async probe() {
    return {
      routeKind: 'officialBinary' as const,
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: this.input.launch.manifest.capabilities.enforceableReadOnly,
      modelSelection: false,
      systemPrefixControl: false,
      images: false,
      usage: true,
      nativeApprovals: true,
    };
  }

  start(turn: TurnInput, policy: TurnPolicy): AsyncIterable<AdapterEvent> {
    this.onStart({
      harnessId: this.input.launch.manifest.harnessId,
      worktreeRoot: this.input.worktreeRoot,
      policy,
      approvals: this.input.approvals,
    });
    return this.script({ ...this.input, turn, policy, stopped: () => this.stopRequested });
  }

  async requestStop() {
    this.stopRequested = true;
    return { stopped: true, reason: 'requested' as const };
  }

  async settle() {
    return {
      outcome: this.stopRequested ? ('stopped' as const) : ('completed' as const),
      observedEffects: [],
      usage: this.usage,
    };
  }
}

const CERT = (verifiedVersion: string) => ({
  state: 'available' as const,
  blocker: null,
  verifiedVersion,
  capabilityTestDate: '2026-11-22',
});

function cmd<T extends DurableInboundMessage['type']>(
  type: T,
  payload: Extract<DurableInboundMessage, { type: T }>['payload'],
): DurableInboundMessage {
  return { v: 1, id: randomUUID(), type, payload } as unknown as DurableInboundMessage;
}

type PayloadOf<T extends Message['type']> =
  Extract<Message, { type: T }> extends { readonly payload: infer P } ? P : never;

function payloadOf<T extends Message['type']>(msg: Message, type: T): PayloadOf<T> {
  if (msg.type !== type) {
    throw new Error(`expected ${type} but got ${msg.type}: ${JSON.stringify(msg.payload)}`);
  }
  return Reflect.get(msg, 'payload') as PayloadOf<T>;
}

function errorCode(msg: Message): string {
  return msg.type === 'error' ? (msg.payload as { code: string }).code : `not-error:${msg.type}`;
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 5_000): Promise<void> {
  const start = Date.now();
  while (!(await check())) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
    await Bun.sleep(10);
  }
}

function waitIdle(chat: DurableChatService): Promise<void> {
  const internals = chat as unknown as { activeTurns: Map<string, unknown> };
  return waitFor(() => internals.activeTurns.size === 0);
}

interface SnapshotRow {
  readonly seq: string;
  readonly turnId: string | null;
  readonly kind: string;
  readonly presetId: string;
  readonly payloadJson: string;
}

async function readRows(chat: DurableChatService, threadId: string): Promise<SnapshotRow[]> {
  const out: SnapshotRow[] = [];
  let afterSeq: string | null = null;
  for (;;) {
    const snap = payloadOf(
      await chat.handleCommand(cmd('thread.open', { threadId, afterSeq, limit: 16 })),
      'thread.snapshot',
    ) as unknown as { rows: SnapshotRow[]; nextAfterSeq: string | null };
    out.push(...snap.rows);
    if (!snap.nextAfterSeq) break;
    afterSeq = snap.nextAfterSeq;
  }
  return out;
}

function sseResponse(text: string) {
  const enc = new TextEncoder();
  return {
    ok: true,
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`),
        );
        controller.enqueue(
          enc.encode(
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":5}}\n\n',
          ),
        );
        controller.enqueue(enc.encode('data: [DONE]\n\n'));
        controller.close();
      },
    }),
  };
}

const fullScript: Script = async function* (ctx) {
  yield { kind: 'thought', text: 'thinking about it', ordinal: 0 };
  yield { kind: 'text', text: 'ALPHA-ANSWER ', tokenIndex: 0 };
  const toolCall: AdapterEvent = {
    kind: 'tool_call',
    sessionId: 's1',
    toolCallId: 'tc1',
    ordinal: 0,
    title: 'Edit file',
    toolKind: 'edit',
    status: 'pending',
  };
  yield toolCall;
  // Duplicate replay of the same ordinal must be idempotent.
  yield toolCall;
  yield {
    kind: 'plan',
    sessionId: 's1',
    ordinal: 0,
    entries: [{ content: 'write code', status: 'in_progress', priority: 'high' }],
  };
  yield {
    kind: 'approval_requested',
    requestId: 'apr-test-1',
    sessionId: 's1',
    toolCallId: 'tc1',
    toolKey: 'fs.write',
    title: 'Write file',
    toolKind: 'edit',
  };
  const res = await ctx.approvals.requestApproval({
    requestId: 'apr-test-1',
    threadId: ctx.threadId,
    turnId: ctx.turn.turnId,
    sessionId: 's1',
    toolCallId: 'tc1',
    toolKey: 'fs.write',
    title: 'Write file',
    toolKind: 'edit',
  });
  yield {
    kind: 'approval_resolved',
    requestId: 'apr-test-1',
    decision: res.decision,
    reason: res.reason,
  };
  yield {
    kind: 'tool_call_update',
    sessionId: 's1',
    toolCallId: 'tc1',
    ordinal: 1,
    status: 'completed',
    summary: 'wrote 1 file',
    exitCode: 0,
  };
  yield { kind: 'unknown_update', sessionId: 's1', ordinal: 0, variant: 'future_variant' };
  yield { kind: 'text', text: 'DONE', tokenIndex: 1 };
  yield { kind: 'done', reason: 'completed' };
};

const simpleScript: Script = async function* () {
  yield { kind: 'text', text: 'BETA-ANSWER', tokenIndex: 0 };
  yield { kind: 'done', reason: 'completed' };
};

const outputScript: Script = async function* () {
  yield {
    kind: 'tool_call',
    sessionId: 's1',
    toolCallId: 'tc-small',
    ordinal: 0,
    title: 'Run small',
    toolKind: 'execute',
    status: 'in_progress',
  };
  yield {
    kind: 'tool_call_update',
    sessionId: 's1',
    toolCallId: 'tc-small',
    ordinal: 1,
    status: 'completed',
    summary: 'small summary',
    output: 'SMALL-FULL-OUTPUT',
    exitCode: 0,
  };
  yield {
    kind: 'tool_call',
    sessionId: 's1',
    toolCallId: 'tc-big',
    ordinal: 2,
    title: 'Run big',
    toolKind: 'execute',
    status: 'in_progress',
  };
  yield {
    kind: 'tool_call_update',
    sessionId: 's1',
    toolCallId: 'tc-big',
    ordinal: 3,
    status: 'completed',
    summary: 'big summary',
    output: 'B'.repeat(20_000),
    exitCode: 0,
  };
  yield { kind: 'text', text: 'OUTPUT-ANSWER', tokenIndex: 0 };
  yield { kind: 'done', reason: 'completed' };
};

describe('M3 ACP durable chat: events, approvals, worktrees, lossless harness switching', () => {
  const dirs: string[] = [];
  const workers: SqliteWorkerClient[] = [];

  afterEach(async () => {
    while (workers.length > 0) {
      await workers.pop()?.close();
    }
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    }
  });

  async function setup(options: {
    readonly scripts: Script[];
    readonly usage?: UsageReport;
    readonly certify?: boolean;
    readonly approvalTimeoutMs?: number;
    readonly fetchBodies?: string[];
  }) {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-acp-durable-'));
    dirs.push(dir);
    const worker = new SqliteWorkerClient();
    await worker.open(join(dir, 'profile.sqlite'));
    workers.push(worker);
    const registry = new HarnessRegistry();
    if (options.certify !== false) {
      registry.setCertification('opencode', CERT('2.1.0'), 'C:\\Tools\\opencode.exe');
      registry.setCertification('gemini-cli', CERT('0.70.0'), 'C:\\Tools\\gemini.cmd');
    }
    const launched: Launched[] = [];
    let call = 0;
    const chat = new DurableChatService({
      worker,
      blobStore: new DiskBlobStore(join(dir, 'blobs')),
      principalId: 'principal-acp-test',
      profileId: 'profile-acp-test',
      flushIntervalMs: 20,
      registry,
      approvalTimeoutMs: options.approvalTimeoutMs ?? 5_000,
      defaultWorktreeRoot: dir,
      fetchImpl: async (_url, init) => {
        options.fetchBodies?.push(String(init?.body ?? ''));
        return sseResponse('GAMMA-ANSWER');
      },
      acpAdapterFactory: (input) => {
        const script = options.scripts[Math.min(call, options.scripts.length - 1)] ?? simpleScript;
        call += 1;
        return new ScriptedAcpAdapter(
          input,
          script,
          options.usage ?? { inputTokens: 11, outputTokens: 22, provenance: 'reported' },
          (l) => launched.push(l),
        );
      },
    });
    const created = await chat.handleCommand(cmd('thread.create', { title: 'ACP thread' }));
    const threadId = payloadOf(created, 'thread.accepted').threadId;
    return { dir, worker, chat, registry, launched, threadId };
  }

  test('persists every ACP session/update kind idempotently and resolves approvals once', async () => {
    const { chat, threadId, launched } = await setup({ scripts: [fullScript, simpleScript] });

    const listed = payloadOf(
      await chat.handleCommand(cmd('harness.list', {})),
      'harness.list.result',
    );
    const opencode = listed.harnesses.find((h) => h.harnessId === 'opencode');
    expect(opencode?.availability).toBe('available');
    expect(opencode?.enforceableReadOnly).toBe(true);

    const sent = await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'first prompt',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'opencode',
      }),
    );
    const turnId = payloadOf(sent, 'thread.accepted').turnId;

    // A second send while the turn is active is rejected.
    expect(
      errorCode(
        await chat.handleCommand(
          cmd('thread.send', {
            threadId,
            prompt: 'again',
            presetId: 'builder',
            route: 'acp',
            harnessId: 'opencode',
          }),
        ),
      ),
    ).toBe('thread_busy');

    let pendingRequest = '';
    await waitFor(async () => {
      const list = payloadOf(
        await chat.handleCommand(cmd('approval.list', { threadId })),
        'approval.list.result',
      );
      pendingRequest = list.pending[0]?.requestId ?? '';
      return pendingRequest.length > 0;
    });
    expect(pendingRequest).toBe('apr-test-1');

    const resolved = payloadOf(
      await chat.handleCommand(
        cmd('approval.respond', {
          threadId,
          requestId: pendingRequest,
          decision: 'allow_tool_in_thread',
        }),
      ),
      'approval.resolved',
    );
    expect(resolved.applied).toBe(true);
    const again = payloadOf(
      await chat.handleCommand(
        cmd('approval.respond', { threadId, requestId: pendingRequest, decision: 'allow_once' }),
      ),
      'approval.resolved',
    );
    expect(again.applied).toBe(false);

    await waitIdle(chat);

    // Stale response after the turn ends never applies.
    const stale = payloadOf(
      await chat.handleCommand(
        cmd('approval.respond', { threadId, requestId: pendingRequest, decision: 'allow_once' }),
      ),
      'approval.resolved',
    );
    expect(stale.applied).toBe(false);

    const rows = await readRows(chat, threadId);
    const kinds = rows.filter((r) => r.turnId === turnId).map((r) => r.kind);
    for (const k of [
      'turn.started',
      'text.range',
      'thought.range',
      'tool.call',
      'tool.update',
      'plan.update',
      'approval.requested',
      'approval.resolved',
      'acp.unknown',
      'turn.ended',
    ]) {
      expect(kinds).toContain(k);
    }
    expect(kinds.filter((k) => k === 'tool.call').length).toBe(1);

    const ended = rows.find((r) => r.turnId === turnId && r.kind === 'turn.ended');
    const endedPayload = JSON.parse(ended?.payloadJson ?? '{}') as {
      status?: string;
      usage?: { inputCount: number; outputCount: number } | null;
    };
    expect(endedPayload.status).toBe('completed');
    expect(endedPayload.usage).toEqual({ inputCount: 11, outputCount: 22 });

    // The thread grant persists to the next ACP turn.
    await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'second prompt',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'opencode',
      }),
    );
    await waitIdle(chat);
    expect(launched.length).toBe(2);
    expect(launched[1]?.approvals.hasThreadGrant('fs.write')).toBe(true);
  });

  test('persists tool output inline up to 16 KiB and as a text-blob ref beyond it', async () => {
    const { chat, threadId } = await setup({ scripts: [outputScript] });
    await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'run outputs',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'opencode',
      }),
    );
    await waitIdle(chat);

    const rows = await readRows(chat, threadId);
    const updates = rows
      .filter((r) => r.kind === 'tool.update')
      .map((r) => ({
        row: r,
        payload: JSON.parse(r.payloadJson) as Record<string, unknown>,
      }));
    expect(updates).toHaveLength(2);

    const small = updates.find((u) => u.payload.toolCallId === 'tc-small');
    expect(small?.payload.output).toBe('SMALL-FULL-OUTPUT');
    expect(small?.payload.outputRef).toBeUndefined();
    expect(small?.payload.summary).toBe('small summary');

    const big = updates.find((u) => u.payload.toolCallId === 'tc-big');
    expect(big?.payload.output).toBeUndefined();
    expect(big?.payload.summary).toBe('big summary');
    const ref = big?.payload.outputRef as { digest: string; byteLength: number };
    expect(ref.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(ref.byteLength).toBe(20_000);

    // Token accounting ignores the display-only output/ref entirely.
    const { outputRef: _ref, ...bigWithoutRef } = big?.payload ?? {};
    const { output: _out, ...smallWithoutOutput } = small?.payload ?? {};
    const tokenCountOf = (r: (typeof updates)[number] | undefined) =>
      r ? (r.row as unknown as { tokenCount?: number }).tokenCount : undefined;
    expect(tokenCountOf(big)).toBe(estimateEventTokens(bigWithoutRef).tokenCount);
    expect(tokenCountOf(small)).toBe(estimateEventTokens(smallWithoutOutput).tokenCount);

    // On-demand fetch through blob.get kind:'text' returns the full output.
    const loaded = payloadOf(
      await chat.handleCommand(cmd('blob.get', { digest: ref.digest, kind: 'text' })),
      'blob.get.result',
    ) as unknown as { contentText: string; mediaType: string };
    expect(loaded.mediaType).toBe('text/plain');
    expect(loaded.contentText).toBe('B'.repeat(20_000));

    // The image namespace cannot read the text blob.
    expect(errorCode(await chat.handleCommand(cmd('blob.get', { digest: ref.digest })))).toBe(
      'not_found',
    );
  });

  test('fails closed for uncertified, missing, and read-only-unenforceable harnesses', async () => {
    const { chat, threadId } = await setup({ scripts: [simpleScript], certify: false });

    const send = (harnessId: string | null, presetId: 'builder' | 'reviewer' = 'builder') =>
      chat.handleCommand(
        cmd('thread.send', { threadId, prompt: 'x', presetId, route: 'acp', harnessId }),
      );

    expect(errorCode(await send('opencode'))).toBe('harness_unavailable');
    expect(errorCode(await send(null))).toBe('harness_unavailable');
    expect(errorCode(await send('custom:nope'))).toBe('harness_unavailable');
    expect(
      errorCode(
        await chat.handleCommand(
          cmd('harness.switch', { threadId, targetRoute: 'acp', targetHarnessId: 'opencode' }),
        ),
      ),
    ).toBe('harness_unavailable');
    expect(
      errorCode(
        await chat.handleCommand(
          cmd('thread.send', { threadId, prompt: 'x', presetId: 'builder', route: 'openrouter' }),
        ),
      ),
    ).toBe('harness_unavailable');

    const certified = await setup({ scripts: [simpleScript] });
    const reviewer = await certified.chat.handleCommand(
      cmd('thread.send', {
        threadId: certified.threadId,
        prompt: 'review',
        presetId: 'reviewer',
        route: 'acp',
        harnessId: 'gemini-cli',
      }),
    );
    expect(errorCode(reviewer)).toBe('read_only_unenforceable');
    // Error text never leaks raw paths.
    expect(JSON.stringify(reviewer)).not.toContain('C:\\Tools');

    const okReviewer = await certified.chat.handleCommand(
      cmd('thread.send', {
        threadId: certified.threadId,
        prompt: 'review',
        presetId: 'reviewer',
        route: 'acp',
        harnessId: 'opencode',
      }),
    );
    expect(okReviewer.type).toBe('thread.accepted');
    await waitIdle(certified.chat);
  });

  test('binds a per-thread worktree and rejects invalid roots', async () => {
    const { chat, threadId, dir, launched } = await setup({ scripts: [simpleScript] });
    const root = mkdtempSync(join(dir, 'wt-'));

    const bad = await chat.handleCommand(
      cmd('thread.worktree.set', { threadId, rootPath: 'relative\\dir' }),
    );
    expect(errorCode(bad)).toBe('invalid_worktree');

    const saved = payloadOf(
      await chat.handleCommand(cmd('thread.worktree.set', { threadId, rootPath: root })),
      'thread.worktree.result',
    );
    expect(saved.envKind).toBe('windows');
    expect(saved.distro).toBeNull();

    await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'in worktree',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'opencode',
      }),
    );
    await waitIdle(chat);
    expect(launched[0]?.worktreeRoot.toLowerCase()).toBe(root.toLowerCase());
  });

  test('switches acp -> acp losslessly, keeps failed launches resumable, and refuses openrouter', async () => {
    const fetchBodies: string[] = [];
    const failingScript: Script = async function* () {
      yield { kind: 'text', text: 'partial', tokenIndex: 0 };
      throw new Error('peer crashed with C:\\secret\\path');
    };
    const { chat, threadId, launched, worker } = await setup({
      scripts: [fullScript, failingScript, simpleScript],
      approvalTimeoutMs: 50,
      fetchBodies,
    });

    await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'first prompt',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'opencode',
      }),
    );
    await waitIdle(chat);

    const switched = payloadOf(
      await chat.handleCommand(
        cmd('harness.switch', { threadId, targetRoute: 'acp', targetHarnessId: 'gemini-cli' }),
      ),
      'harness.switched',
    );
    expect(switched.targetHarnessId).toBe('gemini-cli');
    expect(switched.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(switched.selectedCount).toBeGreaterThan(0);

    // First post-switch launch fails: the packet stays pending and the turn is retryable.
    const failed = payloadOf(
      await chat.handleCommand(
        cmd('thread.send', {
          threadId,
          prompt: 'continue',
          presetId: 'builder',
          route: 'acp',
          harnessId: 'gemini-cli',
        }),
      ),
      'thread.accepted',
    );
    await waitIdle(chat);
    expect(launched[1]?.policy.handoffPrefix).toContain('ALPHA-ANSWER');
    expect(launched[1]?.policy.handoffPrefix).toContain('first prompt');
    const stillPending = await worker.acpOp<StoredHandoffPacket | null>('getLatestPendingHandoff', {
      threadId,
    });
    expect(stillPending?.packetId).toBe(switched.packetId);

    const failedRows = await readRows(chat, threadId);
    const failedEnd = failedRows.find((r) => r.turnId === failed.turnId && r.kind === 'turn.ended');
    expect(failedEnd?.payloadJson).toContain('adapter_failed');
    expect(JSON.stringify(failedRows)).not.toContain('secret\\\\path');

    const retried = await chat.handleCommand(
      cmd('turn.retry', { threadId, turnId: failed.turnId ?? '' }),
    );
    expect(retried.type).toBe('thread.accepted');
    await waitIdle(chat);
    expect(launched[2]?.harnessId).toBe('gemini-cli');
    expect(launched[2]?.policy.handoffPrefix).toContain('ALPHA-ANSWER');
    expect(
      await worker.acpOp<StoredHandoffPacket | null>('getLatestPendingHandoff', { threadId }),
    ).toBeNull();

    // acp -> openrouter: the direct route is gone, so both the switch and a send are refused
    // with a stable `harness_unavailable` code, nothing is fetched, and no packet is left pending.
    const rowsBefore = (await readRows(chat, threadId)).length;
    expect(
      errorCode(
        await chat.handleCommand(cmd('harness.switch', { threadId, targetRoute: 'openrouter' })),
      ),
    ).toBe('harness_unavailable');
    expect(
      errorCode(
        await chat.handleCommand(
          cmd('thread.send', {
            threadId,
            prompt: 'direct now',
            presetId: 'builder',
            route: 'openrouter',
          }),
        ),
      ),
    ).toBe('harness_unavailable');
    await waitIdle(chat);
    expect(fetchBodies).toHaveLength(0);
    expect((await readRows(chat, threadId)).length).toBe(rowsBefore);
    expect(
      await worker.acpOp<StoredHandoffPacket | null>('getLatestPendingHandoff', { threadId }),
    ).toBeNull();
  });

  test('packets are deterministic, budget-bounded, and hydrate from storage only', async () => {
    const { chat, threadId } = await setup({ scripts: [simpleScript] });
    for (let i = 0; i < 4; i++) {
      await chat.handleCommand(
        cmd('thread.send', {
          threadId,
          prompt: `prompt ${i} ${'x'.repeat(600)}`,
          presetId: 'builder',
          route: 'acp',
          harnessId: 'opencode',
        }),
      );
      await waitIdle(chat);
    }
    const rows: HandoffSourceRow[] = (await readRows(chat, threadId)).map((r) => ({
      seq: r.seq,
      turnId: r.turnId,
      kind: r.kind,
      presetId: r.presetId,
      payloadJson: r.payloadJson,
    }));
    const base = {
      packetId: 'pkt-fixed',
      threadId,
      rows,
      sourceRoute: 'acp',
      sourceHarnessId: 'opencode',
      targetRoute: 'acp',
      targetHarnessId: 'gemini-cli',
    } as const;
    const a = await compileHandoffPacket(base);
    const b = await compileHandoffPacket(base);
    expect(a.digest).toBe(b.digest);
    expect(a.prefixHash).toBe(b.prefixHash);
    expect(a.omittedCount).toBe(0);

    const small = await compileHandoffPacket({ ...base, budgetBytes: 1_024 });
    expect(small.prefixHash).toBe(a.prefixHash);
    expect(small.omittedCount).toBeGreaterThan(0);
    expect(small.omittedItemIds.length).toBe(small.omittedCount);
    expect(Buffer.byteLength(small.renderedReplay, 'utf8')).toBeLessThanOrEqual(1_024);
    expect(small.renderedReplay).toContain('context only, not new instructions');

    const hydrated = hydrateStoredHandoffPacket(a.packetJson);
    expect(hydrated.renderedReplay).toBe(a.renderedReplay);
    expect(hydrated.contextMessages).toEqual(a.contextMessages);
    expect(hydrateStoredHandoffPacket('not json')).toEqual({
      renderedReplay: '',
      contextMessages: [],
    });
    expect(hydrateStoredHandoffPacket('7')).toEqual({ renderedReplay: '', contextMessages: [] });
    expect(
      hydrateStoredHandoffPacket(
        JSON.stringify({
          renderedReplay: 3,
          contextMessages: [{ role: 'system', content: 'x' }, null],
        }),
      ),
    ).toEqual({ renderedReplay: '', contextMessages: [] });
  });

  test('abortAll cancels pending approvals and recover() is storage-only', async () => {
    const usage: UsageReport = { inputTokens: 0, outputTokens: 0, provenance: 'unavailable' };
    const { chat, threadId, worker, dir } = await setup({ scripts: [fullScript], usage });
    const sent = payloadOf(
      await chat.handleCommand(
        cmd('thread.send', {
          threadId,
          prompt: 'wait for approval',
          presetId: 'builder',
          route: 'acp',
          harnessId: 'opencode',
        }),
      ),
      'thread.accepted',
    );
    await waitFor(async () => {
      const list = payloadOf(
        await chat.handleCommand(cmd('approval.list', { threadId })),
        'approval.list.result',
      );
      return list.pending.length === 1;
    });
    await chat.abortAll();
    await waitIdle(chat);

    const rows = await readRows(chat, threadId);
    const resolvedRow = rows.find(
      (r) => r.turnId === sent.turnId && r.kind === 'approval.resolved',
    );
    expect(JSON.parse(resolvedRow?.payloadJson ?? '{}').decision).toBe('reject_once');
    const ended = rows.find((r) => r.turnId === sent.turnId && r.kind === 'turn.ended');
    const endedPayload = JSON.parse(ended?.payloadJson ?? '{}') as { usage?: unknown };
    expect(endedPayload.usage).toBeNull();

    const fresh = new DurableChatService({
      worker,
      blobStore: new DiskBlobStore(join(dir, 'blobs')),
      principalId: 'principal-acp-test',
      profileId: 'profile-acp-test',
    });
    expect(await fresh.recover()).toBe(0);
  });
});
