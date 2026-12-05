import { describe, expect, test } from 'bun:test';
import {
  clampHandoffBudget,
  compileHandoffPacket,
  FIRST_USER_PREFIX_GRAPHEME_LIMIT,
  type HandoffReplayItem,
  type HandoffSourceRow,
  hydrateStoredHandoffPacket,
  selectHistoryWithinBudget,
  truncateHandoffText,
} from '../src/acp/handoff';

const HEADER = 'Usagii context handoff for thread t-1 (acp:a -> acp:b).';
const bytes = (s: string) => Buffer.byteLength(s, 'utf8');

/** mulberry32: small deterministic PRNG for the property loops. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ALPHABET = ['a', 'b', ' ', '\n', 'é', '中', '😀', '👩‍💻', 'é', '🇯🇵'];
function randomText(next: () => number, maxLen: number): string {
  const len = Math.floor(next() * maxLen);
  let out = '';
  for (let i = 0; i < len; i++) out += ALPHABET[Math.floor(next() * ALPHABET.length)];
  return out;
}

function isWellFormed(s: string): boolean {
  return new TextDecoder().decode(new TextEncoder().encode(s)) === s;
}

function item(
  itemId: string,
  role: HandoffReplayItem['role'],
  kind: HandoffReplayItem['kind'],
  text: string,
): HandoffReplayItem {
  return { itemId, seq: '1', role, kind, text };
}

/** Random history where tool calls and results are separate items, so pairing is observable. */
function randomItems(next: () => number, turns: number): HandoffReplayItem[] {
  const items: HandoffReplayItem[] = [];
  for (let t = 0; t < turns; t++) {
    const huge = next() < 0.1 ? 40_000 : 600;
    items.push(item(`turn:${t}:user`, 'user', 'turn', randomText(next, huge)));
    if (next() < 0.5)
      items.push(item(`turn:${t}:thought`, 'assistant', 'thought', randomText(next, 400)));
    const tools = Math.floor(next() * 4);
    for (let k = 0; k < tools; k++) {
      items.push(item(`turn:${t}:tool:c${k}:call`, 'assistant', 'tool', `run ${k}`));
      items.push(
        item(
          `turn:${t}:tool:c${k}:result`,
          'assistant',
          'tool',
          randomText(next, next() < 0.2 ? 20_000 : 500),
        ),
      );
    }
    if (next() < 0.8)
      items.push(item(`turn:${t}:assistant`, 'assistant', 'turn', randomText(next, 900)));
  }
  if (next() < 0.5) items.push(item('ref:file-a', 'system', 'attachment', 'file-a'));
  return items;
}

function rowsFor(
  turns: ReadonlyArray<{ prompt: string; reply: string; tool?: string }>,
): HandoffSourceRow[] {
  const rows: HandoffSourceRow[] = [];
  let seq = 1;
  const row = (turnId: string, kind: string, payload: unknown) =>
    rows.push({
      seq: String(seq++),
      turnId,
      kind,
      presetId: 'builder',
      payloadJson: JSON.stringify(payload),
    });
  turns.forEach((t, i) => {
    const turnId = `t${i}`;
    row(turnId, 'turn.started', { prompt: t.prompt });
    if (t.tool) {
      row(turnId, 'tool.call', { toolCallId: `tc${i}`, title: 'Run tests', status: 'pending' });
      row(turnId, 'tool.update', { toolCallId: `tc${i}`, status: 'completed', summary: t.tool });
    }
    row(turnId, 'text.range', { startByte: 0, text: t.reply });
  });
  return rows;
}

const baseInput = {
  packetId: 'pkt-1',
  threadId: 'thread-1',
  sourceRoute: 'acp',
  sourceHarnessId: 'opencode',
  targetRoute: 'acp',
  targetHarnessId: 'gemini-cli',
} as const;

