import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeMessage, type Message, PROTOCOL_VERSION } from '@usagii/shared';
import { HarnessRegistry } from '../src/acp/registry';
import type { AdapterEvent } from '../src/adapters/contract';
import { DiskBlobStore } from '../src/blobs/disk-store';
import { SqliteWorkerClient } from '../src/db/worker-client';
import { STATUS_ACCEPTED, STATUS_REJECTED, VERSION_BYTE } from '../src/ipc/private-key';
import { PrivateKeyPipeServer } from '../src/ipc/private-key-server';
import { EnginePipeServer } from '../src/pipe-server';
import { DurableChatService } from '../src/turns/durable-chat';

function makeUniquePipe(tag: string): string {
  return `\\\\.\\pipe\\usagii-test-${tag}-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

// 1x1 valid PNG magic header + minimal bytes for DiskBlobStore verification.
const TINY_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89,
]);

class NdjsonPipeClient {
  private readonly socket: net.Socket;
  private buffer = '';
  private waiters: Array<(msg: Message) => void> = [];

  private constructor(socket: net.Socket) {
    this.socket = socket;
    socket.on('data', (chunk) => {
      this.buffer += chunk.toString('utf8');
      let nl = this.buffer.indexOf('\n');
      while (nl !== -1) {
        const line = this.buffer.slice(0, nl).trim();
        this.buffer = this.buffer.slice(nl + 1);
        if (line.length > 0) {
          const parsed = decodeMessage(line);
          const next = this.waiters.shift();
          if (next) next(parsed);
        }
        nl = this.buffer.indexOf('\n');
      }
    });
  }

  static connect(pipeName: string): Promise<NdjsonPipeClient> {
    return new Promise((resolve, reject) => {
      const sock = net.createConnection(pipeName);
      sock.once('error', reject);
      sock.once('connect', () => {
        sock.off('error', reject);
        resolve(new NdjsonPipeClient(sock));
      });
    });
  }

  sendRequest<T extends Message['type']>(
    type: T,
    payload: Extract<Message, { type: T }>['payload'],
    id: string,
  ): Promise<Message> {
    const frame = JSON.stringify({ v: PROTOCOL_VERSION, id, type, payload });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout waiting for ${id}`)), 5000);
      this.waiters.push((msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      this.socket.write(`${frame}\n`);
    });
  }

  close(): Promise<void> {
    return new Promise((resolve) => {
      this.socket.end(() => resolve());
    });
  }
}

function sendPrivateBytes(pipeName: string, rawFrame: Uint8Array): Promise<number> {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(pipeName);
    const chunks: Buffer[] = [];
    sock.once('error', reject);
    sock.on('data', (d) => chunks.push(Buffer.isBuffer(d) ? d : Buffer.from(d)));
    sock.once('end', () => {
      resolve(Buffer.concat(chunks)[0] ?? -1);
    });
    sock.once('connect', () => {
      sock.write(rawFrame);
    });
  });
}

function buildPrivateFrame(secret: string): Uint8Array {
  const body = new TextEncoder().encode(secret);
  const frame = new Uint8Array(3 + body.length);
  frame[0] = VERSION_BYTE;
  frame[1] = body.length & 0xff;
  frame[2] = (body.length >> 8) & 0xff;
  frame.set(body, 3);
  return frame;
}

