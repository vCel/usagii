import { afterEach, describe, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { AcpJsonRpcPeer } from '../src/acp/transport/json-rpc-peer';
import {
  attachProcessTreeGuard,
  buildSafeChildEnv,
  killAndReapProcess,
} from '../src/acp/transport/process-tree';

const PEER_SCRIPT = resolve(import.meta.dir, 'fixtures/mock-acp-peer.ts');
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Real-process ACP transport cases (spawn a Bun peer + grandchild; the kill case asserts a 250 ms p95 SLA).
// Kept out of the parallel default suite so worker contention cannot skew the timing.
describe('ACP JSON-RPC transport with a real peer process (integration)', () => {
  test('handles fragmented multi-byte UTF-8 notifications, out-of-order replies, and malformed lines', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-acp-frag-'));
    tempDirs.push(dir);
    const proc = spawn(process.execPath, ['run', PEER_SCRIPT], {
      cwd: dir,
      env: { ...buildSafeChildEnv(process.env, []), MOCK_ACP_MODE: 'fragments' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const notifications: Array<{ method: string; params: unknown }> = [];
    const peer = new AcpJsonRpcPeer(proc.stdout, proc.stdin, {
      onNotification: (method, params) => notifications.push({ method, params }),
    });

    try {
      const init = await peer.request<{ protocolVersion: number }>('initialize', {
        protocolVersion: 1,
      });
      expect(init.protocolVersion).toBe(1);
      const sess = await peer.request<{ sessionId: string }>('session/new', { cwd: dir });
      expect(sess.sessionId).toBe('mock-acp-sess-1');

      const promptRes = await peer.request<{ stopReason: string }>('session/prompt', {
        sessionId: sess.sessionId,
        prompt: 'TRIGGER_FRAGMENTS',
      });
      expect(promptRes.stopReason).toBe('end_turn');
      expect(notifications.length).toBe(2);
      expect(JSON.stringify(notifications)).toContain('世界🌊');
    } finally {
      peer.close();
      await killAndReapProcess(proc);
    }
  });

  test('kills ACP subprocess and grandchild tree within <250ms p95 abort SLA', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-acp-kill-'));
    tempDirs.push(dir);
    const durationsMs: number[] = [];

    for (let i = 0; i < 4; i++) {
      const childPidFile = join(dir, `child-${i}.pid`);
      const proc = spawn(process.execPath, ['run', PEER_SCRIPT], {
        cwd: dir,
        env: {
          ...buildSafeChildEnv(process.env, []),
          MOCK_ACP_MODE: 'spawn_hang',
          MOCK_ACP_CHILD_PID_FILE: childPidFile,
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const job = proc.pid ? attachProcessTreeGuard(proc.pid) : null;
      const notes: unknown[] = [];
      const peer = new AcpJsonRpcPeer(proc.stdout, proc.stdin, {
        onNotification: (_m, p) => notes.push(p),
      });

      try {
        await peer.request('initialize', { protocolVersion: 1 });
        await peer.request('session/new', { cwd: dir });
        const pendingPrompt = peer
          .request('session/prompt', {
            sessionId: 'mock-acp-sess-1',
            prompt: 'TRIGGER_SPAWN_HANG',
          })
          .catch(() => undefined);
        // Wait for mock peer notification indicating grandchild spawned.
        for (let t = 0; t < 80 && (notes.length === 0 || !existsSync(childPidFile)); t++) {
          await new Promise((r) => setTimeout(r, 15));
        }
        const grandchildPid = Number(readFileSync(childPidFile, 'utf8').trim());
        expect(grandchildPid).toBeGreaterThan(0);

        const start = performance.now();
        peer.close();
        await killAndReapProcess(proc, { job });
        durationsMs.push(performance.now() - start);

        await pendingPrompt;
        let alive = true;
        try {
          process.kill(grandchildPid, 0);
        } catch {
          alive = false;
        }
        expect(alive).toBe(false);
      } finally {
        peer.close();
        await killAndReapProcess(proc, { job });
      }
    }

    const sorted = [...durationsMs].sort((a, b) => a - b);
    const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0;
    expect(p95).toBeLessThan(250);
  });
});
