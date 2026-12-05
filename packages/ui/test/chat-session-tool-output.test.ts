import './setup-dom';
import { describe, expect, test } from 'bun:test';
import { createNoopChatIpc } from '../src/AppShell';
import { mapThinkingSteps } from '../src/components/chat/thinking/thinking-steps';
import { createChatSession, truncateToGraphemes } from '../src/lib/chat-session';

const TURN = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const BIG_REF = { digest: 'd'.repeat(64), byteLength: 12_345 } as const;

function row(seq: string, kind: string, payload: Record<string, unknown>) {
  return {
    seq,
    turnId: TURN,
    kind,
    presetId: 'builder' as const,
    presetVersion: 1,
    createdAt: Number(seq),
    payloadJson: JSON.stringify(payload),
  };
}

describe('tool output hydration', () => {
  test('inline output, outputRef, and old payloads without either all hydrate', async () => {
    const rows = [
      row('1', 'turn.started', { prompt: 'hi', agent: { route: 'acp', model: 'm' } }),
      row('2', 'tool.call', {
        toolCallId: 'tc1',
        title: 'Edit file',
        toolKind: 'edit',
        status: 'pending',
      }),
      row('3', 'tool.update', {
        toolCallId: 'tc1',
        status: 'completed',
        summary: 'short',
        output: 'FULL INLINE OUTPUT',
        exitCode: 0,
      }),
      row('4', 'tool.update', {
        toolCallId: 'tc2',
        title: 'Edit other',
        toolKind: 'edit',
        status: 'completed',
        summary: 'big short',
        outputRef: BIG_REF,
      }),
      row('5', 'tool.update', {
        toolCallId: 'tc3',
        title: 'Edit legacy',
        toolKind: 'edit',
        status: 'completed',
        summary: 'old summary',
      }),
    ];
    const session = createChatSession({
      ...createNoopChatIpc(),
      openThread: async (threadId) => ({
        threadId,
        title: 'T',
        archived: false,
        pinned: false,
        rows,
        nextAfterSeq: null,
      }),
    });
    try {
      await session.createAndOpenThread('T');
      const turn = session.activeThread()?.turns[0];
      expect(turn).toBeTruthy();
      const byId = new Map(turn?.tools.map((t) => [t.toolCallId, t]));

      expect(byId.get('tc1')?.fullOutput).toBe('FULL INLINE OUTPUT');
      expect(byId.get('tc1')?.summary).toBe('short');
      expect(byId.get('tc2')?.outputRef).toEqual(BIG_REF);
      expect(byId.get('tc2')?.fullOutput).toBeUndefined();
      // Old payloads carry neither field and load unchanged.
      expect(byId.get('tc3')?.summary).toBe('old summary');
      expect(byId.get('tc3')?.fullOutput).toBeUndefined();
      expect(byId.get('tc3')?.outputRef).toBeUndefined();

      // The thinking-step model carries the fields without changing summary rendering data.
      const steps = mapThinkingSteps(turn?.activity ?? [], turn?.plan ?? [], false);
      const editStep = steps.find((s) => s.kind === 'edit');
      expect(editStep?.summary).toContain('short');
      expect(editStep?.fullOutput).toBe('FULL INLINE OUTPUT');
      expect(steps.find((s) => s.outputRef)?.outputRef).toEqual(BIG_REF);
    } finally {
      session.dispose();
    }
  });

  test('fetchToolOutput lazily fetches a text blob by ref digest', async () => {
    const seen: string[] = [];
    const session = createChatSession({
      ...createNoopChatIpc(),
      getTextBlob: async (digest) => {
        seen.push(digest);
        return {
          digest,
          mediaType: 'text/plain' as const,
          byteLength: 9,
          contentText: 'lazy text',
        };
      },
    });
    try {
      expect(await session.fetchToolOutput?.(BIG_REF)).toBe('lazy text');
      expect(seen).toEqual([BIG_REF.digest]);
    } finally {
      session.dispose();
    }
  });
});

describe('truncateToGraphemes', () => {
  const FAMILY = '👨‍👩‍👧‍👦';

  test('never splits surrogate pairs or ZWJ emoji at the boundary', () => {
    expect(truncateToGraphemes('😀😀😀', 2)).toBe('😀😀');
    const text = `${'a'.repeat(63)}${FAMILY}tail`;
    expect(truncateToGraphemes(text, 64)).toBe(`${'a'.repeat(63)}${FAMILY}`);
    expect(truncateToGraphemes(text, 63)).toBe('a'.repeat(63));
    expect(truncateToGraphemes('abc', 0)).toBe('');
    expect(truncateToGraphemes('abc', 10)).toBe('abc');
  });

  test('side-chat title keeps the full emoji cluster instead of a lone surrogate', async () => {
    const session = createChatSession(createNoopChatIpc());
    try {
      const anchorText = `${'a'.repeat(63)}${FAMILY}tail`;
      session.openSideChat({
        messageId: 'm1',
        revision: 1,
        partOrdinal: 0,
        utf16Start: 0,
        utf16End: anchorText.length,
        text: anchorText,
        prefix: '',
        suffix: '',
      });
      session.askSideChat('what is this?');
      const reply = session.sideChat().entries.find((e) => e.role === 'assistant');
      expect(reply?.text).toBe(`Aside on "${'a'.repeat(63)}${FAMILY}": what is this?`);
      expect(reply?.text).not.toMatch(
        /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/,
      );
    } finally {
      session.dispose();
    }
  });
});
