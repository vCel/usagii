import { afterEach, describe, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { isGeminiSignInLine } from '../src/acp/dialects';
import { HarnessRegistry } from '../src/acp/registry';
import { AcpFrameTooLargeError, AcpUnavailableError } from '../src/acp/transport/errors';
import { AcpJsonRpcPeer } from '../src/acp/transport/json-rpc-peer';
import {
  attachProcessTreeGuard,
  buildSafeChildEnv,
  buildWorktreeSpawnSpec,
  killAndReapProcess,
} from '../src/acp/transport/process-tree';

const PEER_SCRIPT = resolve(import.meta.dir, 'fixtures/mock-acp-peer.ts');
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('Slice 1: HarnessRegistry & Fail-Closed Route Boundary (R2–R4)', () => {
  test('refuses uncertified built-ins and custom binaries, keeping them listed', () => {
    const registry = new HarnessRegistry();
    const listedIds = registry.list().map((h) => h.harnessId);
    expect(listedIds).toHaveLength(29);
    expect(listedIds.slice(0, 2)).toEqual(['gemini-cli', 'opencode']);

    for (const id of ['gemini-cli', 'opencode']) {
      try {
        registry.resolveLaunchable(id);
        throw new Error('should have thrown');
      } catch (err) {
        expect(err).toBeInstanceOf(AcpUnavailableError);
        expect((err as AcpUnavailableError).blocker).toBe('uncertified_build');
      }
    }

    registry.setCertification('opencode', {
      state: 'available',
      blocker: null,
      verifiedVersion: '1.9.0', // Below minimumVersion 2.0.0
      capabilityTestDate: '2026-11-22',
    });
    try {
      registry.resolveLaunchable('opencode');
      throw new Error('expected version_unsupported');
    } catch (err) {
      expect((err as AcpUnavailableError).blocker).toBe('version_unsupported');
    }

    registry.setCertification(
      'opencode',
      {
        state: 'available',
        blocker: null,
        verifiedVersion: '2.1.0',
        capabilityTestDate: '2026-11-22',
      },
      'C:\\opencode\\opencode.exe',
    );
    const resolved = registry.resolveLaunchable('opencode');
    expect(resolved.binaryPath).toBe('C:\\opencode\\opencode.exe');
    expect(resolved.routeConfig.kind).toBe('officialBinary');

    // Refuses token-bearing overrides.
    expect(() =>
      registry.resolveLaunchable('opencode', {
        kind: 'officialBinary',
        harnessId: 'opencode',
        binaryPath: 'C:\\opencode\\opencode.exe',
        loginOwner: 'vendor-cli',
        apiKey: 'sk-secret',
      }),
    ).toThrow();
  });

  test('supports custom ACP harnesses and strips non-allowlisted secrets from env', () => {
    const registry = new HarnessRegistry();
    registry.upsertCustomHarness({
      harnessId: 'custom:mock',
      displayName: 'Mock ACP',
      command: process.execPath,
      args: ['run', PEER_SCRIPT],
      envAllowlist: ['MOCK_ACP_MODE'],
    });
    registry.setCertification('custom:mock', {
      state: 'available',
      blocker: null,
      verifiedVersion: '1.0.0',
      capabilityTestDate: '2026-11-22',
    });

    const launch = registry.resolveLaunchable('custom:mock');
    expect(launch.args).toEqual(['run', PEER_SCRIPT]);

    const childEnv = buildSafeChildEnv(
      {
        SYSTEMROOT: 'C:\\Windows',
        PATH: 'C:\\Windows\\System32',
        OPENROUTER_API_KEY: 'sk-or-v1-never-forward',
        CLAUDE_SESSION_COOKIE: 'secret',
        MOCK_ACP_MODE: 'standard',
      },
      launch.envAllowlist,
    );
    expect(childEnv.MOCK_ACP_MODE).toBe('standard');
    expect(childEnv.OPENROUTER_API_KEY).toBeUndefined();
    expect(childEnv.CLAUDE_SESSION_COOKIE).toBeUndefined();
  });

  test('routes Windows paths natively and WSL paths through wsl.exe --cd', () => {
    const win = buildWorktreeSpawnSpec({
      worktreeRoot: 'C:\\work\\repo',
      command: 'opencode.exe',
      args: ['acp'],
    });
    expect(win).toEqual({
      kind: 'windows',
      command: 'opencode.exe',
      args: ['acp'],
      cwd: 'C:\\work\\repo',
    });

    const wsl = buildWorktreeSpawnSpec({
      worktreeRoot: '\\\\wsl.localhost\\Ubuntu-24.04\\home\\dev\\repo',
      command: 'opencode',
      args: ['acp'],
    });
    expect(wsl.kind).toBe('wsl');
    expect(wsl.command).toBe('wsl.exe');
    expect(wsl.args.slice(0, 6)).toEqual([
      '-d',
      'Ubuntu-24.04',
      '--cd',
      '/home/dev/repo',
      '--exec',
      'opencode',
    ]);
  });
});

describe('Slice 1: ACP JSON-RPC Transport & Dialects (R5, R13, R17)', () => {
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

  test('fails closed on oversized response frames and malformed envelopes without crashing peer', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const diagnostics: string[] = [];

    const peer = new AcpJsonRpcPeer(
      input,
      output,
      {
        onDiagnostic: (msg) => diagnostics.push(msg),
      },
      { maxLineBytes: 512, requestTimeoutMs: 2_000 },
    );

    const p1 = peer.request('test/oversized');
    // Consume the outbound frame so pipe doesn't stall.
    output.read();
    input.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 1, result: { data: 'a'.repeat(1024) } })}\n`,
    );

    let caught: unknown;
    try {
      await p1;
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(AcpFrameTooLargeError);

    // Invalid JSON and oversized notification are tolerated without throwing.
    input.write('{bad json\n');
    input.write(
      `${JSON.stringify({ jsonrpc: '2.0', method: 'note', params: { pad: 'z'.repeat(1024) } })}\n`,
    );

    const p2 = peer.request('test/ok');
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, result: { ok: true } })}\n`);
    expect(await p2).toEqual({ ok: true });
    expect(diagnostics.some((d) => d.includes('invalid-json'))).toBe(true);
    expect(diagnostics.some((d) => d.includes('line-too-long'))).toBe(true);
    peer.close();
  });

  test('detects Gemini stdout sign-in URL blocker without trying to log in', () => {
    expect(
      isGeminiSignInLine(
        'https://accounts.google.com/o/oauth2/v2/auth?client_id=123&redirect_uri=https://codeassist.google.com/authcode',
      ),
    ).toBe(true);
    expect(isGeminiSignInLine('https://example.com/other')).toBe(false);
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