describe('truncateHandoffText', () => {
  test('keeps head and tail around an explicit marker within the byte limit', () => {
    const text = `${'H'.repeat(5_000)}${'M'.repeat(5_000)}${'T'.repeat(5_000)}`;
    const out = truncateHandoffText(text, 1_000);
    expect(bytes(out)).toBeLessThanOrEqual(1_000);
    expect(out.startsWith('HHH')).toBe(true);
    expect(out.endsWith('TTT')).toBe(true);
    const omitted = Number(/\[… (\d+) chars omitted …\]/.exec(out)?.[1]);
    expect(omitted + out.replace(/\n\[… \d+ chars omitted …\]\n/, '').length).toBe(text.length);
  });

  test('never splits graphemes or surrogate pairs', () => {
    const next = rng(7);
    for (let i = 0; i < 200; i++) {
      const text = randomText(next, 3_000);
      const limit = 40 + Math.floor(next() * 400);
      const out = truncateHandoffText(text, limit, next());
      expect(bytes(out)).toBeLessThanOrEqual(limit);
      expect(isWellFormed(out)).toBe(true);
    }
    const family = '👩‍💻'.repeat(200);
    const out = truncateHandoffText(family, 120);
    const kept = out.replace(/\n\[… \d+ chars omitted …\]\n/, '');
    expect(kept.length % '👩‍💻'.length).toBe(0);
  });

  test('returns empty when not even the marker fits', () => {
    expect(truncateHandoffText('x'.repeat(500), 20)).toBe('');
    expect(truncateHandoffText('short', 20)).toBe('short');
  });
});

