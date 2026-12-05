import { describe, expect, test } from 'bun:test';

interface JournalEntryIdentity {
  eventId: string;
  turnId: string;
  idempotencyKey: string;
}

type JournalEntry = JournalEntryIdentity &
  (
    | { kind: 'text.range'; payload: { startByte: number; text: string } }
    | {
        kind: 'checklist.changed';
        payload: {
          itemId: string;
          expectedRevision: number;
          resultingRevision: number;
          checked: boolean;
        };
      }
    | {
        kind: 'attachment.added';
        payload: {
          ref: { id: string; kind: 'issue' | 'pr' };
          caretOffset: number;
          ordinal: number;
        };
      }
  );

interface JournalBatchInput {
  commandId: string;
  threadId: string;
  preset: { id: 'builder' | 'reviewer'; version: 1 };
  entries: readonly JournalEntry[];
}

interface ParsedJournalBatch extends JournalBatchInput {
  actorId: string;
}

interface JournalBatchModule {
  parseJournalBatch(input: unknown, boundPrincipalId: string): ParsedJournalBatch;
  digestJournalBatch(batch: ParsedJournalBatch): string | Promise<string>;
}

const modulePath = '../src/journal-batch';
const { parseJournalBatch, digestJournalBatch }: JournalBatchModule = await import(modulePath);

const principal = 'local-principal';
const privateValue = 'private-value-not-for-errors';
const text = {
  eventId: 'event-text',
  turnId: 'turn-1',
  idempotencyKey: 'delivery-text',
  kind: 'text.range',
  payload: { startByte: 0, text: '你好 🌊' },
} as const satisfies JournalEntry;
const checklist = {
  eventId: 'event-checklist',
  turnId: 'turn-1',
  idempotencyKey: 'delivery-checklist',
  kind: 'checklist.changed',
  payload: { itemId: 'item-1', expectedRevision: 0, resultingRevision: 1, checked: true },
} as const satisfies JournalEntry;
const attachment = {
  eventId: 'event-attachment',
  turnId: 'turn-1',
  idempotencyKey: 'delivery-attachment',
  kind: 'attachment.added',
  payload: { ref: { id: 'local-ref', kind: 'issue' }, caretOffset: 3, ordinal: 0 },
} as const satisfies JournalEntry;
const batch = {
  commandId: 'command-1',
  threadId: 'thread-1',
  preset: { id: 'builder', version: 1 },
  entries: [text, checklist, attachment],
} as const satisfies JournalBatchInput;

function digest(input: unknown, boundPrincipalId = principal): string | Promise<string> {
  return digestJournalBatch(parseJournalBatch(input, boundPrincipalId));
}

function reverseObjectKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reverseObjectKeys);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .reverse()
      .map(([key, child]) => [key, reverseObjectKeys(child)]),
  );
}

function expectInvalid(input: unknown): void {
  try {
    parseJournalBatch(input, principal);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    expect(error.message).toBe('invalid_event');
    expect(error.cause).toBeUndefined();
    expect(JSON.stringify(error)).not.toContain(privateValue);
    expect(error.stack ?? '').not.toContain(privateValue);
    return;
  }
  throw new Error('Expected invalid_event');
}

function entriesOfLength(length: number): JournalEntry[] {
  return Array.from({ length }, (_, index) => ({
    ...text,
    eventId: `event-${index}`,
    idempotencyKey: `delivery-${index}`,
  }));
}

