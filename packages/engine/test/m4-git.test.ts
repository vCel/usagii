import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseUnifiedDiff } from '../src/git/diff-parser';
import { listWorktreeDirectory, readWorktreeFilePreview } from '../src/git/explorer';
import { GitService } from '../src/git/service';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    if (existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('M4 Diff Parser, GitService & Contained Explorer', () => {
  test('parseUnifiedDiff handles multi-file hunks, binary diffs, renames, and line numbers', () => {
    const sample = [
      'diff --git a/old.ts b/new.ts',
      'similarity index 90%',
      'rename from old.ts',
      'rename to new.ts',
      '--- a/old.ts',
      '+++ b/new.ts',
      '@@ -1,3 +1,4 @@',
      ' line1',
      '-line2',
      '+line2-updated',
      '+line2-extra',
      ' line3',
      'diff --git a/bin.png b/bin.png',
      'new file mode 100644',
      'Binary files /dev/null and b/bin.png differ',
    ].join('\n');

    const files = parseUnifiedDiff(sample);
    expect(files.length).toBe(2);
    expect(files[0]).toMatchObject({
      oldPath: 'old.ts',
      newPath: 'new.ts',
      status: 'renamed',
      isBinary: false,
      addedCount: 2,
      removedCount: 1,
    });
    expect(files[0]?.hunks.length).toBe(1);
    expect(files[0]?.hunks[0]?.lines).toEqual([
      { kind: 'context', oldLine: 1, newLine: 1, text: 'line1' },
      { kind: 'del', oldLine: 2, newLine: null, text: 'line2' },
      { kind: 'add', oldLine: null, newLine: 2, text: 'line2-updated' },
      { kind: 'add', oldLine: null, newLine: 3, text: 'line2-extra' },
      { kind: 'context', oldLine: 3, newLine: 4, text: 'line3' },
    ]);
    expect(files[1]).toMatchObject({
      newPath: 'bin.png',
      status: 'added',
      isBinary: true,
    });
    expect(parseUnifiedDiff('   \n')).toEqual([]);
  });

  test('routes WSL repos strictly through wsl.exe --exec git without ever invoking git.exe', async () => {
    const calls: string[][] = [];
    const git = new GitService({
      execGit: async (argv) => {
        calls.push([...argv]);
        if (argv.includes('status')) {
          return {
            exitCode: 0,
            stdout:
              '# branch.head main\u0000# branch.oid 0123456789abcdef\u00001 .M N... 100644 100644 100644 a a src/app.ts\u0000',
            stderr: '',
          };
        }
        if (argv.includes('rev-parse')) {
          return { exitCode: 0, stdout: '0123456789abcdef\n', stderr: '' };
        }
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    });

    const st = await git.getStatus('\\\\wsl.localhost\\Ubuntu-24.04\\home\\dev\\project');
    expect(st.envKind).toBe('wsl');
    expect(st.branch).toBe('main');
    expect(st.entries).toEqual([{ path: 'src/app.ts', indexStatus: '.', worktreeStatus: 'M' }]);
    for (const argv of calls) {
      expect(argv[0]).toBe('wsl.exe');
      expect(argv).not.toContain('git.exe');
    }
  });

  test('contained worktree explorer skips .git/node_modules, detects binary files, and blocks traversal', () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-m4-exp-'));
    tempDirs.push(dir);
    mkdirSync(join(dir, '.git'));
    mkdirSync(join(dir, 'node_modules'));
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src', 'hello.ts'), 'export const x = 1;\n', 'utf8');
    writeFileSync(join(dir, 'data.bin'), Buffer.from([1, 2, 0, 4]));

    const rootEntries = listWorktreeDirectory(dir);
    expect(rootEntries.map((e) => e.name)).toEqual(['src', 'data.bin']);
    const srcEntries = listWorktreeDirectory(dir, 'src');
    expect(srcEntries.map((e) => e.relPath)).toEqual(['src/hello.ts']);

    expect(readWorktreeFilePreview(dir, 'src/hello.ts')).toEqual({
      isBinary: false,
      truncated: false,
      content: 'export const x = 1;\n',
    });
    expect(readWorktreeFilePreview(dir, 'data.bin')).toEqual({
      isBinary: true,
      truncated: false,
      content: '',
    });

    expect(() => listWorktreeDirectory(dir, '..\\outside')).toThrow();
    expect(() => readWorktreeFilePreview(dir, '')).toThrow();
  });
});
