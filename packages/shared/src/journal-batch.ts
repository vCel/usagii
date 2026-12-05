import { z } from 'zod';

const identifierSchema = z.string().min(1).max(64);
const nonnegativeIntegerSchema = z.int().nonnegative();
const entryIdentity = {
  eventId: identifierSchema,
  turnId: identifierSchema,
  idempotencyKey: identifierSchema,
};

const journalEntrySchema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...entryIdentity,
    kind: z.literal('text.range'),
    payload: z.strictObject({
      startByte: nonnegativeIntegerSchema,
      text: z.string(),
    }),
  }),
  z.strictObject({
    ...entryIdentity,
    kind: z.literal('checklist.changed'),
    payload: z
      .strictObject({
        itemId: identifierSchema,
        expectedRevision: nonnegativeIntegerSchema,
        resultingRevision: nonnegativeIntegerSchema,
        checked: z.boolean(),
      })
      .refine(
        ({ expectedRevision, resultingRevision }) => resultingRevision === expectedRevision + 1,
      ),
  }),
  z.strictObject({
    ...entryIdentity,
    kind: z.literal('attachment.added'),
    payload: z.strictObject({
      ref: z.strictObject({
        id: identifierSchema,
        kind: z.enum(['issue', 'pr']),
      }),
      caretOffset: nonnegativeIntegerSchema,
      ordinal: nonnegativeIntegerSchema,
    }),
  }),
]);

const journalBatchSchema = z.strictObject({
  commandId: identifierSchema,
  threadId: identifierSchema,
  preset: z.strictObject({
    id: z.enum(['builder', 'reviewer']),
    version: z.literal(1),
  }),
  entries: z
    .array(journalEntrySchema)
    .min(1)
    .max(128)
    .refine((entries) => new Set(entries.map(({ eventId }) => eventId)).size === entries.length),
});

export type JournalEntry = z.infer<typeof journalEntrySchema>;

export type JournalBatchInput = Omit<z.infer<typeof journalBatchSchema>, 'entries'> & {
  entries: readonly JournalEntry[];
};

export type ParsedJournalBatch = JournalBatchInput & { actorId: string };

export function parseJournalBatch(input: unknown, boundPrincipalId: string): ParsedJournalBatch {
  try {
    const batch = journalBatchSchema.parse(input);
    const actorId = identifierSchema.parse(boundPrincipalId);
    return { ...batch, actorId };
  } catch {
    throw new Error('invalid_event');
  }
}

function canonicalEntry(entry: JournalEntry): JournalEntry {
  const identity = {
    eventId: entry.eventId,
    turnId: entry.turnId,
    idempotencyKey: entry.idempotencyKey,
  };
  switch (entry.kind) {
    case 'text.range': {
      const { startByte, text } = entry.payload;
      return { ...identity, kind: entry.kind, payload: { startByte, text } };
    }
    case 'checklist.changed': {
      const { itemId, expectedRevision, resultingRevision, checked } = entry.payload;
      return {
        ...identity,
        kind: entry.kind,
        payload: { itemId, expectedRevision, resultingRevision, checked },
      };
    }
    case 'attachment.added': {
      const { ref, caretOffset, ordinal } = entry.payload;
      return {
        ...identity,
        kind: entry.kind,
        payload: { ref: { id: ref.id, kind: ref.kind }, caretOffset, ordinal },
      };
    }
  }
}

export async function digestJournalBatch(batch: ParsedJournalBatch): Promise<string> {
  const canonicalJson = JSON.stringify({
    threadId: batch.threadId,
    preset: { id: batch.preset.id, version: batch.preset.version },
    entries: batch.entries.map(canonicalEntry),
    actorId: batch.actorId,
  });
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalJson));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