describe('selectHistoryWithinBudget', () => {
  test('never keeps a tool call without its result', () => {
    const next = rng(11);
    for (let run = 0; run < 150; run++) {
      const items = randomItems(next, 1 + Math.floor(next() * 12));
      const budget = clampHandoffBudget(1_024 + Math.floor(next() * 20_000));
      const { selected } = selectHistoryWithinBudget({
        items,
        coverageHeader: HEADER,
        budgetBytes: budget,
      });
      const ids = new Set(selected.map((i) => i.itemId));
      for (const id of ids) {
        if (id.endsWith(':call')) expect(ids.has(id.replace(/:call$/, ':result'))).toBe(true);
        if (id.endsWith(':result')) expect(ids.has(id.replace(/:result$/, ':call'))).toBe(true);
      }
    }
  });

  test('keeps older turns whole or not at all', () => {
    const items: HandoffReplayItem[] = [];
    for (let t = 0; t < 8; t++) {
      items.push(item(`turn:${t}:user`, 'user', 'turn', `ask ${t} ${'u'.repeat(300)}`));
      items.push(
        item(`turn:${t}:assistant`, 'assistant', 'turn', `answer ${t} ${'a'.repeat(300)}`),
      );
    }
    const { selected } = selectHistoryWithinBudget({
      items,
      coverageHeader: HEADER,
      budgetBytes: 2_500,
    });
    const ids = new Set(selected.map((i) => i.itemId));
    for (let t = 1; t < 7; t++) {
      expect(ids.has(`turn:${t}:user`)).toBe(ids.has(`turn:${t}:assistant`));
    }
    expect(ids.has('turn:7:user')).toBe(true);
    expect(ids.has('turn:0:user')).toBe(true);
  });

  test('a huge latest user message is truncated with a marker, not dropped', () => {
    const latest = `START-OF-INTENT ${'x'.repeat(200_000)} END-OF-INTENT`;
    const items = [
      item('turn:0:user', 'user', 'turn', 'first goal'),
      item('turn:0:assistant', 'assistant', 'turn', 'ok'),
      item('turn:1:user', 'user', 'turn', latest),
    ];
    const out = selectHistoryWithinBudget({ items, coverageHeader: HEADER, budgetBytes: 4_000 });
    expect(bytes(out.renderedReplay)).toBeLessThanOrEqual(4_000);
    const kept = out.selected.find((i) => i.itemId === 'turn:1:user');
    expect(kept?.text).toContain('START-OF-INTENT');
    expect(kept?.text).toContain('END-OF-INTENT');
    expect(kept?.text).toMatch(/\[… \d+ chars omitted …\]/);
    expect(out.truncatedItemIds).toContain('turn:1:user');
    expect(out.selected.map((i) => i.itemId)).toContain('turn:0:user');
  });

  test('stablePrefix caps the raw first prompt and is identical at any budget', () => {
    const firstPrompt = `${'a'.repeat(6_000)}TAIL-MARKER`;
    const items = [
      item('turn:0:user', 'user', 'turn', firstPrompt),
      item('turn:0:assistant', 'assistant', 'turn', 'ok'),
      item('turn:1:user', 'user', 'turn', `latest ${'p'.repeat(2_000)}`),
      item('turn:1:assistant', 'assistant', 'turn', `reply ${'r'.repeat(2_000)}`),
    ];
    const tiny = selectHistoryWithinBudget({ items, coverageHeader: HEADER, budgetBytes: 1_024 });
    const large = selectHistoryWithinBudget({
      items,
      coverageHeader: HEADER,
      budgetBytes: 30_000,
    });
    expect(tiny.stablePrefix).toBe(large.stablePrefix);
    // ASCII here, so graphemes == code units: excerpt is exactly the first N chars, no tail.
    expect(tiny.stablePrefix.endsWith(firstPrompt.slice(0, FIRST_USER_PREFIX_GRAPHEME_LIMIT))).toBe(
      true,
    );
    expect(tiny.stablePrefix).not.toContain('TAIL-MARKER');
    // The tiny rendered replay really does truncate (or omit) that line, unlike the hash input.
    expect(tiny.renderedReplay).not.toBe(large.renderedReplay);
    expect(bytes(tiny.renderedReplay)).toBeLessThanOrEqual(1_024);
  });

  test('summarizes the dropped middle of an oversized latest turn', () => {
    const items = [
      item('turn:0:user', 'user', 'turn', 'do the thing'),
      ...Array.from({ length: 6 }, (_, k) => [
        item(`turn:0:tool:c${k}:call`, 'assistant', 'tool', `step ${k}`),
        item(`turn:0:tool:c${k}:result`, 'assistant', 'tool', 'r'.repeat(900)),
      ]).flat(),
      item('turn:0:assistant', 'assistant', 'turn', 'FINAL REPLY'),
    ];
    const out = selectHistoryWithinBudget({ items, coverageHeader: HEADER, budgetBytes: 1_024 });
    expect(bytes(out.renderedReplay)).toBeLessThanOrEqual(1_024);
    expect(out.renderedReplay).toContain('do the thing');
    expect(out.renderedReplay).toContain('FINAL REPLY');
    expect(out.renderedReplay).toMatch(/intermediate items? of the latest turn omitted/);
    expect(out.contextMessages.some((m) => m.content.includes('of the latest turn omitted'))).toBe(
      true,
    );
  });

  test('truncates oversized tool output tail-first instead of dropping the turn', () => {
    const log = `${'noise\n'.repeat(4_000)}FATAL: assertion failed`;
    const items = [
      item('turn:0:user', 'user', 'turn', 'run the tests'),
      item('turn:0:tool:t:call', 'assistant', 'tool', 'bun test'),
      item('turn:0:tool:t:result', 'assistant', 'tool', log),
      item('turn:0:assistant', 'assistant', 'turn', 'tests fail'),
    ];
    const out = selectHistoryWithinBudget({ items, coverageHeader: HEADER, budgetBytes: 2_000 });
    expect(out.omittedItemIds).toEqual([]);
    expect(out.renderedReplay).toContain('FATAL: assertion failed');
    expect(out.truncatedItemIds).toEqual(['turn:0:tool:t:result']);
  });

  test('emitted packet is never over budget and always holds the latest user message', () => {
    const next = rng(2026);
    for (let run = 0; run < 300; run++) {
      const items = randomItems(next, Math.floor(next() * 25));
      const budget = clampHandoffBudget(Math.floor(next() * 70_000));
      const out = selectHistoryWithinBudget({ items, coverageHeader: HEADER, budgetBytes: budget });
      expect(bytes(out.renderedReplay)).toBeLessThanOrEqual(budget);
      expect(isWellFormed(out.renderedReplay)).toBe(true);
      expect(out.selected.length + out.omittedItemIds.length).toBe(items.length);
      // stablePrefix is the budget-independent hash input: it is a byte prefix of the
      // rendered replay only when the first prompt survived verbatim (at tiny budgets that
      // line is truncated in renderedReplay but not in the hashed excerpt).
      const firstUser = items.find((i) => i.role === 'user' && i.kind !== 'attachment');
      const keptFirst = firstUser
        ? out.selected.find((i) => i.itemId === firstUser.itemId)
        : undefined;
      if (firstUser && keptFirst?.text === firstUser.text) {
        expect(out.renderedReplay.startsWith(out.stablePrefix)).toBe(true);
      }
      expect(out.stablePrefix.startsWith(out.contextHeader)).toBe(true);
      expect(out.renderedReplay.endsWith(out.contextTrailer)).toBe(true);
      const latestUser = items.findLast((i) => i.role === 'user');
      if (latestUser) expect(out.selected.map((i) => i.itemId)).toContain(latestUser.itemId);
    }
  });

  test('trailer lists the actually omitted IDs and the header carries no counters', () => {
    const items = Array.from({ length: 40 }, (_, t) => [
      item(`turn:${t}:user`, 'user', 'turn', 'u'.repeat(200)),
      item(`turn:${t}:assistant`, 'assistant', 'turn', 'a'.repeat(200)),
    ]).flat();
    const out = selectHistoryWithinBudget({ items, coverageHeader: HEADER, budgetBytes: 3_000 });
    expect(out.contextHeader).not.toMatch(/\d+ verbatim items/);
    expect(out.contextTrailer).toContain(`omitted ${out.omittedItemIds.length} items`);
    expect(out.contextTrailer).toContain(out.omittedItemIds.at(-1) ?? '<none>');
  });
});

