import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import net from 'node:net';
import { AHP_MAX_INBOUND_FRAME_CHARS, AhpHost } from '../../src/ahp/host';
import { SequenceLedger } from '../../src/ahp/ledger';
import { AHP_PIPE_SUFFIX, AhpPipeTransport } from '../../src/ahp/pipe-transport';
import { runMigrations } from '../../src/db/migrations';
import { MIGRATIONS } from '../../src/db/migrations/index';

const T1 = '11111111-1111-4111-8111-111111111111';
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function setup() {
  const db = new Database(':memory:', { strict: true });
  runMigrations(db, MIGRATIONS);
  const host = new AhpHost(new SequenceLedger(db, 'pipe-test'), {
    handle: () => ({ status: 'ok', events: [] }),
  });
  const transport = new AhpPipeTransport({
    pipeName: `\\\\.\\pipe\\usagii-ahp-transport-${randomUUID()}${AHP_PIPE_SUFFIX}`,
    host,
  });
  await transport.listen();
  cleanups.push(() => db.close());
  cleanups.push(() => host.dispose());
  cleanups.push(() => transport.close());
  return { host, transport };
}

function connect(path: string) {
  return new Promise<{ socket: net.Socket; lines: string[]; closed: Promise<void> }>(
    (resolve, reject) => {
      const lines: string[] = [];
      let buffer = '';
      const socket = net.connect(path, () => resolve({ socket, lines, closed }));
      const closed = new Promise<void>((done) => socket.once('close', () => done()));
      socket.setEncoding('utf8');
      socket.on('data', (chunk: string) => {
        buffer += chunk;
        let i = buffer.indexOf('\n');
        while (i !== -1) {
          lines.push(buffer.slice(0, i));
          buffer = buffer.slice(i + 1);
          i = buffer.indexOf('\n');
        }
      });
      socket.once('error', reject);
      cleanups.push(() => socket.destroy());
    },
  );
}

const waitFor = async (check: () => boolean, ms = 2000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await Bun.sleep(5);
  }
};

describe('AhpPipeTransport', () => {
  test('frames split mid-character and across writes are reassembled; CRLF is tolerated', async () => {
    const { transport } = await setup();
    const client = await connect(transport.pipeName);
    const hello = Buffer.from(
      `${JSON.stringify({ clientType: 'bot', clientId: 'bot-é✓' })}\r\n`,
      'utf8',
    );
    const cut = hello.indexOf(Buffer.from('✓', 'utf8')) + 1; // inside the 3-byte character
    client.socket.write(hello.subarray(0, cut));
    await Bun.sleep(20);
    client.socket.write(hello.subarray(cut));
    await waitFor(() => client.lines.length === 1);
    expect(JSON.parse(client.lines[0] as string)).toMatchObject({ needsFullReload: false });
  });

  test('a partial frame over the size limit closes the connection', async () => {
    const { transport } = await setup();
    const client = await connect(transport.pipeName);
    client.socket.write('x'.repeat(AHP_MAX_INBOUND_FRAME_CHARS + 10));
    await client.closed;
    expect(client.socket.destroyed).toBe(true);
  });

  test('broadcasts reach handshaken clients as one NDJSON line per batch; close drops everyone', async () => {
    const { host, transport } = await setup();
    const client = await connect(transport.pipeName);
    client.socket.write(`${JSON.stringify({ clientType: 'bot', clientId: 'b' })}\n`);
    await waitFor(() => client.lines.length === 1);
    host.broadcast([{ threadId: T1, payload: { kind: 'turn.status', status: 'started' } }], {
      urgent: true,
    });
    await waitFor(() => client.lines.length === 2);
    expect(JSON.parse(client.lines[1] as string)).toEqual([
      {
        serverSeq: '1',
        threadId: T1,
        timestamp: expect.any(Number),
        payload: { kind: 'turn.status', status: 'started' },
      },
    ]);
    await transport.close();
    await client.closed;
  });
});
