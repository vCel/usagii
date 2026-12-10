import { describe, expect, test } from 'bun:test';
import {
  ALLOWED_GIT_EXECUTABLES,
  defaultGitExec,
  GitService,
  GitServiceError,
  patchTouchesOnly,
  runCappedProcess,
} from '../src/git/service';

describe('GitService hunk patch guard & exec hardening', () => {
  const ok = '--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1,2 +1,2 @@\n-old\n+new\n ctx\n';

  test('accepts patches that only touch filePath (incl. body lines that look like headers)', () => {
    expect(patchTouchesOnly(ok, 'src/app.ts')).toBe(true);
    expect(patchTouchesOnly(ok, 'src\\app.ts')).toBe(true);
    const tricky =
      'diff --git a/src/app.ts b/src/app.ts\nindex 1..2 100644\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1,1 +1,1 @@\n--- a/other.ts\n++++ b/other.ts\n';
    expect(patchTouchesOnly(tricky, 'src/app.ts')).toBe(true);
    const newFile =
      'diff --git a/src/app.ts b/src/app.ts\nnew file mode 100644\n--- /dev/null\n+++ b/src/app.ts\n@@ -0,0 +1 @@\n+x\n';
    expect(patchTouchesOnly(newFile, 'src/app.ts')).toBe(true);
    const quoted = '--- "a/sp ace.ts"\n+++ "b/sp ace.ts"\n@@ -1 +1 @@\n-a\n+b\n';
    expect(patchTouchesOnly(quoted, 'sp ace.ts')).toBe(true);
  });

  test('rejects patches reaching other files, renames, symlinks, binaries, malformed bodies', () => {
    const other = `${ok}--- a/.git/hooks/pre-commit\n+++ b/.git/hooks/pre-commit\n@@ -0,0 +1 @@\n+evil\n`;
    expect(patchTouchesOnly(other, 'src/app.ts')).toBe(false);
    expect(patchTouchesOnly(ok, 'src/other.ts')).toBe(false);
    expect(patchTouchesOnly('--- a/src/app.ts\n+++ b/src/app.ts\n', 'src/app.ts')).toBe(true);
    expect(patchTouchesOnly('@@ -1 +1 @@\n-a\n+b\n', 'src/app.ts')).toBe(false);
    expect(
      patchTouchesOnly(
        'diff --git a/src/app.ts b/src/app.ts\nrename from src/app.ts\nrename to x.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n',
        'src/app.ts',
      ),
    ).toBe(false);
    expect(
      patchTouchesOnly(
        'diff --git a/src/app.ts b/src/app.ts\nnew mode 120000\n--- a/src/app.ts\n+++ b/src/app.ts\n',
        'src/app.ts',
      ),
    ).toBe(false);
    expect(patchTouchesOnly(`${ok}garbage\n`, 'src/app.ts')).toBe(true);
    expect(
      patchTouchesOnly(
        '--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1,1 +1,1 @@\n-a\n+b\n+c\n',
        'src/app.ts',
      ),
    ).toBe(false);
    expect(patchTouchesOnly(ok, '../etc/passwd')).toBe(false);
  });

  test('applyHunk refuses a patch that touches a different file and never runs git apply', async () => {
    const calls: string[][] = [];
    const git = new GitService({
      execGit: async (argv) => {
        calls.push([...argv]);
        return {
          exitCode: 0,
          stdout: argv.includes('rev-parse') ? 'f'.repeat(40) : '',
          stderr: '',
        };
      },
    });
    const version = await git.computeIndexVersion('C:\\repo\\usagii');
    await expect(
      git.applyHunk({
        repoPath: 'C:\\repo\\usagii',
        mode: 'stage_hunk',
        filePath: 'src/app.ts',
        hunkPatch: '--- a/secret.ts\n+++ b/secret.ts\n@@ -1 +1 @@\n-a\n+b\n',
        expectedIndexVersion: version,
      }),
    ).rejects.toBeInstanceOf(GitServiceError);
    expect(calls.some((c) => c.includes('apply'))).toBe(false);
  });

  test('commit uses the long mutating timeout and every runGit passes an output cap', async () => {
    const opts: Array<{ argv: readonly string[]; timeoutMs?: number; maxOutputBytes?: number }> =
      [];
    const git = new GitService({
      execGit: async (argv, options) => {
        opts.push({ argv, timeoutMs: options?.timeoutMs, maxOutputBytes: options?.maxOutputBytes });
        return {
          exitCode: 0,
          stdout: argv.includes('rev-parse') ? 'f'.repeat(40) : '',
          stderr: '',
        };
      },
    });
    const version = await git.computeIndexVersion('C:\\repo\\usagii');
    await git.commit({ repoPath: 'C:\\repo\\usagii', message: 'm', expectedIndexVersion: version });
    const commit = opts.find((o) => o.argv.includes('commit'));
    expect(commit?.timeoutMs).toBe(120_000);
    expect(opts.every((o) => Number.isFinite(o.maxOutputBytes))).toBe(true);
  });

  test('runCappedProcess fails (not truncates) when stdout exceeds the cap, and settles on timeout', async () => {
    await expect(
      runCappedProcess([process.execPath, '-e', 'process.stdout.write("x".repeat(5000))'], {
        maxOutputBytes: 100,
      }),
    ).rejects.toBeInstanceOf(GitServiceError);

    const started = Date.now();
    await expect(
      runCappedProcess([process.execPath, '-e', 'setTimeout(() => {}, 60000)'], { timeoutMs: 200 }),
    ).rejects.toBeInstanceOf(GitServiceError);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  test('runCappedProcess with truncateOverflow keeps the head, cut at a line boundary', async () => {
    const res = await runCappedProcess(
      [
        process.execPath,
        '-e',
        'for (let i = 0; i < 2000; i++) process.stdout.write(`line ${i}\\n`)',
      ],
      { maxOutputBytes: 100, truncateOverflow: true },
    );
    expect(res.truncated).toBe(true);
    expect(res.exitCode).toBe(0);
    expect(res.stdout.length).toBeLessThanOrEqual(100);
    expect(res.stdout.startsWith('line 0\n')).toBe(true);
    expect(res.stdout.endsWith('\n')).toBe(true);

    // Output under the cap is untouched and not flagged.
    const small = await runCappedProcess(
      [process.execPath, '-e', 'process.stdout.write("ok\\n")'],
      {
        maxOutputBytes: 100,
        truncateOverflow: true,
      },
    );
    expect(small.truncated).toBeUndefined();
    expect(small.stdout).toBe('ok\n');
  });

  test('defaultGitExec only starts git.exe, wsl.exe or git, never a caller-chosen program', async () => {
    expect([...ALLOWED_GIT_EXECUTABLES].sort()).toEqual(['git', 'git.exe', 'wsl.exe']);
    for (const argv of [
      [process.execPath, '-e', 'process.exit(0)'],
      ['cmd.exe', '/c', 'echo pwned'],
      ['powershell.exe', '-c', 'echo pwned'],
      ['C:\\Windows\\System32\\git.exe', 'status'],
      ['--version'],
      [],
    ]) {
      await expect(defaultGitExec(argv)).rejects.toBeInstanceOf(GitServiceError);
    }
  });
});
