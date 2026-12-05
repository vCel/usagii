import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { type OpenedInWorker, SqliteWorkerClient } from '../src/db/worker-client';

type JournalEntry = {
  eventId: string;
  turnId: string;
  idempotencyKey: string;
} & (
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
);

interface JournalBatchInput {
  commandId: string;
  threadId: string;
  preset: { id: 'builder' | 'reviewer'; version: 1 };
  entries: readonly JournalEntry[];
}

interface JournalReceipt {
  firstSeq: string;
  lastSeq: string;
}

interface JournalRow {
  seq: string;
  eventId: string;
  payload: JournalEntry['payload'];
}

interface JournalWorkerPort {
  open(path: string): Promise<OpenedInWorker>;
  close(): Promise<void>;
  appendBatch(input: JournalBatchInput, boundPrincipalId: string): Promise<JournalReceipt>;
  readPage(threadId: string, afterSeq: string, limit: number): Promise<JournalRow[]>;
}

const scratchRoot = join(import.meta.dir, '..', '.tmp-test');
mkdirSync(scratchRoot, { recursive: true });
const dir = mkdtempSync(join(scratchRoot, 'journal-worker-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const principalId = 'journal-worker-principal';
const batch: JournalBatchInput = {
  commandId: 'worker-command',
  threadId: 'worker-thread',
  preset: { id: 'builder', version: 1 },
  entries: [
    {
      eventId: 'worker-text',
      turnId: 'worker-turn',
      idempotencyKey: 'worker-text-key',
      kind: 'text.range',
      payload: { startByte: 0, text: 'Hello, 世界' },
    },
    {
      eventId: 'worker-toggle',
      turnId: 'worker-turn',
      idempotencyKey: 'worker-toggle-key',
      kind: 'checklist.changed',
      payload: { itemId: 'item', expectedRevision: 0, resultingRevision: 1, checked: true },
    },
  ],
};

function asJournalWorker(client: SqliteWorkerClient): JournalWorkerPort {
  const candidate = client as unknown as Partial<JournalWorkerPort>;
  if (typeof candidate.appendBatch !== 'function' || typeof candidate.readPage !== 'function') {
    throw new Error('SqliteWorkerClient is missing journal methods (appendBatch, readPage)');
  }
  return candidate as JournalWorkerPort;
}

async function withWorkerClient<T>(fn: (worker: JournalWorkerPort) => Promise<T>): Promise<T> {
  const client = new SqliteWorkerClient();
  try {
    return await fn(asJournalWorker(client));
  } finally {
    await client.close();
  }
}

// Bun 1.4.0 can stall the next Worker reply when using async rejection matchers.
async function expectWorkerRejection(
  request: Promise<unknown>,
  code: 'journal_conflict' | 'worker_failed',
): Promise<void> {
  let caught: unknown;
  try {
    await request;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeDefined();
  expect(caught).toMatchObject({ code });
}

describe('SqliteWorkerClient journal operations', () => {
  test('serializes an append, its duplicate, and a read with ordered visibility', async () => {
    await withWorkerClient(async (worker) => {
      await worker.open(join(dir, 'queued.db'));
      const order: string[] = [];
      const append = worker.appendBatch(batch, principalId).then((receipt) => {
        order.push('append');
        return receipt;
      });
      const duplicate = worker.appendBatch(batch, principalId).then((receipt) => {
        order.push('duplicate');
        return receipt;
      });
      const read = worker.readPage(batch.threadId, '0', 8).then((rows) => {
        order.push('read');
        return rows;
      });

      const [receipt, repeatedReceipt, rows] = await Promise.all([append, duplicate, read]);

      expect(order).toEqual(['append', 'duplicate', 'read']);
      expect(repeatedReceipt).toEqual(receipt);
      expect(rows.map(({ eventId, payload }: JournalRow) => ({ eventId, payload }))).toEqual(
        batch.entries.map(({ eventId, payload }: JournalEntry) => ({ eventId, payload })),
      );
      const seqs = rows.map(({ seq }) => seq);
      for (const seq of seqs) {
        expect(typeof seq).toBe('string');
        expect(seq).toMatch(/^[1-9][0-9]*$/);
      }
      expect(BigInt(seqs[1] ?? '0')).toBeGreaterThan(BigInt(seqs[0] ?? '0'));
      expect(receipt).toMatchObject({ firstSeq: seqs[0], lastSeq: seqs[1] });
    });
  }, 15_000);

  test('rejects a conflicting command and keeps serving reads', async () => {
    await withWorkerClient(async (worker) => {
      await worker.open(join(dir, 'conflict.db'));
      await worker.appendBatch(batch, principalId);
      const original = await worker.readPage(batch.threadId, '0', 8);

      await expectWorkerRejection(
        worker.appendBatch({ ...batch, preset: { id: 'reviewer', version: 1 } }, principalId),
        'journal_conflict',
      );

      expect(await worker.readPage(batch.threadId, '0', 8)).toEqual(original);
    });
  }, 15_000);

  test('rejects journal operations before open and after close', async () => {
    await withWorkerClient(async (worker) => {
      await expectWorkerRejection(worker.appendBatch(batch, principalId), 'worker_failed');
      await expectWorkerRejection(worker.readPage(batch.threadId, '0', 8), 'worker_failed');

      await worker.open(join(dir, 'lifecycle.db'));
      await worker.close();

      await expectWorkerRejection(worker.appendBatch(batch, principalId), 'worker_failed');
      await expectWorkerRejection(worker.readPage(batch.threadId, '0', 8), 'worker_failed');
    });
  }, 15_000);

  test('isolates switched profiles and preserves rows and receipts in a fresh worker', async () => {
    const profileA = join(dir, 'profile-a.db');
    const profileB = join(dir, 'profile-b.db');
    const { rows, receipt } = await withWorkerClient(async (worker) => {
      await worker.open(profileA);
      const receipt = await worker.appendBatch(batch, principalId);
      const rows = await worker.readPage(batch.threadId, '0', 8);
      expect(rows).toHaveLength(batch.entries.length);

      const switchProfile = worker.open(profileB);
      const readB = worker.readPage(batch.threadId, '0', 8);
      const [, rowsB] = await Promise.all([switchProfile, readB]);
      expect(rowsB).toEqual([]);
      return { rows, receipt };
    });

    await withWorkerClient(async (worker) => {
      await worker.open(profileA);
      expect(await worker.readPage(batch.threadId, '0', 8)).toEqual(rows);
      expect(await worker.appendBatch(batch, principalId)).toEqual(receipt);
    });
  }, 15_000);
});
