import { describe, expect, test } from 'bun:test';

/**
 * S2.31 RED: checklist read/refresh and split ops are absent. Loaded through a
 * string variable with typed local ports so TypeScript stays green while bun
 * test fails RED on the missing read/split path. No second toggle mutation and
 * no source-thread mutation are assumed.
 */

interface CheckItem {
  readonly itemId: string;
  readonly expectedRevision: number;
  readonly checked: boolean;
}
interface Part {
  readonly ordinal: number;
  readonly kind: 'text' | 'blob';
  readonly text?: string;
  readonly digest?: string;
  readonly blobRef?: string;
}
interface AnchoredRow {
  readonly seq: string;
  readonly kind: string;
  readonly attribution: string;
  readonly caret: number;
  readonly parts: readonly Part[];
  readonly denied?: boolean;
}
interface SplitResult {
  readonly threadId: string;
  readonly receipt: string;
  readonly rows: readonly AnchoredRow[];
}
interface CheckedOpsPort {
  checklistRead(threadId: string, turnId: string): Promise<readonly CheckItem[]>;
  checklistRefresh(threadId: string, turnId: string, itemId: string): Promise<CheckItem>;
  toggle(input: {
    threadId: string;
    turnId: string;
    itemId: string;
    expectedRevision: number;
    checked: boolean;
  }): Promise<{ revision: number; writes: number }>;
  split(input: {
    sourceThreadId: string;
    turnId: string;
    caretByte: number;
    commandId: string;
  }): Promise<SplitResult>;
  sourceDigest(threadId: string): Promise<string>;
  threads(): readonly string[];
  writes(): number;
}
interface CheckedOpsModule {
  createCheckedOps(): CheckedOpsPort;
}

const modulePath = '../src/turns/check-split';
async function loadOps(): Promise<CheckedOpsPort> {
  const module = (await import(modulePath)) as CheckedOpsModule;
  return module.createCheckedOps();
}

async function codeOf(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
    return undefined;
  } catch (error) {
    if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
      return error.code;
    }
    throw error;
  }
}

const SOURCE = 'thread-source';
const TURN = 'turn-1';

describe('S2.31 checklist refresh and split (RED until S2.38)', () => {
  test('check-split port is importable with the expected exports', async () => {
    const module = (await import(modulePath)) as CheckedOpsModule;
    expect(typeof module.createCheckedOps).toBe('function');
    const ops = module.createCheckedOps();
    expect(typeof ops.toggle).toBe('function');
    expect(typeof ops.split).toBe('function');
    expect(typeof ops.checklistRead).toBe('function');
  });

  test('stale refresh writes nothing; single toggle path increments revision once', async () => {
    const ops = await loadOps();
    const empty = await ops.checklistRead(SOURCE, TURN);
    expect(empty).toEqual([]);
    const first = await ops.toggle({
      threadId: SOURCE,
      turnId: TURN,
      itemId: 'item:1',
      expectedRevision: 0,
      checked: true,
    });
    expect((await ops.checklistRead(SOURCE, TURN)).length).toBe(1);
    expect(first.revision).toBe(1);
    const before = ops.writes();
    const refreshed = await ops.checklistRefresh(SOURCE, TURN, 'item:1');
    expect(refreshed.expectedRevision).toBe(1);
    expect(ops.writes()).toBe(before);
    const stale = await codeOf(() =>
      ops.toggle({
        threadId: SOURCE,
        turnId: TURN,
        itemId: 'item:1',
        expectedRevision: 0,
        checked: false,
      }),
    );
    expect(stale).toBeDefined();
    expect(ops.writes()).toBe(before);
  });

  test('accepted split copies ordered parts with fresh IDs and unchanged source digest', async () => {
    const ops = await loadOps();
    const digestBefore = await ops.sourceDigest(SOURCE);
    const result = await ops.split({
      sourceThreadId: SOURCE,
      turnId: TURN,
      caretByte: 5,
      commandId: 'split-1',
    });
    expect(result.threadId).not.toBe(SOURCE);
    expect(result.receipt).toBeTruthy();
    expect(result.rows.length).toBeGreaterThan(0);
    const ordinals = result.rows[0]?.parts.map((p) => p.ordinal) ?? [];
    expect(ordinals).toEqual([...ordinals].sort((a, b) => a - b));
    expect(await ops.sourceDigest(SOURCE)).toBe(digestBefore);
    expect(ops.threads()).toContain(result.threadId);
  });

  test('duplicate split creates no second copy or orphan', async () => {
    const ops = await loadOps();
    const first = await ops.split({
      sourceThreadId: SOURCE,
      turnId: TURN,
      caretByte: 5,
      commandId: 'split-dup',
    });
    const threadsAfterFirst = [...ops.threads()];
    const second = await ops.split({
      sourceThreadId: SOURCE,
      turnId: TURN,
      caretByte: 5,
      commandId: 'split-dup',
    });
    expect(second.threadId).toBe(first.threadId);
    expect(ops.threads()).toEqual(threadsAfterFirst);
  });

  test('surrogate-pair and atomic-part boundaries are rejected without a copy', async () => {
    const ops = await loadOps();
    const before = ops.threads().length;
    for (const caretByte of [1, 3]) {
      const code = await codeOf(() =>
        ops.split({
          sourceThreadId: SOURCE,
          turnId: TURN,
          caretByte,
          commandId: `split-bad-${caretByte}`,
        }),
      );
      expect(code).toBeDefined();
    }
    expect(ops.threads().length).toBe(before);
  });

  test('grant denial on a copied anchor hides private content', async () => {
    const ops = await loadOps();
    const copy = await ops.split({
      sourceThreadId: SOURCE,
      turnId: TURN,
      caretByte: 5,
      commandId: 'split-grant',
    });
    expect(copy.rows.every((row) => row.denied !== true || !('text' in row))).toBe(true);
    const serialised = JSON.stringify(copy.rows);
    expect(serialised).not.toContain('synthetic-private');
  });
});
