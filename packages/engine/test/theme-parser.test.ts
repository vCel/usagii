import { afterEach, describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  MAX_INCLUDE_DEPTH,
  MAX_THEME_FILE_BYTES,
  parseVsCodeThemeFile,
  ThemeParseError,
  type ThemeParseErrorCode,
  type ThemeParserFs,
  type VsCodeUiTheme,
} from '../src/theme/parser';

const FIXTURES_DIR = resolve(import.meta.dir, 'fixtures', 'themes');

const REAL_FS: ThemeParserFs = {
  readTextFile: (path) => readFileSync(path, 'utf8'),
  fileExists: (path) => existsSync(path),
  statFileSize: (path) => statSync(path).size,
  listDirectories: (path) =>
    readdirSync(path, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name),
};

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function expectThemeParseError(fn: () => unknown, expectedCode: ThemeParseErrorCode): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(ThemeParseError);
  expect((caught as ThemeParseError).code).toBe(expectedCode);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('parseVsCodeThemeFile (VS Code JSONC theme parser)', () => {
  test('parses valid JSONC with comments, trailing commas, and strips unknown fields', () => {
    const parsed = parseVsCodeThemeFile(join(FIXTURES_DIR, 'valid-dark.jsonc'), { fs: REAL_FS });

    expect(parsed.name).toBe('Fixture Dark');
    expect(parsed.uiTheme).toBe('vs-dark');
    expect(parsed.colors).toEqual({
      'editor.background': '#1e1e1e',
      'editor.foreground': '#d4d4d4',
      'sideBar.background': '#252526',
    });
    expect(parsed.tokenColors).toEqual([
      {
        name: 'Comments',
        scope: 'comment',
        settings: {
          foreground: '#6a9955',
          fontStyle: 'italic',
        },
      },
      {
        name: 'Keywords',
        scope: ['keyword', 'storage.type'],
        settings: {
          foreground: '#569cd6',
        },
      },
    ]);
    expect(parsed.includedFiles).toEqual([]);
    expect(Object.keys(parsed).sort()).toEqual([
      'colors',
      'includedFiles',
      'name',
      'tokenColors',
      'uiTheme',
    ]);
    expect('$schema' in parsed).toBe(false);
    expect('semanticHighlighting' in parsed).toBe(false);
    expect('unknownTopLevel' in parsed).toBe(false);
  });

  test('merges relative include: child colors override base and tokenColors append', () => {
    const childPath = join(FIXTURES_DIR, 'include-child.jsonc');
    const basePath = join(FIXTURES_DIR, 'include-base.jsonc');
    const parsed = parseVsCodeThemeFile(childPath, {
      allowedRootDir: FIXTURES_DIR,
      fs: REAL_FS,
    });

    expect(parsed.name).toBe('Child Dark');
    expect(parsed.uiTheme).toBe('vs-dark');
    expect(parsed.colors).toEqual({
      'editor.background': '#1e1e1e',
      'editor.foreground': '#d0d0d0',
      'sideBar.background': '#141414',
      'statusBar.background': '#007acc',
    });
    expect(parsed.tokenColors).toEqual([
      {
        name: 'Base Comment',
        scope: 'comment',
        settings: {
          foreground: '#6a9955',
          fontStyle: 'italic',
        },
      },
      {
        name: 'Child Keyword',
        scope: ['keyword', 'storage.type'],
        settings: {
          foreground: '#569cd6',
        },
      },
    ]);
    expect(parsed.includedFiles).toContain(resolve(basePath));
  });

  test('detects include cycles and throws include_cycle', () => {
    expectThemeParseError(
      () => parseVsCodeThemeFile(join(FIXTURES_DIR, 'cycle-a.jsonc'), { fs: REAL_FS }),
      'include_cycle',
    );
  });

  test('rejects include depth greater than MAX_INCLUDE_DEPTH (8) with include_depth_exceeded', () => {
    expect(MAX_INCLUDE_DEPTH).toBe(8);
    const dir = createTempDir('usagii-theme-depth-');

    const totalLevels = MAX_INCLUDE_DEPTH + 2;
    for (let i = 0; i < totalLevels; i += 1) {
      const content =
        i < totalLevels - 1
          ? JSON.stringify({
              name: `Level ${i}`,
              include: `./level-${i + 1}.jsonc`,
              colors: { [`custom.level${i}`]: '#111111' },
            })
          : JSON.stringify({
              name: `Level ${i}`,
              colors: { 'editor.background': '#000000' },
            });
      writeFileSync(join(dir, `level-${i}.jsonc`), content, 'utf8');
    }

    expectThemeParseError(
      () => parseVsCodeThemeFile(join(dir, 'level-0.jsonc'), { allowedRootDir: dir, fs: REAL_FS }),
      'include_depth_exceeded',
    );
  });

  test('rejects files larger than MAX_THEME_FILE_BYTES (1 MiB) with file_too_large', () => {
    expect(MAX_THEME_FILE_BYTES).toBe(1_048_576);
    const dir = createTempDir('usagii-theme-size-');
    const oversizedPath = join(dir, 'oversized.jsonc');

    const prefix = '{"name":"Huge","colors":{"editor.background":"#000000"}}//';
    const padding = 'a'.repeat(MAX_THEME_FILE_BYTES - prefix.length + 1);
    writeFileSync(oversizedPath, `${prefix}${padding}`, 'utf8');

    expectThemeParseError(
      () => parseVsCodeThemeFile(oversizedPath, { fs: REAL_FS }),
      'file_too_large',
    );
  });

  test('rejects included files larger than MAX_THEME_FILE_BYTES with file_too_large', () => {
    const dir = createTempDir('usagii-theme-include-size-');
    const entryPath = join(dir, 'entry.jsonc');
    const bigBasePath = join(dir, 'big-base.jsonc');

    const prefix = '{"name":"BigBase","colors":{}}//';
    const padding = 'b'.repeat(MAX_THEME_FILE_BYTES - prefix.length + 1);
    writeFileSync(bigBasePath, `${prefix}${padding}`, 'utf8');
    writeFileSync(
      entryPath,
      JSON.stringify({ name: 'Entry', include: './big-base.jsonc', colors: {} }),
      'utf8',
    );

    expectThemeParseError(
      () => parseVsCodeThemeFile(entryPath, { allowedRootDir: dir, fs: REAL_FS }),
      'file_too_large',
    );
  });

  test('rejects relative include escaping allowedRootDir with include_outside_root', () => {
    const dir = createTempDir('usagii-theme-root-');
    const rootDir = join(dir, 'root');
    mkdirSync(rootDir, { recursive: true });

    const outsidePath = join(dir, 'outside.jsonc');
    const childPath = join(rootDir, 'child.jsonc');

    writeFileSync(
      outsidePath,
      JSON.stringify({ name: 'Outside', colors: { 'editor.background': '#000000' } }),
      'utf8',
    );
    writeFileSync(
      childPath,
      JSON.stringify({ name: 'Child', include: '../outside.jsonc', colors: {} }),
      'utf8',
    );

    expectThemeParseError(
      () => parseVsCodeThemeFile(childPath, { allowedRootDir: rootDir, fs: REAL_FS }),
      'include_outside_root',
    );
  });

  test('normalizes all four uiTheme values (vs, vs-dark, hc-black, hc-light) and type aliases', () => {
    const dir = createTempDir('usagii-theme-ui-');
    const cases: Array<{
      label: string;
      payload: Record<string, unknown>;
      expected: VsCodeUiTheme;
    }> = [
      { label: 'uiTheme-vs', payload: { uiTheme: 'vs', colors: {} }, expected: 'vs' },
      {
        label: 'uiTheme-vs-dark',
        payload: { uiTheme: 'vs-dark', colors: {} },
        expected: 'vs-dark',
      },
      {
        label: 'uiTheme-hc-black',
        payload: { uiTheme: 'hc-black', colors: {} },
        expected: 'hc-black',
      },
      {
        label: 'uiTheme-hc-light',
        payload: { uiTheme: 'hc-light', colors: {} },
        expected: 'hc-light',
      },
      { label: 'type-light', payload: { type: 'light', colors: {} }, expected: 'vs' },
      { label: 'type-dark', payload: { type: 'dark', colors: {} }, expected: 'vs-dark' },
      { label: 'type-hcDark', payload: { type: 'hcDark', colors: {} }, expected: 'hc-black' },
      { label: 'type-hcLight', payload: { type: 'hcLight', colors: {} }, expected: 'hc-light' },
    ];

    for (const c of cases) {
      const filePath = join(dir, `${c.label}.jsonc`);
      writeFileSync(filePath, JSON.stringify(c.payload), 'utf8');
      const parsed = parseVsCodeThemeFile(filePath, { fs: REAL_FS });
      expect(parsed.uiTheme).toBe(c.expected);
    }
  });

  test('strips unknown fields and filters invalid color and tokenColor entries', () => {
    const dir = createTempDir('usagii-theme-strip-');
    const filePath = join(dir, 'messy.jsonc');

    writeFileSync(
      filePath,
      JSON.stringify({
        name: 'Messy',
        uiTheme: 'vs',
        extraField: 'drop-me',
        semanticTokenColors: { variable: '#ff0000' },
        colors: {
          'editor.background': '#ffffff',
          'bad.number': 123,
          'bad.null': null,
          'bad.object': { hex: '#000000' },
        },
        tokenColors: [
          { scope: 'string', settings: { foreground: '#008000' } },
          { scope: 'broken-no-settings' },
          'not-an-object',
          null,
        ],
      }),
      'utf8',
    );

    const parsed = parseVsCodeThemeFile(filePath, { fs: REAL_FS });
    expect(parsed.colors).toEqual({ 'editor.background': '#ffffff' });
    expect(parsed.tokenColors).toEqual([{ scope: 'string', settings: { foreground: '#008000' } }]);
    expect('extraField' in parsed).toBe(false);
    expect('semanticTokenColors' in parsed).toBe(false);
  });

  test('rejects malformed JSONC with malformed_jsonc', () => {
    expectThemeParseError(
      () => parseVsCodeThemeFile(join(FIXTURES_DIR, 'malformed.jsonc'), { fs: REAL_FS }),
      'malformed_jsonc',
    );
  });
});
