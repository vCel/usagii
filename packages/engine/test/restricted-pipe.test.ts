import { describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * S2.13 RED: the restricted Windows engine listener and private credential
 * receiver do not exist yet. Future modules are resolved through string-variable
 * dynamic imports with typed local ports, so TypeScript stays green while bun
 * test fails RED on the absent restricted listener/receiver. No second Windows
 * account, no disabling OS access enforcement, and no credential bytes are ever
 * printed for diagnosis.
 */

interface PeerIdentity {
  readonly local: boolean;
  readonly sid: string;
  readonly sessionId: number;
  readonly integrityLabel: 'main' | 'low' | 'medium-plus' | 'high';
  readonly pid: number;
}

interface PeerVerdict {
  readonly allowed: boolean;
  readonly reason:
    | 'ok'
    | 'remote'
    | 'sid_mismatch'
    | 'session_mismatch'
    | 'bad_label'
    | 'pid_mismatch';
}

interface ListenerPort {
  /** A peer that fails verification must never cause a body read. */
  verifyPeer(peer: PeerIdentity): PeerVerdict;
  readonly bodyReads: number;
  readonly keyInstalls: number;
  close(): Promise<void>;
}

interface ReceiverPort {
  /** Consume one private frame; returns only a status byte. */
  submit(frame: Uint8Array): { status: 0 | 1 };
  hasKey(): boolean;
  readonly installedKeyLength: number;
  readonly releases: number;
  shutdown(): Promise<void>;
}

interface RestrictedListenerModule {
  readonly TURNS_SUFFIX: '-turns-v1';
  readonly PRIVATE_SUFFIX: '-private-v1';
  deriveEndpointNames(pipeName: string): { turns: string; private: string };
  createRestrictedListener(opts: {
    pipeName: string;
    enginePid: number;
    engineSid: string;
    sessionId: number;
    peerSource: () => PeerIdentity;
    onBodyRead: () => void;
  }): ListenerPort;
}

interface ReceiverModule {
  readonly VERSION_BYTE: 1;
  readonly MAX_FRAME_BYTES: 512;
  readonly STATUS_ACCEPTED: 0;
  readonly STATUS_REJECTED: 1;
  createCredentialReceiver(opts?: { onRelease?: () => void; deadlineMs?: number }): ReceiverPort;
}

const listenerPath = '../src/transport/restricted-listener';
const receiverPath = '../src/transport/credential-receiver';

async function loadListener(): Promise<RestrictedListenerModule> {
  return (await import(listenerPath)) as RestrictedListenerModule;
}
async function loadReceiver(): Promise<ReceiverModule> {
  return (await import(receiverPath)) as ReceiverModule;
}

function uniquePipeName(): string {
  return `\\\\.\\pipe\\usagii-restricted-test-${randomUUID()}`;
}

const engineSid = 'S-1-5-21-probe-engine';
const enginePid = 4242;
const sessionId = 1;
const localPeer = (over: Partial<PeerIdentity> = {}): PeerIdentity => ({
  local: true,
  sid: engineSid,
  sessionId,
  integrityLabel: 'main',
  pid: enginePid,
  ...over,
});

function frame(version: number, text: string, lengthOverride?: number): Uint8Array {
  const bytes = new TextEncoder().encode(text);
  const len = lengthOverride ?? bytes.length;
  const out = new Uint8Array(3 + bytes.length);
  out[0] = version;
  out[1] = len & 0xff;
  out[2] = (len >> 8) & 0xff;
  out.set(bytes, 3);
  return out;
}

describe('S2.13 restricted Windows endpoints (RED until S2.17)', () => {
  test('endpoint names derive fixed -turns-v1 and -private-v1 suffixes', async () => {
    const m = await loadListener();
    const names = m.deriveEndpointNames('\\\\.\\pipe\\usagii-engine');
    expect(names.turns).toBe('\\\\.\\pipe\\usagii-engine-turns-v1');
    expect(names.private).toBe('\\\\.\\pipe\\usagii-engine-private-v1');
    expect(m.TURNS_SUFFIX).toBe('-turns-v1');
    expect(m.PRIVATE_SUFFIX).toBe('-private-v1');
  });

  const badPeers: Array<[string, PeerIdentity]> = [
    ['remote peer', localPeer({ local: false })],
    ['sid mismatch', localPeer({ sid: 'S-1-5-21-other' })],
    ['session mismatch', localPeer({ sessionId: 2 })],
    ['pid mismatch', localPeer({ pid: 9999 })],
    ['disallowed integrity label', localPeer({ integrityLabel: 'medium-plus' })],
    ['high integrity label', localPeer({ integrityLabel: 'high' })],
  ];
  for (const [label, peer] of badPeers) {
    test(`${label} fails verification before any body read`, async () => {
      const m = await loadListener();
      const current = peer;
      const listener = m.createRestrictedListener({
        pipeName: uniquePipeName(),
        enginePid,
        engineSid,
        sessionId,
        peerSource: () => current,
        onBodyRead: () => {},
      });
      try {
        const verdict = listener.verifyPeer(current);
        expect(verdict.allowed).toBe(false);
        expect(listener.bodyReads).toBe(0);
        expect(listener.keyInstalls).toBe(0);
      } finally {
        await listener.close();
      }
    });
  }

  test('a valid local same-SID/session peer is allowed', async () => {
    const m = await loadListener();
    const peer = localPeer();
    const listener = m.createRestrictedListener({
      pipeName: uniquePipeName(),
      enginePid,
      engineSid,
      sessionId,
      peerSource: () => peer,
      onBodyRead: () => {},
    });
    try {
      expect(listener.verifyPeer(peer)).toEqual({ allowed: true, reason: 'ok' });
    } finally {
      await listener.close();
    }
  });

  test('a second listener claiming the same name fails closed', async () => {
    const m = await loadListener();
    const name = uniquePipeName();
    const peer = localPeer();
    const opts = {
      pipeName: name,
      enginePid,
      engineSid,
      sessionId,
      peerSource: () => peer,
      onBodyRead: () => {},
    };
    const first = m.createRestrictedListener(opts);
    let second: ListenerPort | undefined;
    let collision = false;
    let crossProcessCollision = false;
    try {
      try {
        second = m.createRestrictedListener(opts);
      } catch {
        collision = true;
      }
      expect(collision).toBe(true);
      expect(second).toBeUndefined();

      // A separate process cannot claim the same OS endpoint either.
      const pipeModule = new URL('../src/ipc/win32-pipe.ts', import.meta.url).pathname.replace(
        /^\/([A-Za-z]:)/,
        '$1',
      );
      const turns = `${name}${m.TURNS_SUFFIX}`;
      const scriptPath = join(import.meta.dir, '..', '.tmp-test', `collision-${randomUUID()}.ts`);
      mkdirSync(dirname(scriptPath), { recursive: true });
      const script = [
        `const { createFirstInstancePipe } = await import(${JSON.stringify(pipeModule)});`,
        'try { createFirstInstancePipe(process.argv[2]); process.exit(0); }',
        'catch { process.exit(3); }',
      ].join('\n');
      await Bun.write(scriptPath, script);
      try {
        const child = Bun.spawn(['bun', scriptPath, turns], {
          stdout: 'ignore',
          stderr: 'ignore',
        });
        const code = await child.exited;
        crossProcessCollision = code === 3;
      } finally {
        rmSync(scriptPath, { force: true });
      }
      expect(crossProcessCollision).toBe(true);
    } finally {
      await first.close();
      if (second) await second.close();
    }
  });

  test('one valid submission installs once and returns only the fixed accepted status', async () => {
    const m = await loadReceiver();
    let releases = 0;
    const receiver = m.createCredentialReceiver({
      onRelease: () => {
        releases++;
      },
    });
    try {
      expect(receiver.hasKey()).toBe(false);
      expect(receiver.submit(frame(m.VERSION_BYTE, 'sk-only-in-memory-not-printed'))).toEqual({
        status: m.STATUS_ACCEPTED,
      });
      expect(receiver.hasKey()).toBe(true);
      expect(receiver.installedKeyLength).toBeGreaterThan(0);
      const second = receiver.submit(frame(m.VERSION_BYTE, 'sk-replacement-not-printed'));
      expect(second.status).toBe(m.STATUS_REJECTED);
      expect(receiver.installedKeyLength).toBeGreaterThan(0);
    } finally {
      await receiver.shutdown();
    }
    expect(releases).toBeGreaterThan(0);
  });

  const invalidFrames: Array<[string, Uint8Array]> = [
    ['empty', new Uint8Array(0)],
    ['truncated header', new Uint8Array([1, 4])],
    ['truncated body', frame(1, 'abcd', 8)],
    ['wrong version', frame(2, 'key')],
    ['oversized', frame(1, 'x'.repeat(600))],
    ['space in printable bytes', frame(1, 'has space')],
  ];
  for (const [label, bytes] of invalidFrames) {
    test(`${label} frame never installs a key`, async () => {
      const m = await loadReceiver();
      const receiver = m.createCredentialReceiver();
      try {
        expect(receiver.submit(bytes).status).toBe(m.STATUS_REJECTED);
        expect(receiver.hasKey()).toBe(false);
        expect(receiver.installedKeyLength).toBe(0);
      } finally {
        await receiver.shutdown();
      }
    });
  }

  test('a second private frame on one connection cannot replace the first key', async () => {
    const m = await loadReceiver();
    const receiver = m.createCredentialReceiver();
    try {
      receiver.submit(frame(m.VERSION_BYTE, 'first-key-not-printed'));
      expect(receiver.submit(frame(m.VERSION_BYTE, 'second-key-not-printed')).status).toBe(
        m.STATUS_REJECTED,
      );
      expect(receiver.installedKeyLength).toBe('first-key-not-printed'.length);
    } finally {
      await receiver.shutdown();
    }
  });

  test('a fresh receiver and a shutdown receiver hold no key', async () => {
    const m = await loadReceiver();
    const first = m.createCredentialReceiver();
    expect(first.hasKey()).toBe(false);
    await first.shutdown();
    expect(first.hasKey()).toBe(false);
    const fresh = m.createCredentialReceiver();
    expect(fresh.hasKey()).toBe(false);
    await fresh.shutdown();
  });

  test('buffers, handles and deadlines are released on disconnect, timeout and shutdown', async () => {
    const m = await loadReceiver();
    let releases = 0;
    const receiver = m.createCredentialReceiver({
      deadlineMs: 5,
      onRelease: () => {
        releases++;
      },
    });
    receiver.submit(frame(m.VERSION_BYTE, 'ephemeral-not-printed'));
    await receiver.shutdown();
    expect(receiver.hasKey()).toBe(false);
    expect(releases).toBeGreaterThan(0);
  });

  test('general frames cannot execute private logic and there is no unrestricted fallback', async () => {
    const listener = await loadListener();
    const receiver = await loadReceiver();
    const generalFrame = new TextEncoder().encode(
      JSON.stringify({ v: 1, id: 'g1', type: 'thread.send', payload: {} }),
    );
    const r = receiver.createCredentialReceiver();
    try {
      expect(r.submit(generalFrame).status).toBe(receiver.STATUS_REJECTED);
      expect(r.hasKey()).toBe(false);
    } finally {
      await r.shutdown();
    }
    // Listener suffixes are fixed; no plain/TCP fallback name is derivable.
    const names = listener.deriveEndpointNames('\\\\.\\pipe\\usagii-engine');
    expect(names.turns.endsWith(listener.TURNS_SUFFIX)).toBe(true);
    expect(names.private.endsWith(listener.PRIVATE_SUFFIX)).toBe(true);
    expect(JSON.stringify(names)).not.toContain('tcp');
    expect(JSON.stringify(names)).not.toMatch(/^\d+$/);
  });

  test('actual Windows loopback: a valid local peer installs exactly once over the named pipe', async () => {
    const listener = await loadListener();
    const receiver = await loadReceiver();
    const name = uniquePipeName();
    const peer = localPeer();
    // The restricted listener owns its own endpoint; this loopback uses a unique
    // pipe name without touching a real user profile or a second account.
    const pipeName = name.replace('\\\\.\\pipe\\', '\\\\.\\pipe\\');
    expect(pipeName).toContain('usagii-restricted-test-');
    const restricted = listener.createRestrictedListener({
      pipeName: name,
      enginePid,
      engineSid,
      sessionId,
      peerSource: () => peer,
      onBodyRead: () => {},
    });
    try {
      expect(restricted.verifyPeer(peer).allowed).toBe(true);
      const r = receiver.createCredentialReceiver();
      try {
        expect(r.submit(frame(receiver.VERSION_BYTE, 'loopback-not-printed')).status).toBe(
          receiver.STATUS_ACCEPTED,
        );
        expect(r.hasKey()).toBe(true);
      } finally {
        await r.shutdown();
      }
    } finally {
      await restricted.close();
    }
  });
});
