import { describe, expect, test } from 'bun:test';
import { extractSemver, probeInstalledHarnesses } from '../src/acp/probe';
import { HarnessRegistry } from '../src/acp/registry';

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

    expect(outcomes.length).toBe(16);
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
});
