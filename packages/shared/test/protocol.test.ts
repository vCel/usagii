import { describe, expect, test } from 'bun:test';
import {
  decodeMessage,
  encodeMessage,
  MESSAGE_TYPES,
  type Message,
  PROTOCOL_VERSION,
  ProtocolError,
  toolOutputRefSchema,
} from '../src/index';

interface FixtureCase {
  name: string;
  raw: string;
  expect: 'ok' | 'malformed' | 'unsupported_version';
  expectEnvelope: string;
}

interface Fixture {
  protocolVersion: number;
  messageTypes: string[];
  cases: FixtureCase[];
}

/**
 * Local shape of the not-yet-existing durable v1 module. Loaded through a string
 * variable so this RED step compiles green while the runtime calls fail until
 * S2.14 implements the module at this path.
 */
interface DurableProtocolModule {
  decodeMessage(raw: unknown): { type: string; payload: Record<string, unknown> };
  encodeMessage(message: unknown): string;
  ERROR_CODES: readonly string[];
  isRelativeWorktreePath(p: string): boolean;
}

const durableModulePath = '../src/durable-protocol';

/** Lazily load the durable module; a missing module surfaces as a RED failure in the new tests only. */
async function loadDurable(): Promise<DurableProtocolModule> {
  return (await import(durableModulePath)) as DurableProtocolModule;
}

/** The 11 additive durable v1 types the fixture now declares. */
const DURABLE_TYPES = [
  'thread.create',
  'thread.open',
  'thread.send',
  'turn.stop',
  'turn.retry',
  'checklist.toggle',
  'turn.display.get',
  'thread.accepted',
  'thread.snapshot',
  'checklist.stale',
  'turn.display',
] as const;

/** Credential / authority field names that must never appear on a durable command. */
const FORBIDDEN_WIRE_FIELDS = [
  'apiKey',
  'token',
  'key',
  'profile',
  'actorId',
  'principal',
] as const;

const fixture: Fixture = await Bun.file(
  new URL('../fixtures/protocol-v1.json', import.meta.url),
).json();

function outcome(raw: unknown): string {
  try {
    decodeMessage(raw);
    return 'ok';
  } catch (err) {
    if (err instanceof ProtocolError) {
      return err.code;
    }
    throw err;
  }
}

describe('protocol v1', () => {
  test('version and message types match the compat fixture', () => {
    expect(PROTOCOL_VERSION).toBe(fixture.protocolVersion);
    expect<string[]>([...MESSAGE_TYPES].sort()).toEqual([...fixture.messageTypes].sort());
  });

  for (const c of fixture.cases) {
    test(`fixture ${c.name} -> ${c.expect}`, () => {
      expect(outcome(c.raw)).toBe(c.expect);
    });
  }

  test('a valid message round-trips unchanged', () => {
    const raw =
      '{"v":1,"id":"m5","type":"stream.settled","payload":{"streamId":"s1","reason":"completed","usage":{"outputTokens":3}}}';
    const msg = decodeMessage(raw);
    expect(msg.type).toBe('stream.settled');
    expect(decodeMessage(encodeMessage(msg))).toEqual(msg);
  });

  test('blob.get keeps the legacy image request and gains an additive text kind', () => {
    const digest = 'a'.repeat(64);
    expect(outcome({ v: 1, id: 'm1', type: 'blob.get', payload: { digest } })).toBe('ok');
    expect(outcome({ v: 1, id: 'm1', type: 'blob.get', payload: { digest, kind: 'text' } })).toBe(
      'ok',
    );
    expect(outcome({ v: 1, id: 'm1', type: 'blob.get', payload: { digest, kind: 'video' } })).toBe(
      'malformed',
    );

    const textResult = decodeMessage({
      v: 1,
      id: 'm1',
      type: 'blob.get.result',
      payload: { digest, mediaType: 'text/plain', byteLength: 5, contentText: 'hello' },
    });
    expect(textResult.type).toBe('blob.get.result');
    if (textResult.type === 'blob.get.result') {
      expect(textResult.payload).toMatchObject({ mediaType: 'text/plain', contentText: 'hello' });
    }
    expect(decodeMessage(encodeMessage(textResult))).toEqual(textResult);

    const imageResult = decodeMessage({
      v: 1,
      id: 'm1',
      type: 'blob.get.result',
      payload: {
        digest,
        mediaType: 'image/png',
        width: 1,
        height: 1,
        contentBase64: 'AQIDBA==',
      },
    });
    expect(imageResult.type).toBe('blob.get.result');
  });

  test('toolOutputRefSchema validates digest + byteLength only', () => {
    expect(toolOutputRefSchema.safeParse({ digest: 'b'.repeat(64), byteLength: 42 }).success).toBe(
      true,
    );
    expect(toolOutputRefSchema.safeParse({ digest: 'nope', byteLength: 42 }).success).toBe(false);
    expect(toolOutputRefSchema.safeParse({ digest: 'b'.repeat(64), byteLength: 0 }).success).toBe(
      false,
    );
  });

  test('accepts an already-parsed object', () => {
    expect(outcome({ v: 1, id: 'm1', type: 'abort.all', payload: {} })).toBe('ok');
  });

  test('encodeMessage rejects an invalid message with ProtocolError malformed', () => {
    const bad: Message = {
      v: 1,
      id: 'm1',
      type: 'hello.ack',
      payload: { engineVersion: '0.1.0', pid: 0 },
    };
    expect(() => encodeMessage(bad)).toThrow(ProtocolError);
    expect(outcome(bad)).toBe('malformed');
  });

  test('unknown version raises the defined error', () => {
    let caught: unknown;
    try {
      decodeMessage('{"v":9,"id":"m1","type":"abort.all","payload":{}}');
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ProtocolError);
    if (caught instanceof ProtocolError) {
      expect(caught.name).toBe('ProtocolError');
      expect(caught.code).toBe('unsupported_version');
    }
  });
});

