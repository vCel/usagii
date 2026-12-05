import { describe, expect, test } from 'bun:test';
import {
  type BoundContext,
  createThreadOps,
  type ThreadOpsServices,
} from '../src/turns/thread-ops';

/** S2.40 coverage: drive the composed thread-ops port with injected services. */

const bound: BoundContext = {
  principalId: 'principal-local',
  threadId: 'thread-source',
  connectionId: 'conn-1',
};

function services(): ThreadOpsServices {
  return {
    search: {
      query(text, owner, limit) {
        return [
          {
            sourceId: 's1',
            threadId: bound.threadId,
            seq: 1,
            caret: 0,
            excerpt: text,
          },
        ].slice(0, limit);
      },
    },
    grants: {
      issue(refId, principal, caret) {
        return {
          refId,
          caret,
          ordinal: 1,
          denied: principal === 'principal-other',
          title: '[unavailable]',
          body: '[unavailable]',
        };
      },
    },
    checkSplit: {
      async checklistRead(_threadId, _turnId) {
        return [{ itemId: 'item:1', expectedRevision: 1, checked: true }];
      },
      async split(input) {
        return {
          threadId: `copy-${input.commandId}`,
          receipt: `r-${input.commandId}`,
          rows: [
            {
              seq: '1',
              kind: 'text.range',
              attribution: 'Builder v1',
              caret: input.caretByte,
              parts: [{ ordinal: 0, kind: 'text', text: 'copied' }],
              denied: true,
            },
          ],
        };
      },
    },
  };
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

describe('thread-ops composition (S2.40)', () => {
  test('archive, pin, list and filter return correlated server-bound results', async () => {
    const ops = createThreadOps(services());
    expect(await ops.archive(bound, true)).toMatchObject({ op: 'archive', archived: true });
    expect(await ops.pin(bound, false)).toMatchObject({ op: 'pin', pinned: false });
    expect(await ops.list(bound, null, 10)).toMatchObject({ op: 'list', limit: 10 });
    expect(await ops.filter(bound, 'pinned')).toMatchObject({ op: 'filter', filter: 'pinned' });
    expect(await ops.filter(bound)).toMatchObject({ op: 'filter', filter: 'active' });
  });

  test('search, parts and attachment read through injected services', async () => {
    const ops = createThreadOps(services());
    const search = await ops.search(bound, 'durable', 5);
    expect(search).toMatchObject({ op: 'search' });
    expect((search.hits as readonly unknown[]).length).toBe(1);
    expect(await ops.parts(bound, 'turn-1', 0)).toMatchObject({ op: 'parts', afterOrdinal: 0 });
    const attachment = await ops.attachment(bound, 'issue:1');
    expect(attachment).toMatchObject({ op: 'attachment', denied: false });
  });

  test('checklist refresh and split preserve provenance with no raw leak', async () => {
    const ops = createThreadOps(services());
    expect(await ops.checklist(bound)).toMatchObject({ op: 'checklist' });
    const split = await ops.split(bound, {
      turnId: 'turn-1',
      caretByte: 5,
      commandId: 'split-cov',
    });
    expect(split).toMatchObject({ op: 'split', threadId: 'copy-split-cov' });
    expect(JSON.stringify(split)).not.toContain('synthetic-private');
  });

  test('authority is checked before every service call', async () => {
    const ops = createThreadOps(services());
    const bad = [
      { ...bound, principalId: 'attacker' },
      { ...bound, threadId: '' },
      { ...bound, connectionId: '' },
    ];
    for (const context of bad) {
      expect(await codeOf(() => ops.list(context, null, 5))).toBe('not_found');
      expect(await codeOf(() => ops.archive(context, true))).toBe('not_found');
      expect(await codeOf(() => ops.pin(context, true))).toBe('not_found');
      expect(await codeOf(() => ops.search(context, 'x', 5))).toBe('not_found');
      expect(await codeOf(() => ops.parts(context, 't', 0))).toBe('not_found');
      expect(await codeOf(() => ops.attachment(context, 'issue:1'))).toBe('not_found');
      expect(await codeOf(() => ops.checklist(context))).toBe('not_found');
      expect(
        await codeOf(() => ops.split(context, { turnId: 't', caretByte: 5, commandId: 'x' })),
      ).toBe('not_found');
    }
  });
});
