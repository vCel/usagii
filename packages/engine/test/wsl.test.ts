import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeWslOutput } from '../src/wsl/decode';
import { parseDistroNames } from '../src/wsl/list';
import { type ClassifiedPath, classifyPath, PathError, toWslUnc } from '../src/wsl/paths';

describe('classifyPath', () => {
  const cases: Array<[string, ClassifiedPath]> = [
    ['C:\\Users\\me\\repo', { kind: 'windows', path: 'C:\\Users\\me\\repo' }],
    ['d:/work/repo', { kind: 'windows', path: 'd:\\work\\repo' }],
    ['\\\\?\\C:\\long\\path', { kind: 'windows', path: 'C:\\long\\path' }],
    ['\\\\server\\share\\dir', { kind: 'unc', path: '\\\\server\\share\\dir' }],
    ['//server/share', { kind: 'unc', path: '\\\\server\\share' }],
    ['\\\\?\\UNC\\server\\share\\x', { kind: 'unc', path: '\\\\server\\share\\x' }],
    [
      '\\\\wsl$\\Ubuntu\\home\\me\\repo',
      { kind: 'wsl', distro: 'Ubuntu', linuxPath: '/home/me/repo' },
    ],
    [
      '\\\\wsl.localhost\\Ubuntu-24.04\\srv',
      { kind: 'wsl', distro: 'Ubuntu-24.04', linuxPath: '/srv' },
    ],
    ['\\\\WSL.LOCALHOST\\Ubuntu', { kind: 'wsl', distro: 'Ubuntu', linuxPath: '/' }],
    ['//wsl$/Ubuntu/home/me', { kind: 'wsl', distro: 'Ubuntu', linuxPath: '/home/me' }],
    [
      '\\\\?\\UNC\\wsl.localhost\\Ubuntu\\tmp',
      { kind: 'wsl', distro: 'Ubuntu', linuxPath: '/tmp' },
    ],
    ['/home/me/repo', { kind: 'posix', path: '/home/me/repo' }],
  ];
  for (const [input, expected] of cases) {
    test(`classifies ${input}`, () => {
      expect<ClassifiedPath>(classifyPath(input)).toEqual(expected);
    });
  }

  for (const bad of [
    'repo',
    'C:repo',
    '',
    '\\\\.\\pipe\\x',
    '\\\\server',
    '\\\\wsl$\\bad name\\x',
  ]) {
    test(`refuses ${JSON.stringify(bad)}`, () => {
      expect(() => classifyPath(bad)).toThrow(PathError);
    });
  }
});

describe('toWslUnc', () => {
  test('builds a \\\\wsl.localhost path that classifies back to the same distro path', () => {
    const unc = toWslUnc('Ubuntu', '/home/me/repo');
    expect(unc).toBe('\\\\wsl.localhost\\Ubuntu\\home\\me\\repo');
    expect<ClassifiedPath>(classifyPath(unc)).toEqual({
      kind: 'wsl',
      distro: 'Ubuntu',
      linuxPath: '/home/me/repo',
    });
  });

  test('rejects relative linux paths and invalid distro names', () => {
    expect(() => toWslUnc('Ubuntu', 'home/me')).toThrow(PathError);
    expect(() => toWslUnc('bad name', '/x')).toThrow(PathError);
  });
});

describe('decodeWslOutput', () => {
  const text = 'Ubuntu\r\ndocker-desktop\r\n';
  const expected = 'Ubuntu\ndocker-desktop\n';

  test('UTF-16LE without BOM', () => {
    expect(decodeWslOutput(Buffer.from(text, 'utf16le'))).toBe(expected);
  });

  test('UTF-16LE with BOM', () => {
    const bytes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
    expect(decodeWslOutput(bytes)).toBe(expected);
  });

  test('UTF-8 with and without BOM', () => {
    expect(decodeWslOutput(Buffer.from('Linux 6.6\n', 'utf8'))).toBe('Linux 6.6\n');
    const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('ok\r\n', 'utf8')]);
    expect(decodeWslOutput(bom)).toBe('ok\n');
  });

  test('empty output', () => {
    expect(decodeWslOutput(new Uint8Array())).toBe('');
  });
});

describe('parseDistroNames', () => {
  test('keeps valid distro names and drops blank or prose lines', () => {
    const out =
      'Ubuntu\n* bad\ndocker-desktop\n\nWindows Subsystem for Linux has no installed distributions.\n';
    expect(parseDistroNames(out)).toEqual(['Ubuntu', 'docker-desktop']);
  });

  test('parses the captured wsl.exe --list --quiet bytes from this machine (S2.3)', () => {
    const raw = readFileSync(join(import.meta.dir, 'fixtures', 'wsl-list-quiet.bin'));
    // This machine's only distro is docker-desktop (see findings-wsl.md); Ubuntu is the AC5 manual target.
    expect(parseDistroNames(decodeWslOutput(raw))).toContain('docker-desktop');
  });
});