describe('Step 4 real durable chat engine + SQLite + disk blobs + FTS5 + private key pipe', () => {
  const dirs: string[] = [];

  afterEach(() => {
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir && existsSync(dir)) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  test('DiskBlobStore enforces magic headers, dimensions, SHA-256 verification and tamper detection', () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-blob-test-'));
    dirs.push(dir);
    const blobs = new DiskBlobStore(join(dir, 'blobs'));

    const putRes = blobs.put({
      mediaType: 'image/png',
      width: 1,
      height: 1,
      contentBase64: TINY_PNG.toString('base64'),
    });
    expect(putRes.digest.length).toBe(64);
    expect(putRes.byteLength).toBe(TINY_PNG.length);

    const got = blobs.get(putRes.digest);
    expect(got.digest).toBe(putRes.digest);
    expect(Buffer.from(got.contentBase64, 'base64')).toEqual(TINY_PNG);

    // Rejects mismatched magic signature and missing digest cleanly.
    let mismatchCode = '';
    try {
      blobs.put({
        mediaType: 'image/jpeg',
        width: 10,
        height: 10,
        contentBase64: TINY_PNG.toString('base64'),
      });
    } catch (e) {
      mismatchCode = (e as { code?: string }).code ?? '';
    }
    expect(mismatchCode).toBe('malformed');

    let missingCode = '';
    try {
      blobs.get('f'.repeat(64));
    } catch (e) {
      missingCode = (e as { code?: string }).code ?? '';
    }
    expect(missingCode).toBe('not_found');

    // Detects on-disk blob tampering via SHA-256 verification.
    writeFileSync(join(dir, 'blobs', putRes.digest), Buffer.from([1, 2, 3, 4]));
    let corruptCode = '';
    try {
      blobs.get(putRes.digest);
    } catch (e) {
      corruptCode = (e as { code?: string }).code ?? '';
    }
    expect(corruptCode).toBe('corrupt');
  });

  test('end-to-end durable pipe supports turns, attribution, FTS5 multilingual search, checklist stale, grant/revoke, split, private key delivery and restart recovery', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-e2e-chat-'));
    dirs.push(dir);
    const dbPath = join(dir, 'profile.sqlite');
    const pipeName = makeUniquePipe('durable-chat');
    const principalId = 'principal-local-test';
    const profileId = 'profile-local-test';

    const worker1 = new SqliteWorkerClient();
    await worker1.open(dbPath);
    const blobStore = new DiskBlobStore(join(dir, 'blobs'));

    // A certified read-only-capable harness whose scripted adapter returns checklist + markdown
    // prose, so the Reviewer turn exercises attribution and checklist seeding through a real
    // harness route (there is no direct chat route any more).
    const registry = new HarnessRegistry();
    registry.setCertification(
      'opencode',
      {
        state: 'available',
        blocker: null,
        verifiedVersion: '2.1.0',
        capabilityTestDate: '2026-11-29',
      },
      'C:\\Tools\\opencode.exe',
    );
    const chatHttpRequests: string[] = [];

    const chat1 = new DurableChatService({
      worker: worker1,
      blobStore,
      principalId,
      profileId,
      flushIntervalMs: 50,
      fakeAdapterDefaults: { seed: 7, tokenCount: 20, tokensPerSec: 120 },
      registry,
      fetchImpl: async (url) => {
        chatHttpRequests.push(url);
        return { ok: false, status: 500 };
      },
      acpAdapterFactory: () => ({
        async probe() {
          return {
            routeKind: 'officialBinary',
            observableTurnEnd: true,
            toolIntents: true,
            enforceableReadOnly: true,
            modelSelection: false,
            systemPrefixControl: false,
            images: false,
            usage: false,
            nativeApprovals: true,
          };
        },
        async *start(): AsyncIterable<AdapterEvent> {
          yield { kind: 'text', text: '- [ ] Verify pipe fix\nHello OpenRouter', tokenIndex: 0 };
          yield { kind: 'done', reason: 'completed' };
        },
        async requestStop() {
          return { stopped: true, reason: 'requested' };
        },
        async settle() {
          return {
            outcome: 'completed',
            observedEffects: [],
            usage: { inputTokens: 3, outputTokens: 5, provenance: 'reported' },
          };
        },
      }),
    });
    await chat1.recover();

    const priv1 = new PrivateKeyPipeServer({
      pipeName,
      // Legacy v1 frame: stores the OpenRouter provider key (never used by chat turns).
      onKey: (bytes) => chat1.installProviderKey('openrouter', bytes),
    });
    await priv1.listen();

    const server1 = new EnginePipeServer({
      pipeName,
      chat: chat1,
    });
    await server1.listen();

    let client: NdjsonPipeClient | undefined = await NdjsonPipeClient.connect(pipeName);
    let worker1Open = true;
    let server1Open = true;
    let priv1Open = true;

    try {
      // 1. Blob put/get over the pipe.
      const blobReply = await client.sendRequest(
        'blob.put',
        {
          mediaType: 'image/png',
          width: 1,
          height: 1,
          contentBase64: TINY_PNG.toString('base64'),
        },
        'cmd-blob-1',
      );
      expect(blobReply.type).toBe('blob.put.result');
      const uploadedDigest = (blobReply as Extract<Message, { type: 'blob.put.result' }>).payload
        .digest;
      const blobLoaded = await client.sendRequest(
        'blob.get',
        { digest: uploadedDigest },
        'cmd-blob-2',
      );
      expect(blobLoaded.type).toBe('blob.get.result');

      // 2. Grant issue and create thread with localized searchable text.
      const granted = await client.sendRequest(
        'grant.issue',
        { refId: 'issue:42', scope: 'read' },
        'cmd-grant-1',
      );
      expect(granted.type).toBe('attachment.result');
      expect((granted as Extract<Message, { type: 'attachment.result' }>).payload.granted).toBe(
        true,
      );

      const created = await client.sendRequest(
        'thread.create',
        { title: 'Deployment alpha 测试标题 繁體筆記 日本語テスト' },
        'cmd-create-1',
      );
      expect(created.type).toBe('thread.accepted');
      const threadId = (created as Extract<Message, { type: 'thread.accepted' }>).payload.threadId;

      // 3. The historical direct OpenRouter route fails closed with harness_unavailable.
      const deniedOpenRouter = await client.sendRequest(
        'thread.send',
        { threadId, prompt: 'Test direct', presetId: 'builder', route: 'openrouter' },
        'cmd-send-nokey',
      );
      expect(deniedOpenRouter.type).toBe('error');
      expect((deniedOpenRouter as Extract<Message, { type: 'error' }>).payload.code).toBe(
        'harness_unavailable',
      );

      // 4. Send Builder turn with fake adapter + ordered parts, stop mid-stream, then retry!
      const send1 = await client.sendRequest(
        'thread.send',
        {
          threadId,
          prompt: 'Build streaming feature [image: tiny.png]',
          presetId: 'builder',
          route: 'fake',
          parts: [
            { kind: 'text', text: 'Build streaming feature ' },
            {
              kind: 'image',
              digest: uploadedDigest,
              mediaType: 'image/png',
              width: 1,
              height: 1,
              label: 'tiny.png',
            },
            {
              kind: 'forge_ref',
              refId: 'issue:42',
              label: 'Issue 42',
              resourceKind: 'issue',
              caret: 24,
            },
          ],
        },
        'cmd-send-1',
      );
      expect(send1.type).toBe('thread.accepted');
      const rawTurn1Id = (send1 as Extract<Message, { type: 'thread.accepted' }>).payload.turnId;
      if (!rawTurn1Id) {
        throw new Error('expected turnId for send1');
      }
      const turn1Id = rawTurn1Id;
      expect(typeof turn1Id).toBe('string');

      await new Promise((r) => setTimeout(r, 60));
      const disp1 = await client.sendRequest(
        'turn.display.get',
        { threadId, turnId: turn1Id, afterByte: 0 },
        'cmd-disp-1',
      );
      expect(disp1.type).toBe('turn.display');

      const stopped = await client.sendRequest(
        'turn.stop',
        { threadId, turnId: turn1Id },
        'cmd-stop-1',
      );
      expect(stopped.type).toBe('thread.accepted');

      // Retry stopped turn cleanly.
      const retried = await client.sendRequest(
        'turn.retry',
        { threadId, turnId: turn1Id },
        'cmd-retry-1',
      );
      expect(retried.type).toBe('thread.accepted');
      const retryTurnId = (retried as Extract<Message, { type: 'thread.accepted' }>).payload.turnId;
      if (!retryTurnId) {
        throw new Error('expected turnId for retried');
      }

      // Wait for retryTurnId to complete.
      await new Promise((r) => setTimeout(r, 350));

      // Verify private key pipe rejects bad frame then accepts valid secret key.
      const routeBefore = await client.sendRequest('direct.route.status.get', {}, 'cmd-route-0');
      expect((routeBefore as Extract<Message, { type: 'direct.route.status' }>).payload.ready).toBe(
        false,
      );

      const syntheticSecret = 'sk-or-v1-synthetic-secret-value-never-persisted';
      const rejectedByte = await sendPrivateBytes(
        priv1.pipeName,
        new Uint8Array([VERSION_BYTE, 1, 0, 0x20]),
      );
      expect(rejectedByte).toBe(STATUS_REJECTED);
      const acceptedByte = await sendPrivateBytes(
        priv1.pipeName,
        buildPrivateFrame(syntheticSecret),
      );
      expect(acceptedByte).toBe(STATUS_ACCEPTED);

      const routeAfter = await client.sendRequest('direct.route.status.get', {}, 'cmd-route-1');
      expect((routeAfter as Extract<Message, { type: 'direct.route.status' }>).payload.ready).toBe(
        true,
      );

      // Holding the OpenRouter key does not revive the direct route. The retried turn may still be
      // finishing on a slow runner (the fixed wait above is only a hint), so repeat this always-
      // refused send while the thread reports `thread_busy` instead of racing a timer.
      let stillDenied: Message;
      let attempt = 0;
      const idleDeadline = Date.now() + 10_000;
      for (;;) {
        stillDenied = await client.sendRequest(
          'thread.send',
          { threadId, prompt: 'Test direct', presetId: 'builder', route: 'openrouter' },
          `cmd-send-withkey-${attempt++}`,
        );
        const code =
          stillDenied.type === 'error'
            ? (stillDenied as Extract<Message, { type: 'error' }>).payload.code
            : undefined;
        if (code !== 'thread_busy' || Date.now() > idleDeadline) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      expect((stillDenied as Extract<Message, { type: 'error' }>).payload.code).toBe(
        'harness_unavailable',
      );

      // 5. Turn 2 as Reviewer via a real harness -> independent attribution + checklist seed!
      const send2 = await client.sendRequest(
        'thread.send',
        {
          threadId,
          prompt: 'Please review changes',
          presetId: 'reviewer',
          route: 'acp',
          harnessId: 'opencode',
        },
        'cmd-send-2',
      );
      expect(send2.type).toBe('thread.accepted');
      const turn2Id = (send2 as Extract<Message, { type: 'thread.accepted' }>).payload.turnId;
      if (!turn2Id) {
        throw new Error('expected turnId for send2');
      }
      // The checklist is seeded while the scripted harness streams turn 2, so on a slow runner a
      // fixed sleep can read it too early (CI saw 0 items). Repeat the read until the seed lands
      // (10 s deadline) instead of racing a timer; the assertions below still check the result.
      let chkList: Message;
      let chkAttempt = 0;
      const seedDeadline = Date.now() + 10_000;
      for (;;) {
        chkList = await client.sendRequest(
          'checklist.get',
          { threadId, turnId: turn2Id },
          `cmd-chk-list-${chkAttempt++}`,
        );
        const seeded =
          chkList.type === 'checklist.result' &&
          (chkList as Extract<Message, { type: 'checklist.result' }>).payload.items.length > 0;
        if (seeded || Date.now() > seedDeadline) break;
        await new Promise((r) => setTimeout(r, 25));
      }

      // Verify Reviewer turn preserved distinct preset attribution in persisted rows.
      const snap = await client.sendRequest(
        'thread.open',
        { threadId, afterSeq: null, limit: 16 },
        'cmd-open-1',
      );
      expect(snap.type).toBe('thread.snapshot');
      const rows = (snap as Extract<Message, { type: 'thread.snapshot' }>).payload.rows;
      expect(rows.some((r) => r.turnId === retryTurnId && r.presetId === 'builder')).toBe(true);
      expect(rows.some((r) => r.turnId === turn2Id && r.presetId === 'reviewer')).toBe(true);

      // Verify seeded checklist + expectedRevision toggle + stale rejection.
      expect(chkList.type).toBe('checklist.result');
      const items = (chkList as Extract<Message, { type: 'checklist.result' }>).payload.items;
      expect(items.length).toBe(1);
      expect(items[0]?.label).toBe('Verify pipe fix');

      const togOk = await client.sendRequest(
        'checklist.toggle',
        {
          threadId,
          turnId: turn2Id,
          itemId: 'chk-1',
          expectedRevision: 0,
          checked: true,
        },
        'cmd-chk-tog-1',
      );
      expect(togOk.type).toBe('thread.accepted');

      const togStale = await client.sendRequest(
        'checklist.toggle',
        {
          threadId,
          turnId: turn2Id,
          itemId: 'chk-1',
          expectedRevision: 0,
          checked: false,
        },
        'cmd-chk-tog-stale',
      );
      expect(togStale.type).toBe('checklist.stale');
      expect(
        (togStale as Extract<Message, { type: 'checklist.stale' }>).payload.currentRevision,
      ).toBe(1);

      // 6. Parts + attachment read BEFORE & AFTER grant.revoke + turn.split copy isolation.
      const partsBefore = await client.sendRequest(
        'message.parts.get',
        { threadId, turnId: turn1Id, afterOrdinal: 0 },
        'cmd-parts-1',
      );
      expect(
        (partsBefore as Extract<Message, { type: 'message.parts.result' }>).payload.parts[2]
          ?.denied,
      ).toBe(false);

      const attBefore = await client.sendRequest(
        'attachment.read',
        { threadId, refId: 'issue:42' },
        'cmd-att-1',
      );
      expect((attBefore as Extract<Message, { type: 'attachment.result' }>).payload.granted).toBe(
        true,
      );

      // Split at valid UTF-8 boundary of turn1Id BEFORE revoking.
      const splitRes = await client.sendRequest(
        'turn.split',
        { threadId, turnId: turn1Id, caretByte: 0 },
        'cmd-split-1',
      );
      expect(splitRes.type).toBe('turn.split.result');
      const splitThreadId = (splitRes as Extract<Message, { type: 'turn.split.result' }>).payload
        .threadId;

      await client.sendRequest('grant.revoke', { refId: 'issue:42' }, 'cmd-revoke-1');
      const attAfter = await client.sendRequest(
        'attachment.read',
        { threadId: splitThreadId, refId: 'issue:42' },
        'cmd-att-after',
      );
      expect(attAfter.type).toBe('attachment.result');
      const attPayload = (attAfter as Extract<Message, { type: 'attachment.result' }>).payload;
      expect(attPayload.granted).toBe(false);
      expect(attPayload.title).toBeUndefined();
      expect(attPayload.summary).toBeUndefined();

      // 7. Pin, archive, filter persistence & multilingual FTS5 search including archived threads.
      await client.sendRequest('thread.pin', { threadId, pinned: true }, 'cmd-pin-1');
      await client.sendRequest('thread.archive', { threadId, archived: true }, 'cmd-arch-1');
      const filterSet = await client.sendRequest(
        'thread.filter.set',
        { filter: 'archived' },
        'cmd-filt-set',
      );
      expect((filterSet as Extract<Message, { type: 'thread.filter.result' }>).payload.filter).toBe(
        'archived',
      );
      const listedArch = await client.sendRequest(
        'thread.list',
        { cursor: null, limit: 20 },
        'cmd-list-arch',
      );
      expect(
        (listedArch as Extract<Message, { type: 'thread.list.result' }>).payload.items.some(
          (i) => i.threadId === threadId && i.archived && i.pinned,
        ),
      ).toBe(true);

      for (const queryText of ['OpenRouter', '测试标题', '繁體筆記', '日本語']) {
        const sr = await client.sendRequest(
          'search.query',
          { text: queryText, cursor: null, limit: 10 },
          `cmd-search-${queryText}`,
        );
        expect(sr.type).toBe('search.result');
        expect(
          (sr as Extract<Message, { type: 'search.result' }>).payload.hits.length,
        ).toBeGreaterThan(0);
      }

      // 8. Close pipe & worker (simulating engine restart), verify key is NOT in SQLite/WAL,
      //    and reopen over the same DB to confirm persistence & memory-key clearing.
      chat1.removeProviderKey('openrouter');
      expect(chatHttpRequests).toEqual([]);
      await client.close();
      client = undefined;
      await server1.close();
      server1Open = false;
      await priv1.close();
      priv1Open = false;
      await worker1.close();
      worker1Open = false;

      const dbBytes = readFileSync(dbPath, 'utf8');
      expect(dbBytes.includes(syntheticSecret)).toBe(false);
      if (existsSync(`${dbPath}-wal`)) {
        expect(readFileSync(`${dbPath}-wal`, 'utf8').includes(syntheticSecret)).toBe(false);
      }

      const worker2 = new SqliteWorkerClient();
      await worker2.open(dbPath);
      const chat2 = new DurableChatService({
        worker: worker2,
        blobStore: new DiskBlobStore(join(dir, 'blobs')),
        principalId,
        profileId,
      });
      await chat2.recover();
      expect(chat2.hasProviderKey('openrouter')).toBe(false);

      const pipe2 = makeUniquePipe('durable-chat-restart');
      const server2 = new EnginePipeServer({ pipeName: pipe2, chat: chat2 });
      await server2.listen();
      const client2 = await NdjsonPipeClient.connect(pipe2);
      try {
        const filterPersisted = await client2.sendRequest(
          'thread.filter.get',
          {},
          'cmd-filt-get-2',
        );
        expect(
          (filterPersisted as Extract<Message, { type: 'thread.filter.result' }>).payload.filter,
        ).toBe('archived');
        const srAfterRestart = await client2.sendRequest(
          'search.query',
          { text: '日本語', cursor: null, limit: 10 },
          'cmd-search-restart',
        );
        expect(
          (srAfterRestart as Extract<Message, { type: 'search.result' }>).payload.hits.some(
            (h) => h.threadId === threadId,
          ),
        ).toBe(true);
      } finally {
        await client2.close();
        await server2.close();
        await worker2.close();
      }
    } finally {
      chat1.clearAllKeys();
      if (client) await client.close().catch(() => undefined);
      if (server1Open) await server1.close().catch(() => undefined);
      if (priv1Open) await priv1.close().catch(() => undefined);
      if (worker1Open) await worker1.close().catch(() => undefined);
    }
  });
});
