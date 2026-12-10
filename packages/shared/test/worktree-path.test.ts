import { describe, expect, test } from 'bun:test';
import { decodeMessage, gitRelativePathSchema, hasWorktreeRelativeShape } from '../src';
import { isRelativeWorktreePath } from '../src/turn-protocol';

const HEX = '0123456789abcdef'.repeat(4);
const OUTSIDE = [
  '../outside',
  'src/../../outside',
  'src\\..\\..\\outside',
  '/etc/passwd',
  '\\\\server\\share',
  'C:\\Windows\\win.ini',
  'c:relative',
  'src/\0evil.ts',
  '   ',
];

function frame(type: string, payload: Record<string, unknown>) {
  return { v: 1, id: 'req-1', type, payload };
}

/** Every m4 request field that names a path inside a worktree, built around one `rel` value. */
const PATH_FRAMES: readonly [string, (rel: string) => Record<string, unknown>][] = [
  ['explorer.list', (rel) => ({ rootPath: 'C:\\repo', relPath: rel })],
  ['explorer.read', (rel) => ({ rootPath: 'C:\\repo', relPath: rel })],
  ['git.diff', (rel) => ({ repoPath: 'C:\\repo', staged: false, filePath: rel })],
  ['git.log', (rel) => ({ repoPath: 'C:\\repo', filePath: rel })],
  ['git.blame', (rel) => ({ repoPath: 'C:\\repo', filePath: rel })],
  [
    'git.hunk.apply',
    (rel) => ({
      repoPath: 'C:\\repo',
      mode: 'stage_file',
      filePath: rel,
      expectedIndexVersion: HEX,
    }),
  ],
  ['workspace.openExternal', (rel) => ({ worktreeRoot: 'C:\\repo', relPath: rel })],
];

describe('worktree-relative wire paths', () => {
  test('the shared predicate accepts relative paths and rejects escapes, roots and NUL', () => {
    for (const ok of ['src/a.ts', 'a', 'dir\\b.txt', 'a..b/c', '.hidden']) {
      expect(hasWorktreeRelativeShape(ok)).toBe(true);
    }
    for (const bad of [...OUTSIDE, '']) {
      expect(hasWorktreeRelativeShape(bad)).toBe(false);
    }
  });

  test('rewind and git contract paths reject NUL bytes', () => {
    expect(isRelativeWorktreePath('src/a.ts')).toBe(true);
    expect(isRelativeWorktreePath('src/a\0.ts')).toBe(false);
    expect(gitRelativePathSchema.safeParse('src/a.ts').success).toBe(true);
    expect(gitRelativePathSchema.safeParse('src/a\0.ts').success).toBe(false);
  });

  test('explorer, git and openExternal frames accept worktree-relative paths', () => {
    for (const [type, build] of PATH_FRAMES) {
      expect(() => decodeMessage(frame(type, build('src/a.ts')))).not.toThrow();
    }
    // `''` names the worktree root where the field is optional.
    for (const type of ['explorer.list', 'git.diff', 'git.log', 'workspace.openExternal']) {
      const build = PATH_FRAMES.find(([t]) => t === type)?.[1];
      expect(build).toBeDefined();
      if (build) expect(() => decodeMessage(frame(type, build('')))).not.toThrow();
    }
  });

  test('explorer, git and openExternal frames reject paths that leave the worktree', () => {
    for (const [type, build] of PATH_FRAMES) {
      for (const rel of OUTSIDE) {
        expect(() => decodeMessage(frame(type, build(rel)))).toThrow();
      }
    }
    for (const type of ['explorer.read', 'git.blame', 'git.hunk.apply']) {
      const build = PATH_FRAMES.find(([t]) => t === type)?.[1];
      if (build) expect(() => decodeMessage(frame(type, build('')))).toThrow();
    }
  });
});
