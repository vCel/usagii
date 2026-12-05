import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AhpEnvelope, AhpHandshakeResponse, Message } from '@usagii/shared';
import type { ApprovalPolicyEngine, ApprovalResolution } from '../../src/acp/approvals';
import { HarnessRegistry } from '../../src/acp/registry';
import type { AdapterContract, AdapterEvent, TurnInput } from '../../src/adapters/contract';
import type { ActionArbitrator } from '../../src/ahp/arbitrator';
import { arbitratorLifecycle } from '../../src/ahp/engine-runtime';
import { type AhpService, startAhpService } from '../../src/ahp/service';
import { DiskBlobStore } from '../../src/blobs/disk-store';
import { SqliteWorkerClient } from '../../src/db/worker-client';
import { DurableChatService, type DurableInboundMessage } from '../../src/turns/durable-chat';

const CERT = {
  state: 'available' as const,
  blocker: null,
  verifiedVersion: '9.0.0',
  capabilityTestDate: '2026-11-24',
};

type LaunchMode = 'interactive' | 'quick' | 'crash';

/** interactive: asks for approval and runs until stopped; quick: finishes; crash: throws. */
class ControlledAdapter implements AdapterContract {
  stopRequests = 0;
  approval?: ApprovalResolution;
  private stop!: () => void;
  private readonly stopped = new Promise<void>((resolve) => {
    this.stop = resolve;
  });

  constructor(
    private readonly threadId: string,
    private readonly approvals: ApprovalPolicyEngine,
    private readonly mode: LaunchMode,
  ) {}

  async probe() {
    return {
      routeKind: 'officialBinary' as const,
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: false,
      modelSelection: true,
      systemPrefixControl: false,
      images: false,
      usage: false,
      nativeApprovals: true,
    };
  }

  start(turn: TurnInput): AsyncIterable<AdapterEvent> {
    const self = this;
    return (async function* () {
      if (self.mode === 'crash') {
        throw new Error('harness crashed: api key sk-live-crash expired');
      }
      if (self.mode === 'quick') {
        yield { kind: 'text', text: 'quick', tokenIndex: 0 } as AdapterEvent;
        yield { kind: 'done', reason: 'completed' } as AdapterEvent;
        return;
      }
      self.approval = await self.approvals.requestApproval({
        threadId: self.threadId,
        turnId: turn.turnId,
        sessionId: 's1',
        toolCallId: 'tc1',
        toolKey: 'fs.write',
        title: 'Write file',
        toolKind: 'edit',
      });
      await self.stopped;
      yield { kind: 'done', reason: 'stopped' } as AdapterEvent;
    })();
  }

  async requestStop() {
    this.stopRequests++;
    this.stop();
    return { stopped: true, reason: 'requested' as const };
  }

  async settle() {
    return {
      outcome: 'completed' as const,
      observedEffects: [],
      usage: { inputTokens: 0, outputTokens: 0, provenance: 'unavailable' as const },
    };
  }
}

class PipeClient {
  readonly frames: unknown[] = [];
  private buffer = '';
  private waiters: Array<() => void> = [];
  constructor(private readonly socket: net.Socket) {
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      this.buffer += chunk;
      let i = this.buffer.indexOf('\n');
      while (i !== -1) {
        this.frames.push(JSON.parse(this.buffer.slice(0, i)));
        this.buffer = this.buffer.slice(i + 1);
        i = this.buffer.indexOf('\n');
      }
      for (const wake of this.waiters.splice(0)) wake();
    });
  }
  static connect(path: string): Promise<PipeClient> {
    return new Promise((resolve, reject) => {
      const socket = net.connect(path, () => resolve(new PipeClient(socket)));
      socket.once('error', reject);
    });
  }
  send(frame: unknown): void {
    this.socket.write(`${JSON.stringify(frame)}\n`);
  }
  envelopes(): AhpEnvelope[] {
    return this.frames.filter(Array.isArray).flat() as AhpEnvelope[];
  }
  async until<T>(pick: () => T | undefined, timeoutMs = 3000): Promise<T> {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const found = pick();
      if (found !== undefined) return found;
      if (Date.now() > end) throw new Error(`timed out; frames: ${JSON.stringify(this.frames)}`);
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
        setTimeout(resolve, 20);
      });
    }
  }
  close(): void {
    this.socket.destroy();
  }
}

function cmd(type: string, payload: Record<string, unknown>): DurableInboundMessage {
  return { v: 1, id: randomUUID(), type, payload } as unknown as DurableInboundMessage;
}

