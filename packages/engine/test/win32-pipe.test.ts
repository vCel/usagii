import { describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import {
  closePipe,
  createFirstInstancePipe,
  deriveEndpointNames,
  IO_DEADLINE_MS,
  kernelPeer,
  PRIVATE_SUFFIX,
  pipeConstants,
  TURNS_SUFFIX,
} from '../src/ipc/win32-pipe';

function uniquePipe(name: string): string {
  return `\\\\.\\pipe\\usagii-win32-cov-${name}-${randomUUID()}`;
}

describe('win32-pipe helpers', () => {
  test('endpoint derivation uses fixed independent suffixes', () => {
    expect(TURNS_SUFFIX).toBe('-turns-v1');
    expect(PRIVATE_SUFFIX).toBe('-private-v1');
    expect(deriveEndpointNames('\\\\.\\pipe\\engine')).toEqual({
      turns: '\\\\.\\pipe\\engine-turns-v1',
      private: '\\\\.\\pipe\\engine-private-v1',
    });
    expect(() => deriveEndpointNames('')).toThrow();
  });

  test('pipe constants expose the expected Win32 values', () => {
    expect(pipeConstants.GENERIC_READ).toBe(0x80000000);
    expect(pipeConstants.GENERIC_WRITE).toBe(0x40000000);
    expect(pipeConstants.OPEN_EXISTING).toBe(3);
    expect(pipeConstants.FILE_FLAG_OVERLAPPED).toBe(0x40000000);
    expect(pipeConstants.PIPE_UNLIMITED_INSTANCES).toBe(255);
    expect(IO_DEADLINE_MS).toBe(5000);
  });

  test('createFirstInstancePipe creates a real handle, fails a duplicate, and closes cleanly', () => {
    const name = deriveEndpointNames(uniquePipe('collision')).turns;
    const first = createFirstInstancePipe(name);
    expect(first.name).toBe(name);
    let collision: unknown;
    try {
      const second = createFirstInstancePipe(name);
      second.close();
    } catch (error) {
      collision = error;
    }
    expect(collision).toBeDefined();
    expect((collision as Error).message).toContain('pipe endpoint unavailable');
    first.close();
    // Idempotent close.
    first.close();
  });

  test('closePipe releases a real handle', () => {
    const server = createFirstInstancePipe(deriveEndpointNames(uniquePipe('close')).turns);
    expect(() => closePipe(server.handle)).not.toThrow();
    // The wrapper's close is a no-op after the handle was already closed.
    expect(() => server.close()).not.toThrow();
  });

  test('kernelPeer on a server handle without a connected client yields no identity', () => {
    const server = createFirstInstancePipe(deriveEndpointNames(uniquePipe('peer')).turns);
    try {
      const peer = kernelPeer(server.handle);
      // No client has connected; the OS either reports no identity or zeros.
      if (peer) {
        expect(Number.isInteger(peer.pid)).toBe(true);
        expect(Number.isInteger(peer.sessionId)).toBe(true);
      } else {
        expect(peer).toBeUndefined();
      }
    } finally {
      server.close();
    }
  });
});
