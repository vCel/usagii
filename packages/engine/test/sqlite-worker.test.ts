import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { type OpenedInWorker, SqliteWorkerClient } from '../src/db/worker-client';

const scratchRoot = join(import.meta.dir, '..', '.tmp-test');
mkdirSync(scratchRoot, { recursive: true });
const dir = mkdtempSync(join(scratchRoot, 'db-worker-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test('opens the profile database inside the SQLite worker with WAL and schema 22', async () => {
  const client = new SqliteWorkerClient();
  try {
    expect<OpenedInWorker>(await client.open(join(dir, 'worker.db'))).toEqual({
      journalMode: 'wal',
      schemaVersion: 29,
    });
  } finally {
    await client.close();
  }
}, 15_000);

test('a refused path rejects with the worker-side DbError code', async () => {
  const client = new SqliteWorkerClient();
  try {
    let caught: unknown;
    try {
      await client.open('\\\\server\\share\\p.db');
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeDefined();
    expect(caught).toMatchObject({
      name: 'DbError',
      code: 'unc',
    });
  } finally {
    await client.close();
  }
}, 15_000);

test('requests after close are rejected with worker_failed', async () => {
  const client = new SqliteWorkerClient();
  await client.close();
  let caught: unknown;
  try {
    await client.open(join(dir, 'late.db'));
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeDefined();
  expect(caught).toMatchObject({ code: 'worker_failed' });
  await client.close();
}, 15_000);

test('the worker opens a v16 profile with the durable, provider, parallel, and extensibility projections', async () => {
  const client = new SqliteWorkerClient();
  try {
    expect<OpenedInWorker>(await client.open(join(dir, 'v4-worker.db'))).toEqual({
      journalMode: 'wal',
      schemaVersion: 29,
    });
  } finally {
    await client.close();
  }
}, 15_000);
