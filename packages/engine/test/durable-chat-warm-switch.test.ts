import { afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Message } from '@usagii/shared';
import type { ApprovalPolicyEngine } from '../src/acp/approvals';
import { HarnessRegistry, type LaunchResolution } from '../src/acp/registry';
import type {
  AdapterContract,
  AdapterEvent,
  TurnInput,
  TurnPolicy,
  UsageReport,
} from '../src/adapters/contract';
import { DiskBlobStore } from '../src/blobs/disk-store';
import { HarnessPool } from '../src/context/harness-pool';
import { SqliteWorkerClient } from '../src/db/worker-client';
import {
  type DurableChatOptions,
  DurableChatService,
  type DurableInboundMessage,
} from '../src/turns/durable-chat';

interface CapturedLaunch {
  readonly harnessId: string;
  readonly resumeSessionId?: string;
  readonly onResumeFallback?: () => Promise<string | null>;
  readonly handoffPrefix?: string;
  readonly prompt: string;
  readonly sessionId?: string;
}

class ScriptedSessionAdapter implements AdapterContract {
  readonly sessionId?: string;

  constructor(
    private readonly harnessId: string,
    private readonly replyText: string,
    sessionId: string | undefined,
    private readonly resumeSessionId: string | undefined,
    private readonly onResumeFallback: (() => Promise<string | null>) | undefined,
    private readonly onLaunch: (entry: CapturedLaunch) => void,
  ) {
    this.sessionId = sessionId;
  }

  async probe() {
    return {
      routeKind: 'officialBinary' as const,
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: true,
      modelSelection: false,
      systemPrefixControl: false,
      images: false,
      usage: true,
      nativeApprovals: true,
    };
  }

  async *start(turn: TurnInput, policy: TurnPolicy): AsyncGenerator<AdapterEvent> {
    this.onLaunch({
      harnessId: this.harnessId,
      resumeSessionId: this.resumeSessionId,
      onResumeFallback: this.onResumeFallback,
      handoffPrefix: policy.handoffPrefix,
      prompt: turn.prompt,
      sessionId: this.sessionId,
    });
    yield { kind: 'text', text: this.replyText, tokenIndex: 0 };
  }

  async requestStop() {
    return { stopped: true, reason: 'requested' as const };
  }

  async settle() {
    const usage: UsageReport = { inputTokens: 10, outputTokens: 12, provenance: 'reported' };
    return { outcome: 'completed' as const, observedEffects: [], usage };
  }
}

