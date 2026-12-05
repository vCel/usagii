import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileHandoffPacket, type HandoffSourceRow } from '../src/acp/handoff';
import { DiskBlobStore } from '../src/blobs/disk-store';
import { estimateEventTokens } from '../src/db/event-metadata';

const dirs: string[] = [];

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});

function makeStore(): { dir: string; blobs: DiskBlobStore } {
  const dir = mkdtempSync(join(tmpdir(), 'usagii-tool-output-'));
  dirs.push(dir);
  return { dir, blobs: new DiskBlobStore(join(dir, 'blobs')) };
}

describe('DiskBlobStore text namespace', () => {
  test('putText/getText round-trips UTF-8 and is idempotent', () => {
    const { blobs } = makeStore();
    const text = `line one\n${'é中😀'.repeat(100)}\n尾`;
    const first = blobs.putText(text);
    const second = blobs.putText(text);
    expect(second.digest).toBe(first.digest);
    expect(first.byteLength).toBe(Buffer.byteLength(text, 'utf8'));

    const got = blobs.getText(first.digest);
    expect(got.mediaType).toBe('text/plain');
    expect(got.byteLength).toBe(first.byteLength);
    expect(got.contentText).toBe(text);
  });

  test('getText rejects bad digests, misses, and tampered bytes', () => {
    const { dir, blobs } = makeStore();
    const codeOf = (fn: () => unknown): string => {
      try {
        fn();
      } catch (e) {
        return (e as { code?: string }).code ?? '';
      }
      return '';
    };
    expect(codeOf(() => blobs.getText('not-a-digest'))).toBe('malformed');
    expect(codeOf(() => blobs.getText('f'.repeat(64)))).toBe('not_found');

    const { digest } = blobs.putText('tamper target');
    writeFileSync(join(dir, 'blobs', 'text', digest), Buffer.from([1, 2, 3]));
    expect(codeOf(() => blobs.getText(digest))).toBe('corrupt');
  });

  test('text and image namespaces stay independent', () => {
    const { blobs } = makeStore();
    const textRef = blobs.putText('not an image');
    const codeOf = (fn: () => unknown): string => {
      try {
        fn();
      } catch (e) {
        return (e as { code?: string }).code ?? '';
      }
      return '';
    };
    expect(codeOf(() => blobs.get(textRef.digest))).toBe('not_found');
  });
});

describe('estimateEventTokens tool-output exclusion', () => {
  const base = {
    toolCallId: 'tc1',
    status: 'completed',
    summary: 'compact summary',
  };

  test('output and outputRef do not change the token estimate (object form)', () => {
    const plain = estimateEventTokens(base);
    const inline = estimateEventTokens({ ...base, output: 'O'.repeat(100_000) });
    const ref = estimateEventTokens({
      ...base,
      outputRef: { digest: 'a'.repeat(64), byteLength: 100_000 },
    });
    expect(inline).toEqual(plain);
    expect(ref).toEqual(plain);
  });

  test('output exclusion also applies to JSON-string payloads', () => {
    const plain = estimateEventTokens(JSON.stringify(base));
    const inline = estimateEventTokens(JSON.stringify({ ...base, output: 'O'.repeat(50_000) }));
    expect(inline).toEqual(plain);
  });

  test('other fields are still counted', () => {
    const plain = estimateEventTokens(base);
    const longer = estimateEventTokens({ ...base, summary: 'compact summary plus more text' });
    expect(longer.tokenCount).toBeGreaterThan(plain.tokenCount);
  });
});

describe('handoff replay ignores display-only tool output', () => {
  const row = (seq: number, turnId: string, kind: string, payload: unknown): HandoffSourceRow => ({
    seq: String(seq),
    turnId,
    kind,
    presetId: 'builder',
    payloadJson: JSON.stringify(payload),
  });

  const rowsWith = (extra: Record<string, unknown>): HandoffSourceRow[] => [
    row(1, 't1', 'turn.started', { prompt: 'please run it' }),
    row(2, 't1', 'tool.call', { toolCallId: 'tc1', title: 'Run', status: 'pending' }),
    row(3, 't1', 'tool.update', {
      toolCallId: 'tc1',
      status: 'completed',
      summary: 'summary-only',
      ...extra,
    }),
    row(4, 't1', 'text.range', { startByte: 0, text: 'done' }),
  ];

  const compile = (rows: HandoffSourceRow[]) =>
    compileHandoffPacket({
      packetId: 'pkt-output',
      threadId: 'thread-1',
      rows,
      sourceRoute: 'acp',
      sourceHarnessId: 'opencode',
      targetRoute: 'acp',
      targetHarnessId: 'gemini-cli',
      budgetBytes: 64_000,
    });

  test('old payloads without output, inline output, and outputRef all replay only the summary', async () => {
    const secret = 'DISPLAY-ONLY-SECRET-OUTPUT';
    const oldPacket = await compile(rowsWith({}));
    const inlinePacket = await compile(rowsWith({ output: secret }));
    const refPacket = await compile(
      rowsWith({ outputRef: { digest: 'b'.repeat(64), byteLength: secret.length } }),
    );

    for (const packet of [oldPacket, inlinePacket, refPacket]) {
      expect(packet.renderedReplay).toContain('summary-only');
      expect(packet.renderedReplay).not.toContain(secret);
      expect(packet.packetJson).not.toContain(secret);
    }
    expect(inlinePacket.renderedReplay).toBe(oldPacket.renderedReplay);
    expect(refPacket.renderedReplay).toBe(oldPacket.renderedReplay);
  });
});