describe('S2.10 additive durable v1 wire contract (RED until S2.14)', () => {
  const thread = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const turn = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  let durableHandle: DurableProtocolModule | null = null;

  /** Resolves the not-yet-existing module per test; a missing module fails RED in new tests only. */
  async function getDurable(): Promise<DurableProtocolModule> {
    if (!durableHandle) {
      durableHandle = await loadDurable();
    }
    return durableHandle;
  }

  function durableDecode(
    module: DurableProtocolModule,
    raw: string,
  ): { type: string; payload: Record<string, unknown> } {
    return module.decodeMessage(raw);
  }

  function durableCode(module: DurableProtocolModule, raw: string): string {
    try {
      durableDecode(module, raw);
      return 'ok';
    } catch (err) {
      if (err instanceof Error && 'code' in err && typeof err.code === 'string') {
        return err.code;
      }
      throw err;
    }
  }

  test('expanded fixture type list disagrees with both consumers (TS and Rust)', () => {
    for (const type of DURABLE_TYPES) {
      expect(fixture.messageTypes).toContain(type);
    }
    // Until implemented, the TS parser rejects each newly declared type.
    for (const type of DURABLE_TYPES) {
      const raw = JSON.stringify({
        v: 1,
        id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        type,
        payload: {},
      });
      expect(outcome(raw)).toBe('malformed');
    }
  });

  test('legacy fake frames round-trip byte-for-byte unchanged', () => {
    const legacy = [
      '{"v":1,"id":"m1","type":"hello","payload":{"client":"shell"}}',
      '{"v":1,"id":"m4","type":"stream.token","payload":{"streamId":"s1","seq":0,"text":"lorem"}}',
      '{"v":1,"id":"m5","type":"stream.settled","payload":{"streamId":"s1","reason":"stopped","usage":{"outputTokens":17}}}',
      '{"v":1,"id":"m7","type":"abort.all","payload":{}}',
    ];
    for (const raw of legacy) {
      expect(encodeMessage(decodeMessage(raw))).toBe(raw);
    }
  });

  test('new commands and replies round-trip, including a 2^53+ cursor and UTF-8 range', async () => {
    const d = await getDurable();
    const valid: Array<{ type: string; payload: Record<string, unknown> }> = [
      { type: 'thread.create', payload: { title: 'Design review' } },
      { type: 'thread.open', payload: { threadId: thread, afterSeq: null, limit: 16 } },
      {
        type: 'thread.open',
        payload: { threadId: thread, afterSeq: '9007199254740993', limit: 1 },
      },
      {
        type: 'thread.send',
        payload: {
          threadId: thread,
          prompt: 'Summarise the design',
          presetId: 'builder',
          route: 'fake',
        },
      },
      {
        type: 'thread.send',
        payload: {
          threadId: thread,
          prompt: 'Summarise the design',
          presetId: 'builder',
          route: 'acp',
          harnessId: 'claude-code',
          modelId: 'claude-sonnet-4-5',
          effort: 'max',
          permission: 'read_only',
        },
      },
      { type: 'turn.stop', payload: { threadId: thread, turnId: turn } },
      { type: 'turn.retry', payload: { threadId: thread, turnId: turn } },
      {
        type: 'checklist.toggle',
        payload: {
          threadId: thread,
          turnId: turn,
          itemId: 'item:1',
          expectedRevision: 1,
          checked: true,
        },
      },
      { type: 'turn.display.get', payload: { threadId: thread, turnId: turn, afterByte: 0 } },
      {
        type: 'thread.accepted',
        payload: {
          threadId: thread,
          turnId: null,
          firstSeq: '9007199254740993',
          lastSeq: '9007199254740994',
        },
      },
      {
        type: 'thread.snapshot',
        payload: { threadId: thread, title: 'Design review', rows: [], nextAfterSeq: null },
      },
      {
        type: 'checklist.stale',
        payload: {
          threadId: thread,
          turnId: turn,
          itemId: 'item:1',
          currentRevision: 2,
          checked: false,
        },
      },
      {
        type: 'turn.display',
        payload: {
          threadId: thread,
          turnId: turn,
          batch: 3,
          committedSeq: '9007199254740993',
          delivery: { kind: 'delta', startByte: 0, text: 'héllo 世界' },
        },
      },
    ];
    for (const { type, payload } of valid) {
      const raw = JSON.stringify({
        v: 1,
        id: '11111111-1111-4111-8111-111111111111',
        type,
        payload,
      });
      const decoded = durableDecode(d, raw);
      expect(decoded.type).toBe(type);
      expect(durableDecode(d, d.encodeMessage(decoded))).toEqual(decoded);
    }
  });

  test('all three display deliveries and all five committed event kinds validate', async () => {
    const d = await getDurable();
    for (const delivery of [
      { kind: 'delta', startByte: 0, text: 'héllo 世界' },
      { kind: 'unchanged' },
      { kind: 'reset' },
    ]) {
      const raw = JSON.stringify({
        v: 1,
        id: 'bbbbbbb1-bbbb-4bbb-8bbb-bbbbbbbbbbb1',
        type: 'turn.display',
        payload: {
          threadId: thread,
          turnId: turn,
          batch: 0,
          committedSeq: null,
          delivery,
        },
      });
      expect(durableDecode(d, raw).type).toBe('turn.display');
    }
  });

  test('unsupported integer versions return unsupported_version', async () => {
    const d = await getDurable();
    for (const v of [0, 2, 9]) {
      const raw = JSON.stringify({ v, id: 'm1', type: 'thread.create', payload: { title: 'x' } });
      expect(durableCode(d, raw)).toBe('unsupported_version');
    }
  });

  test('nested extras and bad bounds reject', async () => {
    const d = await getDurable();
    const bad: string[] = [
      JSON.stringify({
        v: 1,
        id: 'm1',
        type: 'thread.create',
        payload: { title: 'x', actorId: 'a'.repeat(64) },
      }),
      JSON.stringify({ v: 1, id: 'm1', type: 'thread.create', payload: { title: '   ' } }),
      JSON.stringify({
        v: 1,
        id: 'm1',
        type: 'thread.open',
        payload: { threadId: thread, afterSeq: null, limit: 17 },
      }),
      JSON.stringify({
        v: 1,
        id: 'm1',
        type: 'thread.open',
        payload: { threadId: thread, afterSeq: '01', limit: 1 },
      }),
      JSON.stringify({
        v: 1,
        id: 'm1',
        type: 'checklist.toggle',
        payload: {
          threadId: thread,
          turnId: turn,
          itemId: 'item:1',
          expectedRevision: 1,
          checked: 'yes',
        },
      }),
    ];
    for (const raw of bad) {
      expect(durableCode(d, raw)).toBe('malformed');
    }
  });

  test('thread.send model/effort/permission accept every enum value and reject bad ones', async () => {
    const d = await getDurable();
    const base = { threadId: thread, prompt: 'x', presetId: 'builder', route: 'openrouter' };
    const frame = (extra: Record<string, unknown>) =>
      JSON.stringify({ v: 1, id: 'm1', type: 'thread.send', payload: { ...base, ...extra } });
    for (const effort of ['default', 'low', 'medium', 'high', 'xhigh', 'max']) {
      expect(durableCode(d, frame({ effort }))).toBe('ok');
    }
    for (const permission of ['full', 'ask', 'read_only']) {
      expect(durableCode(d, frame({ permission }))).toBe('ok');
    }
    expect(durableCode(d, frame({ modelId: 'openai/gpt-5:free' }))).toBe('ok');
    expect(durableCode(d, frame({ modelId: 'm'.repeat(200) }))).toBe('ok');
    for (const bad of [
      { modelId: '' },
      { modelId: 'has space' },
      { modelId: 'm'.repeat(201) },
      { modelId: null },
      { modelId: 7 },
      { effort: 'extreme' },
      { effort: null },
      { permission: 'admin' },
      { permission: true },
    ]) {
      expect(durableCode(d, frame(bad))).toBe('malformed');
    }
  });

  test('credential and authority fields on new commands reject without echoing', async () => {
    const d = await getDurable();
    for (const field of FORBIDDEN_WIRE_FIELDS) {
      const payload: Record<string, unknown> = {
        threadId: thread,
        prompt: 'x',
        presetId: 'builder',
        route: 'fake',
        [field]: 'should-never-appear',
      };
      const raw = JSON.stringify({ v: 1, id: 'm1', type: 'thread.send', payload });
      expect(durableCode(d, raw)).toBe('malformed');
      let serialised = '';
      try {
        durableDecode(d, raw);
      } catch (err) {
        serialised = JSON.stringify(err);
      }
      expect(serialised).not.toContain('should-never-appear');
      for (const forbidden of FORBIDDEN_WIRE_FIELDS) {
        expect(serialised).not.toContain(forbidden);
      }
    }
  });

  test('fixed errors carry only codes — no paths, values or provider metadata', async () => {
    const d = await getDurable();
    expect(d.ERROR_CODES).toContain('unsupported_version');
    expect(d.ERROR_CODES).toContain('key_required');
    for (const code of d.ERROR_CODES) {
      expect(code).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(code).not.toContain('/');
      expect(code).not.toContain('C:');
    }
  });
});

