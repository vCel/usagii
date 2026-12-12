import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { extractSemver, probeInstalledHarnesses, vendorAuthStatusCommand } from '../src/acp/probe';
import { HarnessRegistry } from '../src/acp/registry';

const ACP_VERSION_PEER = resolve(import.meta.dir, 'fixtures/mock-acp-version.ts');
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});

/** A launcher for the mock ACP peer: a `.cmd` shim on Windows, a shell script elsewhere. */
function mockAcpLauncher(): string {
  const dir = mkdtempSync(join(tmpdir(), 'usagii-acp-version-'));
  tempDirs.push(dir);
  if (process.platform === 'win32') {
    const path = join(dir, 'pi-acp.cmd');
    writeFileSync(path, `@"${process.execPath}" run "${ACP_VERSION_PEER}"\r\n`);
    return path;
  }
  const path = join(dir, 'pi-acp');
  writeFileSync(path, `#!/bin/sh\nexec "${process.execPath}" run "${ACP_VERSION_PEER}"\n`);
  chmodSync(path, 0o755);
  return path;
}

describe('ACP CLI startup probe', () => {
  test('extractSemver parses clean and suffixed semantic versions', () => {
    expect(extractSemver('opencode v2.3.2')).toBe('2.3.2');
    expect(extractSemver('gemini-cli 0.70.1-beta.1\n')).toBe('0.70.1-beta.1');
    expect(extractSemver('unknown output')).toBeNull();
  });

  test('promotes certified installed binaries and fails closed for missing, unparseable, or outdated binaries', async () => {
    const registry = new HarnessRegistry();
    const outcomes = await probeInstalledHarnesses(registry, {
      todayIso: () => '2026-11-22',
      resolveBinary: (candidate, harnessId) => {
        if (harnessId === 'opencode' && candidate === 'opencode.exe') {
          return 'C:\\Users\\tester\\.opencode\\bin\\opencode.exe';
        }
        return null;
      },
      runVersion: async () => 'opencode v2.3.2',
    });

    expect(outcomes.length).toBe(29);
    expect(outcomes.slice(0, 2)).toEqual([
      {
        harnessId: 'gemini-cli',
        state: 'unavailable',
        blocker: 'binary_not_found',
        verifiedVersion: null,
        binaryPath: null,
      },
      {
        harnessId: 'opencode',
        state: 'available',
        blocker: null,
        verifiedVersion: '2.3.2',
        binaryPath: 'C:\\Users\\tester\\.opencode\\bin\\opencode.exe',
      },
    ]);
    expect(outcomes.slice(2).every((o) => o.blocker === 'binary_not_found')).toBe(true);
    expect(registry.resolveLaunchable('opencode').binaryPath).toBe(
      'C:\\Users\\tester\\.opencode\\bin\\opencode.exe',
    );

    // Outdated version falls back to unavailable with version_unsupported.
    const outdated = new HarnessRegistry();
    await probeInstalledHarnesses(outdated, {
      todayIso: () => '2026-11-22',
      resolveBinary: (_c, id) => (id === 'opencode' ? 'C:\\bin\\opencode.exe' : null),
      runVersion: async () => '1.4.0',
    });
    expect(outdated.getManifest('opencode')?.certification.blocker).toBe('version_unsupported');

    // Spawn error or unparseable --version output falls back to uncertified_build.
    for (const versionOutput of [null, 'no version here']) {
      const broken = new HarnessRegistry();
      await probeInstalledHarnesses(broken, {
        todayIso: () => '2026-11-22',
        resolveBinary: (_c, id) => (id === 'opencode' ? 'C:\\bin\\opencode.exe' : null),
        runVersion: async () => versionOutput,
      });
      expect(broken.getManifest('opencode')?.certification.blocker).toBe('uncertified_build');
    }
  });

  test('default resolver handles missing custom commands without throwing', async () => {
    const registry = new HarnessRegistry();
    registry.upsertCustomHarness({
      harnessId: 'custom:missing-cli',
      displayName: 'Missing CLI',
      command: 'usagii-nonexistent-binary-xyz-99999',
      args: ['acp'],
      envAllowlist: [],
    });
    const outcomes = await probeInstalledHarnesses(registry, {
      baseEnv: {},
      todayIso: () => '2026-11-22',
    });
    const customOutcome = outcomes.find((o) => o.harnessId === 'custom:missing-cli');
    expect(customOutcome?.state).toBe('unavailable');
    expect(customOutcome?.blocker).toBe('binary_not_found');
  });

  test('official CLI auth status check marks signed-out binaries auth_required and signed-in certifiable binaries available', async () => {
    const registry = new HarnessRegistry();
    const outcomes = await probeInstalledHarnesses(registry, {
      todayIso: () => '2026-11-29',
      resolveBinary: (_candidate, id) => {
        if (id === 'opencode') return 'C:\\bin\\opencode.exe';
        if (id === 'claude-code') return 'C:\\bin\\claude.exe';
        return null;
      },
      runVersion: async (p) => (p.includes('opencode') ? 'opencode 2.3.2' : 'claude 2.1.0'),
      checkAuth: async (id) => (id === 'claude-code' ? 'auth_required' : 'authenticated'),
    });

    const claude = outcomes.find((o) => o.harnessId === 'claude-code');
    const opencode = outcomes.find((o) => o.harnessId === 'opencode');
    expect(claude).toMatchObject({
      harnessId: 'claude-code',
      state: 'unavailable',
      blocker: 'auth_required',
      verifiedVersion: '2.1.0',
    });
    expect(opencode).toMatchObject({
      harnessId: 'opencode',
      state: 'available',
      blocker: null,
      verifiedVersion: '2.3.2',
    });
  });

  test('adapters for a vendor-owned login need a confirmed vendor CLI login, not just a version', async () => {
    const probe = (auth: 'authenticated' | 'auth_required' | 'unknown') =>
      probeInstalledHarnesses(new HarnessRegistry(), {
        todayIso: () => '2026-12-11',
        resolveBinary: (_candidate, id) =>
          id === 'claude-code'
            ? 'C:\\bin\\claude-agent-acp.cmd'
            : id === 'codex'
              ? 'C:\\bin\\codex-acp.cmd'
              : id === 'opencode'
                ? 'C:\\bin\\opencode.exe'
                : null,
        runVersion: async (p) =>
          p.includes('opencode') ? 'opencode 2.3.2' : p.includes('codex') ? '2.14.0' : '0.117.1',
        checkAuth: async () => auth,
      });
    for (const auth of ['unknown', 'auth_required'] as const) {
      const outcomes = await probe(auth);
      for (const id of ['claude-code', 'codex']) {
        expect(outcomes.find((o) => o.harnessId === id)).toMatchObject({
          state: 'unavailable',
          blocker: 'auth_required',
        });
      }
    }
    // A harness whose own binary owns login still certifies on an inconclusive status check.
    expect((await probe('unknown')).find((o) => o.harnessId === 'opencode')?.state).toBe(
      'available',
    );
    const signedIn = await probe('authenticated');
    expect(signedIn.find((o) => o.harnessId === 'claude-code')?.state).toBe('available');
    expect(signedIn.find((o) => o.harnessId === 'codex')?.state).toBe('available');
  });

  test('pi-acp is version-checked through the ACP initialize handshake, not --version', async () => {
    const launcher = mockAcpLauncher();
    // No runVersion is injected: the default `--version` read would start this peer and get no
    // version, so a parsed version proves the default initialize handshake was used.
    const outcomes = await probeInstalledHarnesses(new HarnessRegistry(), {
      todayIso: () => '2026-12-11',
      baseEnv: process.env,
      resolveBinary: (_candidate, id) => (id === 'pi' ? launcher : null),
      checkAuth: async () => 'unknown',
    });
    const pi = outcomes.find((o) => o.harnessId === 'pi');
    expect(pi?.verifiedVersion).toBe('0.0.36');
    expect(pi?.blocker).not.toBe('uncertified_build');
    expect(pi?.blocker).not.toBe('version_unsupported');
  });

  test('login status falls back to the adapter passthrough when no vendor CLI is on PATH', () => {
    expect(vendorAuthStatusCommand('claude-code', 'C:\\a\\claude-agent-acp.cmd', null)).toEqual({
      binaryPath: 'C:\\a\\claude-agent-acp.cmd',
      args: ['--cli', 'auth', 'status', '--json'],
    });
    expect(
      vendorAuthStatusCommand('claude-code', 'C:\\a\\claude-agent-acp.cmd', 'C:\\a\\claude.cmd'),
    ).toEqual({ binaryPath: 'C:\\a\\claude.cmd', args: ['auth', 'status', '--json'] });
    expect(vendorAuthStatusCommand('codex', 'C:\\a\\codex-acp.cmd', null)).toEqual({
      binaryPath: 'C:\\a\\codex-acp.cmd',
      args: ['cli', 'login', 'status'],
    });
    expect(vendorAuthStatusCommand('codex', 'C:\\a\\codex-acp.cmd', 'C:\\a\\codex.cmd')).toEqual({
      binaryPath: 'C:\\a\\codex.cmd',
      args: ['login', 'status'],
    });
  });
});
