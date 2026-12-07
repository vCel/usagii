import { afterEach, describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, parse, relative } from 'node:path';
import { resolveDefaultToolsRootDir, TOOLS_ROOT_MARKER_FILE } from '../src/tools/tool-manager';

const tempDirs: string[] = [];

/**
 * Fixtures live under the temp dir, unless that is on another drive than the cwd: `path.relative` cannot express
 * a relative path across drives (it returns the absolute one), which would make the 'relative path' case below
 * test nothing. CI runners keep the checkout on `D:` and the temp dir on `C:`.
 */
function fixtureBase(): string {
  const sameDrive = parse(tmpdir()).root.toLowerCase() === parse(process.cwd()).root.toLowerCase();
  return sameDrive ? tmpdir() : process.cwd();
}

function makeLocalAppData(): string {
  const dir = mkdtempSync(join(fixtureBase(), 'usagii-tools-root-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('resolveDefaultToolsRootDir', () => {
  test('fresh install -> usagii\\tools and no marker', () => {
    const local = makeLocalAppData();
    const resolved = resolveDefaultToolsRootDir({ LOCALAPPDATA: local });
    expect(resolved).toBe(join(local, 'usagii', 'tools'));
    expect(existsSync(join(local, 'usagii', TOOLS_ROOT_MARKER_FILE))).toBe(false);
  });

  test('writes a sticky marker when the legacy uraura\\tools dir is picked', () => {
    const local = makeLocalAppData();
    const legacy = join(local, 'uraura', 'tools');
    mkdirSync(legacy, { recursive: true });

    expect(resolveDefaultToolsRootDir({ LOCALAPPDATA: local })).toBe(legacy);
    const marker = JSON.parse(
      readFileSync(join(local, 'usagii', TOOLS_ROOT_MARKER_FILE), 'utf8'),
    ) as unknown;
    expect(marker).toEqual({ path: legacy, reason: 'legacy-uraura' });
  });

  test('honors the marker even after usagii\\tools appears', () => {
    const local = makeLocalAppData();
    const legacy = join(local, 'uraura', 'tools');
    mkdirSync(legacy, { recursive: true });
    expect(resolveDefaultToolsRootDir({ LOCALAPPDATA: local })).toBe(legacy);

    mkdirSync(join(local, 'usagii', 'tools'), { recursive: true });
    expect(resolveDefaultToolsRootDir({ LOCALAPPDATA: local })).toBe(legacy);
  });

  test('ignores a stale marker whose path no longer exists', () => {
    const local = makeLocalAppData();
    mkdirSync(join(local, 'usagii'), { recursive: true });
    writeFileSync(
      join(local, 'usagii', TOOLS_ROOT_MARKER_FILE),
      JSON.stringify({ path: join(local, 'gone', 'tools'), reason: 'legacy-uraura' }),
    );
    expect(resolveDefaultToolsRootDir({ LOCALAPPDATA: local })).toBe(
      join(local, 'usagii', 'tools'),
    );
  });

  test.each([
    // Each target exists, so only the trust check can reject it.
    ['a relative path', (local: string) => relative(process.cwd(), join(local, 'tools'))],
    ['an absolute path outside LOCALAPPDATA', (_local: string) => makeLocalAppData()],
    [
      'a path escaping LOCALAPPDATA via ..',
      (local: string) => join(local, '..', basename(makeLocalAppData())),
    ],
  ])('ignores a marker with %s', (_label, pathFor) => {
    const local = makeLocalAppData();
    mkdirSync(join(local, 'tools'), { recursive: true });
    const markerTarget = pathFor(local);
    expect(existsSync(markerTarget)).toBe(true);
    mkdirSync(join(local, 'usagii'), { recursive: true });
    writeFileSync(
      join(local, 'usagii', TOOLS_ROOT_MARKER_FILE),
      JSON.stringify({ path: markerTarget, reason: 'legacy-uraura' }),
    );
    expect(resolveDefaultToolsRootDir({ LOCALAPPDATA: local })).toBe(
      join(local, 'usagii', 'tools'),
    );
  });

  test('honors an absolute marker path under LOCALAPPDATA regardless of case', () => {
    const local = makeLocalAppData();
    const legacy = join(local, 'uraura', 'tools');
    mkdirSync(legacy, { recursive: true });
    mkdirSync(join(local, 'usagii'), { recursive: true });
    const marked = process.platform === 'win32' ? legacy.toUpperCase() : legacy;
    writeFileSync(
      join(local, 'usagii', TOOLS_ROOT_MARKER_FILE),
      JSON.stringify({ path: marked, reason: 'legacy-uraura' }),
    );
    expect(resolveDefaultToolsRootDir({ LOCALAPPDATA: local })).toBe(marked);
  });

  test('ignores a marker whose path is a junction under LOCALAPPDATA pointing outside it', () => {
    const local = makeLocalAppData();
    const outside = makeLocalAppData();
    const link = join(local, 'linked-tools');
    try {
      symlinkSync(outside, link, 'junction');
    } catch {
      // Junctions/symlinks unavailable here (permissions or platform): nothing to verify.
      return;
    }
    mkdirSync(join(local, 'usagii'), { recursive: true });
    writeFileSync(
      join(local, 'usagii', TOOLS_ROOT_MARKER_FILE),
      JSON.stringify({ path: link, reason: 'legacy-uraura' }),
    );
    expect(existsSync(link)).toBe(true);
    expect(resolveDefaultToolsRootDir({ LOCALAPPDATA: local })).toBe(
      join(local, 'usagii', 'tools'),
    );
  });

  test('treats a realpath failure as untrusted', () => {
    const local = makeLocalAppData();
    const legacy = join(local, 'uraura', 'tools');
    mkdirSync(legacy, { recursive: true });
    mkdirSync(join(local, 'usagii'), { recursive: true });
    writeFileSync(
      join(local, 'usagii', TOOLS_ROOT_MARKER_FILE),
      JSON.stringify({ path: join(local, 'custom'), reason: 'legacy-uraura' }),
    );
    mkdirSync(join(local, 'custom'), { recursive: true });
    const resolved = resolveDefaultToolsRootDir(
      { LOCALAPPDATA: local },
      {
        realpath: () => {
          throw new Error('EACCES');
        },
        log: () => {},
      },
    );
    // Marker rejected -> default resolution picks the legacy dir instead of `custom`.
    expect(resolved).toBe(legacy);
  });

  test('ignores a corrupt marker and falls back to the default logic', () => {
    const local = makeLocalAppData();
    mkdirSync(join(local, 'usagii'), { recursive: true });
    writeFileSync(join(local, 'usagii', TOOLS_ROOT_MARKER_FILE), '{not json');
    expect(resolveDefaultToolsRootDir({ LOCALAPPDATA: local })).toBe(
      join(local, 'usagii', 'tools'),
    );
  });

  test('a failed marker write is logged, not thrown, and still returns the legacy dir', () => {
    const local = makeLocalAppData();
    const legacy = join(local, 'uraura', 'tools');
    mkdirSync(legacy, { recursive: true });
    const logs: string[] = [];
    const resolved = resolveDefaultToolsRootDir(
      { LOCALAPPDATA: local },
      {
        writeFile: () => {
          throw new Error('read-only volume');
        },
        log: (m) => logs.push(m),
      },
    );
    expect(resolved).toBe(legacy);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('read-only volume');
  });
});