function threadIdOf(msg: Message): string {
  if (msg.type !== 'thread.accepted') throw new Error(`unexpected ${JSON.stringify(msg)}`);
  return msg.payload.threadId;
}

const summary = (f: AhpEnvelope) =>
  `${f.payload.kind}${'status' in f.payload ? `:${f.payload.status}` : ''}${
    f.ack ? (f.ack.status === 'ok' ? ' ok' : ` ${f.ack.errorCode}`) : ''
  }`;

describe('AHP wired to the real engine over a named pipe', () => {
  const dirs: string[] = [];
  const workers: SqliteWorkerClient[] = [];
  const services: AhpService[] = [];
  const clients: PipeClient[] = [];

  afterEach(async () => {
    for (const c of clients.splice(0)) c.close();
    for (const s of services.splice(0)) await s.close();
    while (workers.length > 0) await workers.pop()?.close();
    for (const dir of dirs.splice(0)) {
      if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    }
  });

  async function setup(modes: LaunchMode[] = ['interactive', 'quick']) {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-ahp-engine-'));
    dirs.push(dir);
    const dbPath = join(dir, 'profile.sqlite');
    const worker = new SqliteWorkerClient();
    await worker.open(dbPath);
    workers.push(worker);
    const registry = new HarnessRegistry();
    registry.setCertification('opencode', CERT, 'C:\\Tools\\opencode.exe');
    const adapters: ControlledAdapter[] = [];
    let arbitrator: ActionArbitrator | undefined;
    const chat = new DurableChatService({
      worker,
      blobStore: new DiskBlobStore(join(dir, 'blobs')),
      principalId: 'principal-ahp',
      profileId: 'profile-ahp',
      flushIntervalMs: 20,
      registry,
      approvalMode: 'ask',
      defaultWorktreeRoot: dir,
      lifecycle: arbitratorLifecycle(() => arbitrator),
      acpAdapterFactory: (input) => {
        const mode = modes[Math.min(adapters.length, modes.length - 1)] ?? 'quick';
        const adapter = new ControlledAdapter(input.threadId, input.approvals, mode);
        adapters.push(adapter);
        return adapter;
      },
    });
    const threadId = threadIdOf(await chat.handleCommand(cmd('thread.create', { title: 'AHP' })));
    const pipeName = `\\\\.\\pipe\\usagii-ahp-test-${randomUUID()}`;
    const service = await startAhpService({ dbPath, sessionId: 'profile-ahp', pipeName, chat });
    services.push(service);
    arbitrator = service.arbitrator;
    const connect = async (lastServerSeq?: string) => {
      const client = await PipeClient.connect(service.pipeName);
      clients.push(client);
      client.send({
        clientType: 'tauri-desktop',
        clientId: 'window-primary',
        ...(lastServerSeq ? { lastServerSeq } : {}),
      });
      await client.until(() => client.frames.find((f) => !Array.isArray(f)));
      return client;
    };
    return { chat, threadId, adapters, service, connect, dbPath };
  }

  test('turn, gate, mutex, abort and v1 mirroring end to end, then cursor replay', async () => {
    const { chat, threadId, adapters, service, connect } = await setup();
    expect(service.pipeName.endsWith('-ahp-v1')).toBe(true);
    const desk = await connect();
    expect(desk.frames[0]).toEqual({
      connectionId: expect.stringMatching(/^ahp-\d+$/),
      currentServerSeq: '0',
      oldestRetainedSeq: '0',
      needsFullReload: false,
    } satisfies AhpHandshakeResponse);

    const sendTurn = (clientActionId = randomUUID()) =>
      desk.send({
        type: 'send_turn',
        threadId,
        clientActionId,
        prompt: 'top secret prompt text',
        harnessId: 'opencode',
        modelId: 'opencode',
      });

    sendTurn();
    const gate = await desk.until(() =>
      desk.envelopes().find((f) => f.payload.kind === 'gate.status'),
    );
    const gateId = gate.payload.kind === 'gate.status' ? gate.payload.gateId : '';
    expect(gateId.startsWith('apr-')).toBe(true);

    desk.send({
      type: 'approve_gate',
      threadId,
      gateId,
      clientActionId: randomUUID(),
      decision: 'allow',
    });
    await desk.until(() =>
      desk
        .envelopes()
        .find((f) => f.payload.kind === 'gate.status' && f.payload.status === 'approved'),
    );
    expect(adapters[0]?.approval?.decision).toBe('allow_once');

    sendTurn(); // second turn while the first runs
    await desk.until(() => desk.envelopes().find((f) => f.ack?.status === 'rejected'));

    const sentAt = performance.now();
    desk.send({ type: 'abort_turn', threadId, clientActionId: randomUUID() });
    await desk.until(() =>
      desk
        .envelopes()
        .find((f) => f.payload.kind === 'turn.status' && f.payload.status === 'aborted'),
    );
    expect(performance.now() - sentAt).toBeLessThan(250);
    expect(adapters[0]?.stopRequests).toBe(1);

    // Wait for the engine to finish the stopped turn, then start one through the v1 path.
    const internals = chat as unknown as { activeTurns: Map<string, unknown> };
    await desk.until(() => (internals.activeTurns.size === 0 ? true : undefined));
    const v1 = await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'v1',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'opencode',
      }),
    );
    expect(v1.type).toBe('thread.accepted');
    await desk.until(() =>
      desk
        .envelopes()
        .find((f) => f.payload.kind === 'turn.status' && f.payload.status === 'completed'),
    );

    expect(desk.envelopes().map(summary)).toEqual([
      'turn.status:started ok',
      'gate.status:pending',
      'gate.status:approved ok',
      'action.result MUTEX_LOCKED',
      'turn.status:aborted ok',
      'turn.status:started',
      'turn.status:completed',
    ]);
    expect(JSON.stringify(desk.frames)).not.toContain('top secret');

    const lastSeen = desk.envelopes()[2]?.serverSeq ?? '';
    const phone = await connect(lastSeen);
    await phone.until(() => (phone.envelopes().length === 4 ? true : undefined));
    expect(phone.envelopes()).toEqual(desk.envelopes().slice(3));
  });

  test('crashed turn writes canonical adapter_failed before AHP aborted(error) with zero secrets', async () => {
    const { threadId, connect, dbPath } = await setup(['crash']);
    const desk = await connect();
    desk.send({
      type: 'send_turn',
      threadId,
      clientActionId: randomUUID(),
      prompt: 'secret prompt sk-live-prompt',
      harnessId: 'opencode',
      modelId: 'opencode',
    });
    const ended = await desk.until(() =>
      desk
        .envelopes()
        .find((f) => f.payload.kind === 'turn.status' && f.payload.status === 'aborted'),
    );
    expect(ended.payload).toMatchObject({
      kind: 'turn.status',
      status: 'aborted',
      endReason: 'error',
    });
    if (ended.payload.kind === 'turn.status') {
      expect(ended.payload.turnId).toMatch(/^[0-9a-f-]{36}$/);
    }
    // Canonical SQLite event_log already has turn.ended(adapter_failed) when AHP emits aborted.
    const db = new Database(dbPath, { readonly: true });
    try {
      const endedRow = db
        .query<{ payload_json: string }, [string]>(
          "SELECT payload_json FROM event_log WHERE thread_id = ?1 AND kind = 'turn.ended'",
        )
        .get(threadId);
      expect(endedRow).not.toBeNull();
      expect(JSON.parse(endedRow?.payload_json ?? '{}')).toMatchObject({
        status: 'stopped',
        reason: 'adapter_failed',
      });
      const ahpRows = db
        .query<{ payload_json: string }, []>('SELECT payload_json FROM ahp_event_log')
        .all();
      expect(JSON.stringify(ahpRows)).not.toContain('sk-live');
      expect(JSON.stringify(desk.frames)).not.toContain('sk-live');
    } finally {
      db.close();
    }
  });

  test('ledger DB connection keeps WAL, synchronous=NORMAL and busy_timeout=1000', async () => {
    const { service } = await setup(['quick']);
    const db = (service.host as unknown as { ledger: { db: Database } }).ledger.db;
    expect(db.query<{ journal_mode: string }, []>('PRAGMA journal_mode').get()?.journal_mode).toBe(
      'wal',
    );
    expect(db.query<{ synchronous: number }, []>('PRAGMA synchronous').get()?.synchronous).toBe(1);
    expect(db.query<{ timeout: number }, []>('PRAGMA busy_timeout').get()?.timeout).toBe(1000);
  });

  test('unknown threads and malformed frames are handled without touching the engine', async () => {
    const { connect, adapters } = await setup();
    const desk = await connect();
    desk.send({
      type: 'send_turn',
      threadId: randomUUID(),
      clientActionId: randomUUID(),
      prompt: 'x',
      harnessId: 'opencode',
      modelId: 'm',
    });
    const frame = await desk.until(() => desk.envelopes()[0]);
    expect(frame.ack).toMatchObject({ status: 'rejected', errorCode: 'THREAD_NOT_FOUND' });
    expect(adapters).toHaveLength(0);
  });
});
