import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BUILTIN_OPTIONAL_TOOLS } from '@usagii/shared';
import {
  resolveWindowsCliShim,
  SCRUBBED_PROVIDER_API_KEY_VARS,
  sanitizeChildEnv,
} from '../src/process/env-sanitizer';
import { loadNativeRuntimeLock, ToolManager, verifyFileSha256 } from '../src/tools/tool-manager';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('EnvSanitizer, cli-home isolation & embedded native-runtime lock', () => {
  test('OfficialBinaryRoute scrubs all provider API keys even if listed in allowlist', () => {
    const env = sanitizeChildEnv({
      route: 'OfficialBinaryRoute',
      baseEnv: {
        PATH: 'C:\\Windows\\System32',
        ANTHROPIC_API_KEY: 'sk-ant-secret',
        OPENAI_API_KEY: 'sk-openai-secret',
        GEMINI_API_KEY: 'AIza-secret',
        OPENROUTER_API_KEY: 'sk-or-secret',
        NO_BROWSER: '1',
      },
      allowlist: [...SCRUBBED_PROVIDER_API_KEY_VARS, 'NO_BROWSER'],
    });

    expect(env.NO_BROWSER).toBe('1');
    for (const key of SCRUBBED_PROVIDER_API_KEY_VARS) {
      expect(env[key]).toBeUndefined();
    }
  });

  test('inheritSystemDefaultCliLogins=false routes HOME/XDG/APPDATA into isolated cli-home', () => {
    const dir = makeTempDir('usagii-cli-home-');
    const cliHome = join(dir, 'profiles', 'p1', 'cli-home');

    const env = sanitizeChildEnv({
      route: 'OfficialBinaryRoute',
      baseEnv: {
        HOME: 'C:\\Users\\real-user',
        USERPROFILE: 'C:\\Users\\real-user',
        APPDATA: 'C:\\Users\\real-user\\AppData\\Roaming',
      },
      profileIsolation: {
        inheritSystemDefaultCliLogins: false,
        profileCliHomeDir: cliHome,
      },
    });

    expect(env.HOME).toBe(cliHome);
    expect(env.USERPROFILE).toBe(cliHome);
    expect(env.XDG_CONFIG_HOME).toBe(join(cliHome, 'config'));
    expect(env.XDG_DATA_HOME).toBe(join(cliHome, 'data'));
    expect(env.XDG_CACHE_HOME).toBe(join(cliHome, 'cache'));
    expect(env.APPDATA).toBe(join(cliHome, 'appdata'));
    expect(env.LOCALAPPDATA).toBe(join(cliHome, 'localappdata'));
    expect(existsSync(join(cliHome, 'config'))).toBe(true);
  });

  test('resolveWindowsCliShim detects .cmd shims across npm/local bins', () => {
    const fakeCmd = 'C:\\Users\\dev\\AppData\\Roaming\\npm\\claude.cmd';
    const resolved = resolveWindowsCliShim('claude.cmd', {
      platform: 'win32',
      userHome: 'C:\\Users\\dev',
      baseEnv: { APPDATA: 'C:\\Users\\dev\\AppData\\Roaming' },
      whichFn: () => null,
      existsFn: (p) => p === fakeCmd,
    });

    expect(resolved).toEqual({
      binaryPath: fakeCmd,
      isCmdShim: true,
    });
  });

  test('embedded native-runtime lock pins tool versions & SHA-256 verification works lazily', () => {
    const lock = loadNativeRuntimeLock();
    expect(lock.schemaVersion).toBe(1);
    expect(lock.tools['playwright-core']?.version).toBe('1.63.0');
    expect(lock.tools.ripgrep?.sha256).toBeUndefined();

    const manager = new ToolManager();
    expect(manager.wasProbed('playwright-core')).toBe(false);
    expect(manager.getPinnedLockEntry('playwright-core')?.version).toBe('1.63.0');
    expect(manager.wasProbed('playwright-core')).toBe(false);

    const dir = makeTempDir('usagii-sha-');
    const file = join(dir, 'hello.bin');
    writeFileSync(file, 'hello');
    const helloSha = new Bun.CryptoHasher('sha256').update('hello').digest('hex');
    expect(verifyFileSha256(file, helloSha)).toBe(true);
    expect(verifyFileSha256(file, '0'.repeat(64))).toBe(false);
    expect(verifyFileSha256(join(dir, 'missing.bin'), helloSha)).toBe(false);
  });

  test('lock versions match the shared optional tool catalog', () => {
    const lock = loadNativeRuntimeLock();
    for (const [toolId, spec] of Object.entries(BUILTIN_OPTIONAL_TOOLS)) {
      const entry = lock.tools[toolId];
      const catalogVersion = spec.version;
      if (!entry || catalogVersion === undefined) continue;
      expect(entry.version).toBe(catalogVersion);
    }
    // The loop above must actually cover the catalog's pinned tool (non-vacuous).
    expect(lock.tools['playwright-core']?.version).toBe('1.63.0');
  });
});