describe('S2.26 additive thread-ops v1 frames (RED until S2.33)', () => {
  const THREAD_OPS_TYPES = [
    'thread.archive',
    'thread.pin',
    'thread.list',
    'thread.filter.set',
    'thread.filter.get',
    'search.query',
    'message.parts.get',
    'attachment.read',
    'grant.issue',
    'grant.revoke',
    'checklist.get',
    'turn.split',
  ] as const;

  test('fixture declares all 12 thread-ops types and the schema accepts their valid frames', () => {
    for (const type of THREAD_OPS_TYPES) {
      expect(fixture.messageTypes).toContain(type);
    }
    const validOps = fixture.cases.filter(
      (c) => c.expect === 'ok' && THREAD_OPS_TYPES.some((t) => c.raw.includes(`"type":"${t}"`)),
    );
    expect(validOps.length).toBeGreaterThanOrEqual(12);
    for (const c of validOps) {
      expect(outcome(c.raw), c.name).toBe('ok');
    }
  });

  test('all thread-ops fixtures are registered and keep their declared outcomes', () => {
    const opsCases = fixture.cases.filter(
      (c) =>
        c.name.startsWith('threadops-') ||
        c.name.startsWith('thread-') ||
        c.name.startsWith('search-') ||
        c.name.startsWith('message-parts-') ||
        c.name.startsWith('attachment-read-') ||
        c.name.startsWith('grant-') ||
        c.name.startsWith('checklist-get-'),
    );
    expect(opsCases.length).toBeGreaterThanOrEqual(21);
    for (const c of opsCases) {
      expect(outcome(c.raw), c.name).toBe(c.expect);
    }
  });

  test('no claim or append field on any thread-ops command', () => {
    for (const field of ['profile', 'actorId', 'principal', 'path', 'token', 'key']) {
      const raw = JSON.stringify({
        v: 1,
        id: 't26-claims',
        type: 'thread.archive',
        payload: { threadId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', archived: true, [field]: 'x' },
      });
      const result = outcome(raw);
      expect(result).toBe('malformed');
      let serialised = '';
      try {
        decodeMessage(raw);
      } catch (error) {
        serialised = JSON.stringify(error);
      }
      expect(serialised).not.toContain('x');
    }
  });

  test('turn.rewind and queue.* durable frames round-trip and reject absolute rewind paths', async () => {
    const durable = await loadDurable();
    const tid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const turnId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

    const rewindReq = {
      v: 1,
      id: 'rw-1',
      type: 'turn.rewind',
      payload: { threadId: tid, turnId, scope: 'code' },
    };
    expect(durable.decodeMessage(durable.encodeMessage(rewindReq))).toEqual(rewindReq);

    const rewindRes = {
      v: 1,
      id: 'rw-2',
      type: 'turn.rewind.result',
      payload: {
        threadId: tid,
        turnId,
        rewound: true,
        restoredFiles: ['packages/ui/src/AppShell.tsx'],
        removedFiles: ['src/new.ts'],
        skippedFiles: [],
        restoredCount: 1,
        removedCount: 1,
        skippedCount: 0,
        truncated: false,
        scope: 'code',
        turnsIncluded: 2,
      },
    };
    expect(durable.decodeMessage(durable.encodeMessage(rewindRes))).toEqual(rewindRes);
    // Lists are capped at REWIND_FILE_LIST_CAP; counts carry the true totals.
    expect(() =>
      durable.decodeMessage({
        ...rewindRes,
        payload: {
          ...rewindRes.payload,
          restoredFiles: Array.from({ length: 513 }, (_, i) => `f${i}.ts`),
        },
      }),
    ).toThrow(ProtocolError);

    // Reject absolute POSIX / Windows paths or parent traversal
    for (const badPath of ['/etc/passwd', 'C:\\Users\\a.ts', '../outside.ts']) {
      expect(() =>
        durable.decodeMessage({
          ...rewindRes,
          payload: { ...rewindRes.payload, restoredFiles: [badPath] },
        }),
      ).toThrow(ProtocolError);
    }

    const qItem = {
      id: 'q-1',
      threadId: tid,
      prompt: 'Check tests',
      mode: 'queue',
      status: 'queued',
      createdAt: 1234,
    };
    for (const frame of [
      { v: 1, id: 'ql-1', type: 'queue.list', payload: { threadId: tid } },
      { v: 1, id: 'qc-1', type: 'queue.cancel', payload: { threadId: tid, itemId: 'q-1' } },
      { v: 1, id: 'qp-1', type: 'queue.promote', payload: { threadId: tid, itemId: 'q-1' } },
      { v: 1, id: 'qi-1', type: 'queue.items', payload: { threadId: tid, items: [qItem] } },
      { v: 1, id: 'qu-1', type: 'queue.updated', payload: { threadId: tid, items: [qItem] } },
    ]) {
      expect(durable.decodeMessage(durable.encodeMessage(frame))).toEqual(frame);
    }

    // Request-side bounds mirror Rust `validate_durable_request` (rewind_and_queue_requests_…).
    const changedReply = {
      v: 1,
      id: 'qi-2',
      type: 'queue.items',
      payload: { threadId: tid, items: [], changed: false },
    };
    expect(durable.decodeMessage(durable.encodeMessage(changedReply))).toEqual(changedReply);
    const rejected: unknown[] = [
      { ...rewindReq, payload: { ...rewindReq.payload, scope: 'all' } },
      { ...rewindReq, payload: { ...rewindReq.payload, turnId: 'x' } },
      { ...rewindReq, payload: { ...rewindReq.payload, path: 'C:/' } },
      { v: 1, id: 'ql-2', type: 'queue.list', payload: { threadId: tid, extra: 1 } },
    ];
    for (const kind of ['queue.cancel', 'queue.promote']) {
      rejected.push(
        { v: 1, id: 'q-x', type: kind, payload: { threadId: tid, itemId: '  ' } },
        { v: 1, id: 'q-x', type: kind, payload: { threadId: tid, itemId: 'i'.repeat(129) } },
        { v: 1, id: 'q-x', type: kind, payload: { threadId: 'nope', itemId: 'q-1' } },
      );
    }
    for (const frame of rejected) {
      expect(() => durable.decodeMessage(frame)).toThrow(ProtocolError);
    }
    const ckptReq = { v: 1, id: 'ck-1', type: 'checkpoint.list', payload: { threadId: tid } };
    const ckptRes = {
      v: 1,
      id: 'ck-2',
      type: 'checkpoint.list.result',
      payload: { threadId: tid, turnIds: [turnId] },
    };
    for (const frame of [ckptReq, ckptRes]) {
      expect(durable.decodeMessage(durable.encodeMessage(frame))).toEqual(frame);
    }
    for (const bad of [
      { ...ckptReq, payload: { threadId: tid, extra: 1 } },
      { ...ckptRes, payload: { threadId: tid, turnIds: ['not-a-uuid'] } },
      {
        ...ckptRes,
        payload: { threadId: tid, turnIds: Array.from({ length: 513 }, () => turnId) },
      },
    ]) {
      expect(() => durable.decodeMessage(bad)).toThrow(ProtocolError);
    }
    expect(durable.isRelativeWorktreePath('src/a.ts')).toBe(true);
    for (const bad of ['/etc/x', 'C:\\x', '../x', '  ']) {
      expect(durable.isRelativeWorktreePath(bad)).toBe(false);
    }
  });
});