describe('compileHandoffPacket', () => {
  const turns = Array.from({ length: 10 }, (_, i) => ({
    prompt: i === 0 ? 'Build the auth module' : `follow-up ${i} ${'p'.repeat(400)}`,
    reply: `reply ${i} ${'r'.repeat(400)}`,
    tool: `ran ${i}`,
  }));

  test('is deterministic for identical input', async () => {
    const input = { ...baseInput, rows: rowsFor(turns), budgetBytes: 3_000 };
    const a = await compileHandoffPacket(input);
    const b = await compileHandoffPacket(input);
    expect(a.packetJson).toBe(b.packetJson);
    expect(a.digest).toBe(b.digest);
    expect(a.prefixHash).toBe(b.prefixHash);
  });

  test('prefixHash is unchanged when only the budget or omitted count changes', async () => {
    const rows = rowsFor(turns);
    const small = await compileHandoffPacket({ ...baseInput, rows, budgetBytes: 2_000 });
    const large = await compileHandoffPacket({ ...baseInput, rows, budgetBytes: 30_000 });
    const longer = await compileHandoffPacket({
      ...baseInput,
      rows: rowsFor([...turns, { prompt: 'one more', reply: 'done' }]),
      budgetBytes: 2_000,
    });
    expect(small.omittedCount).toBeGreaterThan(0);
    expect(large.omittedCount).toBe(0);
    expect(small.prefixHash).toBe(large.prefixHash);
    expect(longer.prefixHash).toBe(small.prefixHash);
    expect(small.digest).not.toBe(large.digest);
    // The stable opening is a byte prefix of every rendered replay.
    const opening = small.renderedReplay.slice(
      0,
      small.renderedReplay.indexOf('Build the auth module'),
    );
    expect(large.renderedReplay.startsWith(opening)).toBe(true);
    const preset = await compileHandoffPacket({
      ...baseInput,
      rows,
      budgetBytes: 2_000,
      presetInstructions: 'x',
    });
    expect(preset.prefixHash).not.toBe(small.prefixHash);
  });

  test('prefixHash ignores budget truncation of the first prompt but tracks its raw text', async () => {
    const firstPrompt = `ORIGINAL-GOAL ${'a'.repeat(6_000)} END-OF-GOAL`;
    const makeRows = (prompt: string) =>
      rowsFor([
        { prompt, reply: `reply ${'r'.repeat(2_000)}` },
        { prompt: `follow-up ${'p'.repeat(2_000)}`, reply: `reply ${'r'.repeat(2_000)}` },
        { prompt: `latest ${'p'.repeat(2_000)}`, reply: `reply ${'r'.repeat(2_000)}` },
      ]);
    const tiny = await compileHandoffPacket({
      ...baseInput,
      rows: makeRows(firstPrompt),
      budgetBytes: 1_024,
    });
    const large = await compileHandoffPacket({
      ...baseInput,
      rows: makeRows(firstPrompt),
      budgetBytes: 30_000,
    });
    // The tiny packet really does truncate the first prompt in its rendered replay...
    expect(tiny.items.find((i) => i.itemId === 'turn:t0:user')?.text).toMatch(
      /\[… \d+ chars omitted …\]/,
    );
    expect(bytes(tiny.renderedReplay)).toBeLessThanOrEqual(1_024);
    expect(bytes(large.renderedReplay)).toBeLessThanOrEqual(30_000);
    // ...yet both hash the same budget-independent opening.
    expect(tiny.prefixHash).toBe(large.prefixHash);
    expect(tiny.digest).not.toBe(large.digest);

    const changed = await compileHandoffPacket({
      ...baseInput,
      rows: makeRows(`CHANGED-GOAL ${'a'.repeat(6_000)} END-OF-GOAL`),
      budgetBytes: 1_024,
    });
    expect(bytes(changed.renderedReplay)).toBeLessThanOrEqual(1_024);
    expect(changed.prefixHash).not.toBe(tiny.prefixHash);
  });

  test('stamps packetVersion 2 and hydrates both new and pre-version packets', async () => {
    const packet = await compileHandoffPacket({
      ...baseInput,
      rows: rowsFor(turns),
      budgetBytes: 2_000,
    });
    expect(JSON.parse(packet.packetJson).packetVersion).toBe(2);
    expect(bytes(packet.renderedReplay)).toBeLessThanOrEqual(2_000);
    const hydrated = hydrateStoredHandoffPacket(packet.packetJson);
    expect(hydrated.renderedReplay).toBe(packet.renderedReplay);
    expect(hydrated.contextMessages).toEqual(packet.contextMessages);

    // Shape written before packetVersion existed (header first, counters inline).
    const legacy = JSON.stringify({
      packetId: 'old',
      threadId: 'thread-1',
      sourceRoute: 'acp',
      sourceHarnessId: 'opencode',
      targetRoute: 'acp',
      targetHarnessId: 'gemini-cli',
      digest: 'd'.repeat(64),
      prefixHash: 'p'.repeat(64),
      selectedCount: 2,
      omittedCount: 0,
      omittedItemIds: [],
      items: [],
      contextHeader: 'Usagii context handoff ...\nSelected 2 verbatim items; omitted 0 items.',
      renderedReplay: 'Usagii context handoff ...\n[turn:a:user turn/user] hi',
      contextMessages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'hello' },
      ],
    });
    expect(hydrateStoredHandoffPacket(legacy)).toEqual({
      renderedReplay: 'Usagii context handoff ...\n[turn:a:user turn/user] hi',
      contextMessages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'hello' },
      ],
    });
  });
});
