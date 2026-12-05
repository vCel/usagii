import { expect, test } from 'bun:test';

interface SpikeReply {
  ok: boolean;
  version?: string;
  ftsHits?: number;
  message?: string;
}

test('bun:sqlite with FTS5 runs inside a Bun Worker', async () => {
  const worker = new Worker(new URL('./fixtures/sqlite-spike.worker.ts', import.meta.url));
  try {
    const reply = await new Promise<SpikeReply>((resolve, reject) => {
      worker.onmessage = (event: MessageEvent<SpikeReply>) => resolve(event.data);
      worker.onerror = (event) => reject(new Error(event.message));
      worker.postMessage('go');
    });
    expect<SpikeReply>(reply).toMatchObject({ ok: true, ftsHits: 1 });
    expect(reply.version).toMatch(/^3\.\d+\.\d+/);
  } finally {
    worker.terminate();
  }
}, 15_000);
