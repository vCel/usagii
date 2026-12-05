import { afterAll, expect, spyOn, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { MAX_THEME_FILE_BYTES, type ThemeParserFs } from '../src/theme/parser';
import { scanInstalledVsCodeThemes, type VsCodeSourceApp } from '../src/theme/scanner';

const SCRATCH_ROOT = join(import.meta.dir, '..', '.tmp-test');
const REAL_FS: ThemeParserFs = {
  fileExists: existsSync,
  listDirectories: (path) =>
    readdirSync(path, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name),
  readTextFile: (path) => readFileSync(path, 'utf8'),
  statFileSize: (path) => statSync(path).size,
};

const profiles: string[] = [];

afterAll(() => {
  for (const profile of profiles) {
    rmSync(profile, { recursive: true, force: true });
  }
});

function createProfile(): string {
  mkdirSync(SCRATCH_ROOT, { recursive: true });
  const profile = mkdtempSync(join(SCRATCH_ROOT, 'theme-scanner-'));
  profiles.push(profile);
  return profile;
}

function writeExtension(
  profile: string,
  sourceApp: string,
  name: string,
  label: string,
  extraThemes: ReadonlyArray<{ label: string; path: string }> = [],
): string {
  const extensionDir = join(profile, `.${sourceApp}`, 'extensions', name);
  mkdirSync(join(extensionDir, 'themes'), { recursive: true });
  writeFileSync(join(extensionDir, 'themes', 'palette.json'), '{}');
  writeFileSync(
    join(extensionDir, 'package.json'),
    JSON.stringify({
      publisher: 'example',
      name,
      contributes: {
        themes: [{ label, uiTheme: 'vs-dark', path: './themes/palette.json' }, ...extraThemes],
      },
    }),
  );
  return extensionDir;
}

test('discovers contributed themes and tags the editor they came from', () => {
  const userProfileDir = createProfile();
  const expected = (
    [
      { label: 'A', sourceApp: 'vscode' },
      { label: 'B', sourceApp: 'vscode-insiders' },
      { label: 'C', sourceApp: 'cursor' },
      { label: 'D', sourceApp: 'vscode-oss' },
    ] satisfies Array<{ label: string; sourceApp: VsCodeSourceApp }>
  ).map(({ label, sourceApp }) => {
    const extensionDir = writeExtension(userProfileDir, sourceApp, 'palette', label);
    return { label, sourceApp, themePath: join(extensionDir, 'themes', 'palette.json') };
  });

  const entries = scanInstalledVsCodeThemes({ userProfileDir, fs: REAL_FS });
  expect(
    entries.map(({ label, sourceApp, themePath }) => ({ label, sourceApp, themePath })),
  ).toEqual(expected);
});

test('silently skips missing editor folders', () => {
  const userProfileDir = createProfile();
  writeExtension(userProfileDir, 'cursor', 'palette', 'Cursor theme');
  const log = spyOn(console, 'log');
  const warn = spyOn(console, 'warn');
  const error = spyOn(console, 'error');

  try {
    const entries = scanInstalledVsCodeThemes({ userProfileDir, fs: REAL_FS });
    expect(entries.map(({ sourceApp }) => sourceApp)).toEqual(['cursor']);
    expect(log).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  } finally {
    log.mockRestore();
    warn.mockRestore();
    error.mockRestore();
  }
});

test('skips a corrupt manifest without discarding themes from neighboring extensions', () => {
  const userProfileDir = createProfile();
  const corruptDir = writeExtension(userProfileDir, 'vscode', 'a-corrupt', 'Corrupt theme');
  writeFileSync(join(corruptDir, 'package.json'), '{"contributes":');
  writeExtension(userProfileDir, 'vscode', 'b-valid', 'Valid theme');

  const entries = scanInstalledVsCodeThemes({ userProfileDir, fs: REAL_FS });
  expect(entries.map(({ label }) => label)).toEqual(['Valid theme']);
});

test('rejects a contributed path that escapes into a sibling directory', () => {
  const userProfileDir = createProfile();
  const extensionDir = writeExtension(userProfileDir, 'vscode', 'palette', 'Local theme', [
    { label: 'Escaping theme', path: '../palette-other/escaped.json' },
  ]);
  const siblingDir = `${extensionDir}-other`;
  mkdirSync(siblingDir);
  writeFileSync(join(siblingDir, 'escaped.json'), '{}');

  const entries = scanInstalledVsCodeThemes({ userProfileDir, fs: REAL_FS });
  expect(entries.map(({ label }) => label)).toEqual(['Local theme']);
});

test('skips unreadable roots and manifests without dropping other themes', () => {
  const userProfileDir = createProfile();
  const unreadableRoot = join(userProfileDir, '.cursor', 'extensions');
  writeExtension(userProfileDir, 'cursor', 'palette', 'Unreadable root theme');
  const unreadableManifest = join(
    writeExtension(userProfileDir, 'vscode', 'unreadable', 'Unreadable manifest theme'),
    'package.json',
  );
  writeExtension(userProfileDir, 'vscode', 'valid', 'Valid theme');

  const fs: ThemeParserFs = {
    ...REAL_FS,
    listDirectories(path) {
      if (path === unreadableRoot) {
        throw new Error('Directory listing denied');
      }
      return REAL_FS.listDirectories(path);
    },
    readTextFile(path) {
      if (path === unreadableManifest) {
        throw new Error('Manifest read denied');
      }
      return REAL_FS.readTextFile(path);
    },
  };

  const entries = scanInstalledVsCodeThemes({ userProfileDir, fs });
  expect(entries.map(({ label }) => label)).toEqual(['Valid theme']);
});

test('skips non-object, non-contributing, and oversized manifests', () => {
  const userProfileDir = createProfile();
  const nonObject = writeExtension(userProfileDir, 'vscode', 'non-object', 'Non-object manifest');
  writeFileSync(join(nonObject, 'package.json'), '[]');
  const nonContributing = writeExtension(userProfileDir, 'vscode', 'no-themes', 'No themes');
  writeFileSync(join(nonContributing, 'package.json'), '{"contributes":{"themes":{}}}');
  const oversized = writeExtension(userProfileDir, 'vscode', 'oversized', 'Oversized manifest');
  truncateSync(join(oversized, 'package.json'), MAX_THEME_FILE_BYTES + 1);
  writeExtension(userProfileDir, 'vscode', 'valid', 'Valid theme');

  const readTextFile = spyOn(REAL_FS, 'readTextFile');
  try {
    const entries = scanInstalledVsCodeThemes({ userProfileDir, fs: REAL_FS });
    expect(entries.map(({ label }) => label)).toEqual(['Valid theme']);
    expect(readTextFile).not.toHaveBeenCalledWith(join(oversized, 'package.json'));
  } finally {
    readTextFile.mockRestore();
  }
});

test('validates contribution paths and normalizes theme metadata with fallbacks', () => {
  const userProfileDir = createProfile();
  const extensionDir = writeExtension(userProfileDir, 'vscode', 'fallback-id', 'Unused');
  writeFileSync(
    join(extensionDir, 'package.json'),
    JSON.stringify({
      publisher: ' ',
      name: 'unused',
      contributes: {
        themes: [
          null,
          { label: 'Missing path' },
          { label: 'Non-string path', path: 42 },
          { label: 'Blank path', path: ' ' },
          { label: 'Extension root', path: '.' },
          { label: ' A Light ', path: './themes/light.json', uiTheme: 'light' },
          { label: ' ', id: ' B High Contrast ', path: './themes/hc.json', uiTheme: 'hcDark' },
          { label: 42, path: './themes/C High Contrast Light.json', uiTheme: 'hcLight' },
          { label: 'D Unknown', path: './themes/palette.json', uiTheme: 'unknown' },
          { label: 'E Unspecified', path: './themes/unspecified.json' },
        ],
      },
    }),
  );
  for (const name of ['light', 'hc', 'C High Contrast Light', 'unspecified']) {
    writeFileSync(join(extensionDir, 'themes', `${name}.json`), '{}');
  }

  const entries = scanInstalledVsCodeThemes({ userProfileDir, fs: REAL_FS });
  expect(entries.map(({ label, uiTheme, extensionId }) => [label, uiTheme, extensionId])).toEqual([
    ['A Light', 'vs', 'fallback-id'],
    ['B High Contrast', 'hc-black', 'fallback-id'],
    ['C High Contrast Light', 'hc-light', 'fallback-id'],
    ['D Unknown', 'vs-dark', 'fallback-id'],
    ['E Unspecified', 'vs-dark', 'fallback-id'],
  ]);
});

test('returns no themes for a blank profile directory', () => {
  expect(scanInstalledVsCodeThemes({ userProfileDir: ' ', fs: REAL_FS })).toEqual([]);
});

test('returns an array when using the default environment and filesystem', () => {
  expect(Array.isArray(scanInstalledVsCodeThemes())).toBe(true);
});