describe('internal journal batches', () => {
  test('preserves ordered payloads and attributes the batch to the bound principal', () => {
    expect(parseJournalBatch(batch, principal)).toEqual({ ...batch, actorId: principal });
    const reviewer = {
      ...batch,
      preset: { id: 'reviewer', version: 1 },
      entries: [
        { ...attachment, payload: { ...attachment.payload, ref: { id: 'pr-1', kind: 'pr' } } },
      ],
    } as const satisfies JournalBatchInput;
    expect(parseJournalBatch(reviewer, principal)).toEqual({ ...reviewer, actorId: principal });
    expectInvalid({ ...batch, actorId: privateValue });
    expectInvalid({ ...batch, preset: { id: privateValue, version: 1 } });
    expectInvalid({ ...batch, preset: { id: 'builder', version: 2 } });
  });

  test('canonical digest ignores property order at every depth and excludes the command ID', async () => {
    const original = await digest(batch);
    expect(original).toMatch(/^[0-9a-f]{64}$/);
    expect(await digest(reverseObjectKeys(batch))).toBe(original);
    expect(await digest({ ...batch, commandId: 'command-2' })).toBe(original);
  });

  test('canonical digest includes preset, actor, content and entry order', async () => {
    const original = await digest(batch);
    expect(await digest({ ...batch, preset: { id: 'reviewer', version: 1 } })).not.toBe(original);
    expect(await digest(batch, 'other-principal')).not.toBe(original);
    expect(
      await digest({
        ...batch,
        entries: [
          { ...text, payload: { ...text.payload, text: '你好 🌙' } },
          checklist,
          attachment,
        ],
      }),
    ).not.toBe(original);
    expect(await digest({ ...batch, entries: [checklist, text, attachment] })).not.toBe(original);
  });

  test('does not accept clocks or assigned cursors as canonical input', () => {
    expectInvalid({ ...batch, createdAt: 100 });
    expectInvalid({ ...batch, cursor: '9007199254740993' });
    for (const assigned of [{ createdAt: 100 }, { seq: '9007199254740993' }, { threadRev: 1 }]) {
      expectInvalid({ ...batch, entries: [{ ...text, ...assigned }, checklist, attachment] });
    }
  });

  test('accepts 1–128 entries with distinct event IDs', () => {
    for (const length of [1, 128]) {
      expect(
        parseJournalBatch({ ...batch, entries: entriesOfLength(length) }, principal).entries,
      ).toHaveLength(length);
    }
    expectInvalid({ ...batch, entries: [] });
    expectInvalid({ ...batch, entries: entriesOfLength(129) });
    expectInvalid({
      ...batch,
      entries: [text, { ...checklist, eventId: text.eventId }, attachment],
    });
  });

  test('requires nonempty command, thread, turn and event IDs of at most 64 characters', () => {
    for (const id of ['x', 'x'.repeat(64)]) {
      const input = {
        ...batch,
        commandId: id,
        threadId: id,
        entries: [{ ...text, eventId: id, turnId: id }],
      };
      expect(parseJournalBatch(input, principal)).toEqual({ ...input, actorId: principal });
    }
    for (const id of ['', privateValue.padEnd(65, 'x')]) {
      expectInvalid({ ...batch, commandId: id });
      expectInvalid({ ...batch, threadId: id });
      expectInvalid({ ...batch, entries: [{ ...text, turnId: id }, checklist, attachment] });
      expectInvalid({ ...batch, entries: [{ ...text, eventId: id }, checklist, attachment] });
    }
    const { turnId: _turnId, ...withoutTurn } = text;
    expectInvalid({ ...batch, entries: [withoutTurn, checklist, attachment] });
  });

  test('rejects unknown nested fields and private ref fields without exposing their values', () => {
    expectInvalid({ ...batch, preset: { ...batch.preset, extra: privateValue } });
    for (const entry of batch.entries) {
      expectInvalid({ ...batch, entries: [{ ...entry, extra: privateValue }] });
      expectInvalid({
        ...batch,
        entries: [{ ...entry, payload: { ...entry.payload, extra: privateValue } }],
      });
    }
    for (const field of ['path', 'body']) {
      const ref = { ...attachment.payload.ref, [field]: privateValue };
      expectInvalid({
        ...batch,
        entries: [text, checklist, { ...attachment, payload: { ...attachment.payload, ref } }],
      });
    }
  });

  test('requires checklist resulting revision to be exactly expected revision plus one', () => {
    for (const resultingRevision of [0, 2]) {
      expectInvalid({
        ...batch,
        entries: [
          text,
          { ...checklist, payload: { ...checklist.payload, resultingRevision } },
          attachment,
        ],
      });
    }
  });

  test.each([-1, 0.5, Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid offsets, ordinals and revisions (%s)',
    (value) => {
      expectInvalid({
        ...batch,
        entries: [
          { ...text, payload: { ...text.payload, startByte: value } },
          checklist,
          attachment,
        ],
      });
      for (const numericField of [{ caretOffset: value }, { ordinal: value }]) {
        expectInvalid({
          ...batch,
          entries: [
            text,
            checklist,
            { ...attachment, payload: { ...attachment.payload, ...numericField } },
          ],
        });
      }
      for (const revisions of [
        { expectedRevision: value, resultingRevision: value + 1 },
        { expectedRevision: value - 1, resultingRevision: value },
      ]) {
        expectInvalid({
          ...batch,
          entries: [
            text,
            { ...checklist, payload: { ...checklist.payload, ...revisions } },
            attachment,
          ],
        });
      }
    },
  );
});
