import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { DbError } from '../src/db/errors';
import { assertLocalDbPath, type DriveProbe } from '../src/db/paths';
import { win32DriveProbe } from '../src/db/win32-drive';

function probe(drives: Record<string, { type: number; device: string | null }>): DriveProbe {
  return {
    driveType: (root) => drives[root.slice(0, 1).toUpperCase()]?.type ?? 1,
    dosDevice: (drive) => drives[drive.slice(0, 1).toUpperCase()]?.device ?? null,
  };
}

const local = probe({ C: { type: 3, device: '\\Device\\HarddiskVolume3' } });

function codeOf(run: () => void): string | undefined {
  try {
    run();
  } catch (error) {
    if (error instanceof DbError) return error.code;
    throw error;
  }
  return undefined;
}

describe('assertLocalDbPath', () => {
  test('accepts a path on a fixed local volume', () => {
    expect(codeOf(() => assertLocalDbPath('C:\\Users\\me\\usagii\\p.db', local))).toBeUndefined();
  });

  const refused: Array<[string, string]> = [
    ['\\\\server\\share\\p.db', 'unc'],
    ['//server/share/p.db', 'unc'],
    ['\\\\?\\UNC\\server\\share\\p.db', 'unc'],
    ['\\\\wsl$\\Ubuntu\\home\\me\\p.db', 'wsl'],
    ['\\\\wsl.localhost\\Ubuntu\\home\\me\\p.db', 'wsl'],
    ['/home/me/p.db', 'unsupported_path'],
    ['p.db', 'unsupported_path'],
  ];
  for (const [path, code] of refused) {
    test(`refuses ${path} with ${code}`, () => {
      expect(codeOf(() => assertLocalDbPath(path, local))).toBe(code);
    });
  }

  test('refuses a mapped network drive reported as DRIVE_REMOTE', () => {
    const mapped = probe({
      Z: { type: 4, device: '\\Device\\LanmanRedirector\\;Z:0000000000012345\\server\\share' },
    });
    expect(codeOf(() => assertLocalDbPath('Z:\\p.db', mapped))).toBe('network');
  });

  test('refuses a drive whose DOS device is a network redirector', () => {
    const mup = probe({ Y: { type: 3, device: '\\Device\\Mup\\;Y:\\wsl.localhost\\Ubuntu' } });
    expect(codeOf(() => assertLocalDbPath('Y:\\p.db', mup))).toBe('network');
  });

  test('refuses a subst drive that points at a UNC share', () => {
    const subst = probe({ S: { type: 3, device: '\\??\\UNC\\server\\share' } });
    expect(codeOf(() => assertLocalDbPath('S:\\p.db', subst))).toBe('network');
  });

  test('refuses a subst drive that points into \\\\wsl$', () => {
    const subst = probe({ S: { type: 3, device: '\\??\\UNC\\wsl$\\Ubuntu\\home' } });
    expect(codeOf(() => assertLocalDbPath('S:\\p.db', subst))).toBe('wsl');
  });

  test('accepts a subst drive that resolves to a fixed local volume', () => {
    const subst = probe({
      C: { type: 3, device: '\\Device\\HarddiskVolume3' },
      S: { type: 3, device: '\\??\\C:\\data' },
    });
    expect(codeOf(() => assertLocalDbPath('S:\\p.db', subst))).toBeUndefined();
  });

  test('refuses removable or unknown drives and subst loops', () => {
    expect(
      codeOf(() => assertLocalDbPath('R:\\p.db', probe({ R: { type: 2, device: null } }))),
    ).toBe('unsupported_path');
    const loop = probe({
      A: { type: 3, device: '\\??\\B:\\x' },
      B: { type: 3, device: '\\??\\A:\\y' },
    });
    expect(codeOf(() => assertLocalDbPath('A:\\p.db', loop))).toBe('unsupported_path');
  });
});

test.skipIf(process.platform !== 'win32')(
  'win32DriveProbe sees the repo drive as fixed and local',
  () => {
    const drive = `${import.meta.dir.slice(0, 1).toUpperCase()}:`;
    expect(win32DriveProbe.driveType(`${drive}\\`)).toBe(3);
    expect(win32DriveProbe.dosDevice(drive) ?? '').toStartWith('\\Device\\');
    expect(
      codeOf(() => assertLocalDbPath(join(import.meta.dir, 'x.db'), win32DriveProbe)),
    ).toBeUndefined();
  },
);
