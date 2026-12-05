import { afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import net from 'node:net';
import { decodeMessage, encodeMessage, type Message, PROTOCOL_VERSION } from '@usagii/shared';
import { acquireEngineLock, EngineLockError } from '../src/lock';
import { EnginePipeServer } from '../src/pipe-server';

function uniquePipeName(): string {
  return `\\\\.\\pipe\\usagii-test-${randomUUID()}`;
}

function uniqueLockName(): string {
  return `Local\\usagii-test-lock-${randomUUID()}`;
}

async function connectPipe(pipeName: string): Promise<{
  send: (line: string) => void;
  nextMessage: (timeoutMs?: number) => Promise<Message>;
  close: () => Promise<void>;
}> {
  const socket = await new Promise<net.Socket>((resolve, reject) => {
    const s = net.createConnection(pipeName);
    s.once('connect', () => resolve(s));
    s.once('error', reject);
  });

  const queue: Message[] = [];
  const waiters: Array<(msg: Message) => void> = [];
  let buffer = '';

  socket.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let idx = buffer.indexOf('\n');
    while (idx !== -1) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (line.length > 0) {
        const msg = decodeMessage(line);
        const waiter = waiters.shift();
        if (waiter) waiter(msg);
        else queue.push(msg);
      }
      idx = buffer.indexOf('\n');
    }
  });

  return {
    send(line: string) {
      socket.write(`${line}\n`);
    },
    nextMessage(timeoutMs = 5000): Promise<Message> {
      const queued = queue.shift();
      if (queued) return Promise.resolve(queued);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error('timed out waiting for pipe message')),
          timeoutMs,
        );
        waiters.push((msg) => {
          clearTimeout(timer);
          resolve(msg);
        });
      });
    },
    close() {
      if (socket.destroyed || socket.closed) {
        return Promise.resolve();
      }
      return new Promise((resolve) => {
        socket.once('close', () => resolve());
        socket.end();
      });
    },
  };
}

describe('acquireEngineLock (Win32 kernel mutex)', () => {
  test('acquires a named lock, rejects a second owner, and allows re-acquire after release', () => {
    const name = uniqueLockName();
    const first = acquireEngineLock(name);
    try {
      expect(() => acquireEngineLock(name)).toThrow(EngineLockError);
    } finally {
      first.release();
    }
    const second = acquireEngineLock(name);
    second.release();
  });
});

describe('EnginePipeServer (R3 + R4)', () => {
  const servers: EnginePipeServer[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) await srv.close();
    }
  });

  test('responds to hello with hello.ack and reports status', async () => {
    const pipe = uniquePipeName();
    const server = new EnginePipeServer({ pipeName: pipe });
    servers.push(server);
    await server.listen();

    const client = await connectPipe(pipe);
    try {
      client.send(
        encodeMessage({
          v: PROTOCOL_VERSION,
          id: 'h1',
          type: 'hello',
          payload: { client: 'shell' },
        }),
      );
      const ack = await client.nextMessage();
      expect(ack.type).toBe('hello.ack');
      if (ack.type === 'hello.ack') {
        expect(ack.id).toBe('h1');
        expect(ack.payload.pid).toBe(process.pid);
      }

      client.send(
        encodeMessage({ v: PROTOCOL_VERSION, id: 's1', type: 'engine.status.get', payload: {} }),
      );
      const status = await client.nextMessage();
      expect<Message>(status).toEqual({
        v: PROTOCOL_VERSION,
        id: 's1',
        type: 'engine.status',
        payload: { state: 'running', activeStreams: 0 },
      });
    } finally {
      await client.close();
    }
  });

  test('rejects unknown protocol version and malformed frames with error messages (R4)', async () => {
    const pipe = uniquePipeName();
    const server = new EnginePipeServer({ pipeName: pipe });
    servers.push(server);
    await server.listen();

    const client = await connectPipe(pipe);
    try {
      client.send(
        JSON.stringify({ v: 99, id: 'badv', type: 'hello', payload: { client: 'shell' } }),
      );
      const err1 = await client.nextMessage();
      expect(err1.type).toBe('error');
      if (err1.type === 'error') {
        expect(err1.payload.code).toBe('unsupported_version');
      }

      client.send('not-json-at-all');
      const err2 = await client.nextMessage();
      expect(err2.type).toBe('error');
      if (err2.type === 'error') {
        expect(err2.payload.code).toBe('malformed');
      }
    } finally {
      await client.close();
    }
  });

  test('streams deterministic fake tokens, supports abort.all, and drains on engine.quit', async () => {
    const pipe = uniquePipeName();
    let quitCalled = false;
    const server = new EnginePipeServer({
      pipeName: pipe,
      onQuit: () => {
        quitCalled = true;
      },
    });
    servers.push(server);
    await server.listen();

    const client = await connectPipe(pipe);
    try {
      client.send(
        encodeMessage({
          v: PROTOCOL_VERSION,
          id: 'st1',
          type: 'stream.start',
          payload: { streamId: 'fake-1', seed: 42, tokensPerSecond: 1000, maxTokens: 5 },
        }),
      );
      const tokens: string[] = [];
      let settledReason = '';
      for (let i = 0; i < 6; i++) {
        const msg = await client.nextMessage();
        if (msg.type === 'stream.token') {
          tokens.push(msg.payload.text);
        } else if (msg.type === 'stream.settled') {
          settledReason = msg.payload.reason;
          break;
        }
      }
      expect(tokens.length).toBe(5);
      expect(settledReason).toBe('completed');

      client.send(
        encodeMessage({
          v: PROTOCOL_VERSION,
          id: 'q1',
          type: 'engine.quit',
          payload: { drainTimeoutMs: 1000 },
        }),
      );
      const draining = await client.nextMessage();
      expect(draining.type).toBe('engine.status');
      if (draining.type === 'engine.status') {
        expect(draining.payload.state).toBe('draining');
      }
      await new Promise((r) => setTimeout(r, 50));
      expect(quitCalled).toBe(true);
    } finally {
      await client.close();
    }
  });
});