const CERT = (verifiedVersion: string) => ({
  state: 'available' as const,
  blocker: null,
  verifiedVersion,
  capabilityTestDate: '2026-12-02',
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

async function waitIdle(chat: DurableChatService): Promise<void> {
  const internals = chat as unknown as { activeTurns: Map<string, unknown> };
  const start = Date.now();
  while (internals.activeTurns.size > 0) {
    if (Date.now() - start > 5_000) throw new Error('waitIdle timed out');
    await Bun.sleep(10);
  }
}

function fakeGit(opts: { readonly failDiff?: boolean } = {}) {
  return async (argv: readonly string[]) => {
    if (argv.includes('stash') && argv.includes('create')) {
      return { exitCode: 0, stdout: 'deadbeef00000000000000000000000000000001\n', stderr: '' };
    }
    if (argv.includes('rev-parse') && argv.includes('--abbrev-ref')) {
      return { exitCode: 0, stdout: 'main\n', stderr: '' };
    }
    if (argv.includes('rev-parse')) {
      return { exitCode: 0, stdout: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n', stderr: '' };
    }
    if (argv.includes('ls-files')) {
      return { exitCode: 0, stdout: '', stderr: '' };
    }
    if (argv.includes('diff')) {
      if (opts.failDiff) {
        return { exitCode: 128, stdout: '', stderr: 'fatal: bad revision' };
      }
      return {
        exitCode: 0,
        stdout: 'diff --git a/src/a.ts b/src/a.ts\n@@ -1 +1 @@\n-old\n+new\n',
        stderr: '',
      };
    }
    return { exitCode: 0, stdout: '', stderr: '' };
  };
}

describe('DurableChatService warm-session round trip and fallbacks (R1-R3)', () => {
  const dirs: string[] = [];
  const workers: SqliteWorkerClient[] = [];

  afterEach(async () => {
    while (workers.length > 0) await workers.pop()?.close();
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    }
  });

  async function setup(
    options: { readonly failDiff?: boolean; readonly omitSessionId?: boolean } = {},
  ) {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-warm-switch-'));
    dirs.push(dir);
    const worker = new SqliteWorkerClient();
    await worker.open(join(dir, 'profile.sqlite'));
    workers.push(worker);

    const registry = new HarnessRegistry();
    registry.setCertification('opencode', CERT('2.1.0'), 'C:\\Tools\\opencode.exe');
    registry.setCertification('gemini-cli', CERT('0.70.0'), 'C:\\Tools\\gemini.cmd');

    let clock = 1_700_000_000_000;
    const pool = new HarnessPool({ maxWarm: 2, now: () => clock });
    const launches: CapturedLaunch[] = [];
    let counter = 0;

    const svcOpts = {
      worker,
      blobStore: new DiskBlobStore(join(dir, 'blobs')),
      principalId: 'principal-warm-test',
      profileId: 'profile-warm-test',
      flushIntervalMs: 20,
      registry,
      defaultWorktreeRoot: dir,
      harnessPool: pool,
      handoffGitExec: fakeGit({ failDiff: options.failDiff }),
      acpAdapterFactory: (input: {
        readonly launch: LaunchResolution;
        readonly threadId: string;
        readonly worktreeRoot: string;
        readonly approvals: ApprovalPolicyEngine;
        readonly resumeSessionId?: string;
        readonly onResumeFallback?: () => Promise<string | null>;
      }) => {
        counter += 1;
        const hid = input.launch.manifest.harnessId;
        const sid = options.omitSessionId ? undefined : `sess-${hid}-${counter}`;
        return new ScriptedSessionAdapter(
          hid,
          `ANSWER-${hid}-${counter}`,
          sid,
          input.resumeSessionId,
          input.onResumeFallback,
          (entry) => launches.push(entry),
        );
      },
    } as DurableChatOptions;

    const chat = new DurableChatService(svcOpts);
    const created = await chat.handleCommand(cmd('thread.create', { title: 'Warm thread' }));
    const threadId = payloadOf(created, 'thread.accepted').threadId;

    return {
      chat,
      worker,
      threadId,
      launches,
      advanceClock: (ms: number) => {
        clock += ms;
      },
    };
  }

  test('explicit A -> B -> A resumes A session with warm-session-delta and records strategy', async () => {
    const { chat, worker, threadId, launches } = await setup();

    await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'initial work on A',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'opencode',
      }),
    );
    await waitIdle(chat);
    const firstASession = launches[0]?.sessionId;
    expect(firstASession).toBe('sess-opencode-1');

    const switchToB = payloadOf(
      await chat.handleCommand(
        cmd('harness.switch', { threadId, targetRoute: 'acp', targetHarnessId: 'gemini-cli' }),
      ),
      'harness.switched',
    );
    expect((switchToB as { strategy?: string }).strategy).toBe('lean-snapshot-replay');

    await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'work on B',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'gemini-cli',
      }),
    );
    await waitIdle(chat);

    const switchBackToA = payloadOf(
      await chat.handleCommand(
        cmd('harness.switch', { threadId, targetRoute: 'acp', targetHarnessId: 'opencode' }),
      ),
      'harness.switched',
    );
    expect((switchBackToA as { strategy?: string }).strategy).toBe('warm-session-delta');

    await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'resume on A',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'opencode',
      }),
    );
    await waitIdle(chat);

    const thirdLaunch = launches[2];
    expect(thirdLaunch?.harnessId).toBe('opencode');
    expect(thirdLaunch?.resumeSessionId).toBe(firstASession);
    expect(typeof thirdLaunch?.onResumeFallback).toBe('function');
    expect(thirdLaunch?.handoffPrefix).toContain('<warm_session_delta');
    expect(thirdLaunch?.handoffPrefix).not.toContain('ALPHA-ANSWER');

    const allRows: Array<{ readonly kind: string; readonly payloadJson: string }> = [];
    let afterSeq: string | null = null;
    for (;;) {
      const page: {
        readonly rows: ReadonlyArray<{ readonly kind: string; readonly payloadJson: string }>;
        readonly nextAfterSeq: string | null;
      } = await worker.threadOp('openThreadFull', {
        principalId: 'principal-warm-test',
        threadId,
        afterSeq,
        limit: 16,
      });
      allRows.push(...page.rows);
      if (!page.nextAfterSeq || page.rows.length === 0) break;
      afterSeq = page.nextAfterSeq;
    }
    const handoffRows = allRows
      .filter((e) => e.kind === 'handoff_event' || e.kind === 'context_handoff')
      .map(
        (e) => JSON.parse(e.payloadJson) as { handoff?: { strategy?: string }; strategy?: string },
      );
    expect(handoffRows.length).toBeGreaterThan(0);
    const lastHandoff = handoffRows.at(-1);
    expect(lastHandoff?.handoff?.strategy ?? lastHandoff?.strategy).toBe('warm-session-delta');
  });

  test('implicit A -> B -> A via thread.send resumes A session with warm-session-delta', async () => {
    const { chat, threadId, launches } = await setup();

    await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'start A',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'opencode',
      }),
    );
    await waitIdle(chat);

    await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'switch to B',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'gemini-cli',
      }),
    );
    await waitIdle(chat);

    await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'back to A',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'opencode',
      }),
    );
    await waitIdle(chat);

    expect(launches[2]?.resumeSessionId).toBe(launches[0]?.sessionId);
    expect(launches[2]?.handoffPrefix).toContain('<warm_session_delta');
  });

  test('falls back to lean-snapshot-replay when warm entry expires past TTL', async () => {
    const { chat, threadId, launches, advanceClock } = await setup();

    await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'start A',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'opencode',
      }),
    );
    await waitIdle(chat);

    await chat.handleCommand(
      cmd('harness.switch', { threadId, targetRoute: 'acp', targetHarnessId: 'gemini-cli' }),
    );
    await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'work B',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'gemini-cli',
      }),
    );
    await waitIdle(chat);

    advanceClock(15 * 60_000);

    const switched = payloadOf(
      await chat.handleCommand(
        cmd('harness.switch', { threadId, targetRoute: 'acp', targetHarnessId: 'opencode' }),
      ),
      'harness.switched',
    );
    expect((switched as { strategy?: string }).strategy).toBe('lean-snapshot-replay');

    await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'back A after ttl',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'opencode',
      }),
    );
    await waitIdle(chat);
    expect(launches[2]?.resumeSessionId).toBeUndefined();
  });

  test('falls back to lean-snapshot-replay when git diff fails', async () => {
    const { chat, threadId, launches } = await setup({ failDiff: true });

    await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'start A',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'opencode',
      }),
    );
    await waitIdle(chat);
    await chat.handleCommand(
      cmd('harness.switch', { threadId, targetRoute: 'acp', targetHarnessId: 'gemini-cli' }),
    );
    await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'work B',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'gemini-cli',
      }),
    );
    await waitIdle(chat);

    const switched = payloadOf(
      await chat.handleCommand(
        cmd('harness.switch', { threadId, targetRoute: 'acp', targetHarnessId: 'opencode' }),
      ),
      'harness.switched',
    );
    expect((switched as { strategy?: string }).strategy).toBe('lean-snapshot-replay');

    await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'back A git fail',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'opencode',
      }),
    );
    await waitIdle(chat);
    expect(launches[2]?.resumeSessionId).toBeUndefined();
  });

  test('falls back to lean-snapshot-replay when adapter exposes no sessionId', async () => {
    const { chat, threadId, launches } = await setup({ omitSessionId: true });

    await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'start A',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'opencode',
      }),
    );
    await waitIdle(chat);
    await chat.handleCommand(
      cmd('harness.switch', { threadId, targetRoute: 'acp', targetHarnessId: 'gemini-cli' }),
    );
    await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'work B',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'gemini-cli',
      }),
    );
    await waitIdle(chat);

    const switched = payloadOf(
      await chat.handleCommand(
        cmd('harness.switch', { threadId, targetRoute: 'acp', targetHarnessId: 'opencode' }),
      ),
      'harness.switched',
    );
    expect((switched as { strategy?: string }).strategy).toBe('lean-snapshot-replay');

    await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'back A no session',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'opencode',
      }),
    );
    await waitIdle(chat);
    expect(launches[2]?.resumeSessionId).toBeUndefined();
  });

  test('dormant harness.switch on empty thread omits strategy', async () => {
    const { chat, threadId } = await setup();
    const switched = payloadOf(
      await chat.handleCommand(
        cmd('harness.switch', { threadId, targetRoute: 'acp', targetHarnessId: 'gemini-cli' }),
      ),
      'harness.switched',
    );
    expect((switched as { strategy?: string }).strategy).toBeUndefined();
    expect(Object.hasOwn(switched, 'strategy')).toBe(false);
  });
});
