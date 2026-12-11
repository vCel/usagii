import { describe, expect, test } from 'bun:test';
import { decodeMessage, MESSAGE_TYPES, ProtocolError } from '../src/index';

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

const fixture: Fixture = await Bun.file(
  new URL('../fixtures/protocol-v1.json', import.meta.url),
).json();

const THREAD_UUID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PACKET_UUID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SHA256 = 'a'.repeat(64);

function outcome(raw: unknown): string {
  try {
    decodeMessage(raw);
    return 'ok';
  } catch (err) {
    if (err instanceof ProtocolError) return err.code;
    throw err;
  }
}

describe('Phase 1 shared protocol contracts (D6, D7, R12)', () => {
  test('MESSAGE_TYPES count is 249 after Phase 3 subagent settings, GenUI MCP bridge, turn.rewind.symbol, project settings, skills/import, and git branch/sync additions', () => {
    expect(MESSAGE_TYPES.length).toBe(249);
  });

  test('harness.switched accepts optional strategy enum and rejects bogus values', () => {
    const base = {
      threadId: THREAD_UUID,
      targetRoute: 'acp' as const,
      targetHarnessId: 'opencode',
      packetId: PACKET_UUID,
      digest: SHA256,
      prefixHash: SHA256,
      selectedCount: 3,
      omittedCount: 0,
    };

    expect(
      outcome({
        v: 1,
        id: 'm-warm',
        type: 'harness.switched',
        payload: { ...base, strategy: 'warm-session-delta' },
      }),
    ).toBe('ok');

    expect(
      outcome({
        v: 1,
        id: 'm-none',
        type: 'harness.switched',
        payload: base,
      }),
    ).toBe('ok');

    expect(
      outcome({
        v: 1,
        id: 'm-bogus',
        type: 'harness.switched',
        payload: { ...base, strategy: 'bogus' },
      }),
    ).toBe('malformed');
  });

  test('git.hunk.apply accepts revert_hunk with optional UUID threadId and rejects non-UUID threadId', () => {
    const base = {
      repoPath: 'C:\\repo',
      mode: 'revert_hunk' as const,
      filePath: 'src/a.ts',
      hunkPatch: '@@ -1,2 +1,2 @@\n-a\n+b\n',
      expectedIndexVersion: SHA256,
    };

    expect(
      outcome({
        v: 1,
        id: 'm-hunk-thread',
        type: 'git.hunk.apply',
        payload: { ...base, threadId: THREAD_UUID },
      }),
    ).toBe('ok');

    expect(
      outcome({
        v: 1,
        id: 'm-hunk-no-thread',
        type: 'git.hunk.apply',
        payload: base,
      }),
    ).toBe('ok');

    expect(
      outcome({
        v: 1,
        id: 'm-hunk-bad-thread',
        type: 'git.hunk.apply',
        payload: { ...base, threadId: 'not-a-uuid' },
      }),
    ).toBe('malformed');
  });

  test('protocol-v1 fixture carries p1-warm-001, p1-hunk-001, and p1-hunk-002 cases', () => {
    const warm = fixture.cases.find((c) => c.name === 'p1-warm-001');
    const hunkOk = fixture.cases.find((c) => c.name === 'p1-hunk-001');
    const hunkBad = fixture.cases.find((c) => c.name === 'p1-hunk-002');

    expect(warm?.expect).toBe('ok');
    expect(warm?.raw).toContain('"strategy":"warm-session-delta"');
    expect(hunkOk?.expect).toBe('ok');
    expect(hunkOk?.raw).toContain('"revert_hunk"');
    expect(hunkOk?.raw).toContain('"threadId"');
    expect(hunkBad?.expect).toBe('malformed');
    expect(hunkBad?.raw).toContain('"threadId":"not-a-uuid"');
  });
});
