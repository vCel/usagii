import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { subagentProfileSchema } from '@usagii/shared';
import { inspectContainedPermissionPaths } from '../src/adapters/acp/acp-adapter';
import { TurnCheckpointStore } from '../src/checkpoints/turn-checkpoint-store';
import { extractOutlineFallback } from '../src/context/ast-ledger';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';
import { createTurnStore } from '../src/db/turn-store';
import { resolveEditorconfigEol } from '../src/git/line-endings';
import {
  buildWslRealpathArgs,
  resolveCanonicalWorktreeKey,
  resolveCanonicalWorktreeKeyDetailed,
  worktreeKeysOverlap,
} from '../src/git/worktree-key';
import { AgentHookRunner } from '../src/orchestrator/agent-hook-runner';
import {
  buildWslAutoVerifyKillScript,
  createProcessRunnerExec,
} from '../src/orchestrator/auto-verify';
import {
  evaluatePermissionRules,
  permissionCallFromAcpToolCall,
} from '../src/security/permission-rules';

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe('PR #49 review fixes', () => {
  test('subagentProfileSchema migrates legacy allowedTools into strict toolPolicies', () => {
    const parsed = subagentProfileSchema.parse({
      id: 'custom-reader',
      name: 'Custom Reader',
      role: 'Reads only selected files',
      harnessId: 'inherit',
      providerId: 'openrouter',
      modelId: 'default',
      reasoningEffort: 'low',
      workspaceMode: 'read_only',
      allowedTools: ['read_file', 'grep_search'],
      maxTurns: 4,
    });
    expect(parsed.toolPolicies?.read_file).toBe('allow');
    expect(parsed.toolPolicies?.grep_search).toBe('allow');
    expect(parsed.toolPolicies?.write_file).toBe('deny');
    expect(parsed.toolPolicies?.run_command).toBe('deny');
    expect('allowedTools' in parsed).toBe(false);
  });

  test('permissionCallFromAcpToolCall evaluates rawInput.paths and flags truncation as opaque', () => {
    const call = permissionCallFromAcpToolCall(
      {
        title: 'Edit files',
        kind: 'edit',
        rawInput: { paths: ['src/ok.ts', 'secrets/key.pem'] },
      },
      '/repo',
    );
    const verdict = evaluatePermissionRules(
      [{ id: 'r1', decision: 'deny', matcher: 'Edit(secrets/**)', scope: 'project' }],
      call,
    );
    expect(verdict.decision).toBe('deny');

    const manyPaths = Array.from({ length: 300 }, (_, i) => `src/f${i}.ts`);
    const truncatedCall = permissionCallFromAcpToolCall(
      { title: 'Mass edit', kind: 'edit', rawInput: { paths: manyPaths } },
      '/repo',
    );
    expect(truncatedCall.opaque).toBe(true);
    const truncatedVerdict = evaluatePermissionRules(
      [{ id: 'r2', decision: 'deny', matcher: 'Edit(secrets/**)', scope: 'project' }],
      truncatedCall,
    );
    expect(truncatedVerdict.decision).toBe('ask');
  });

  test('inspectContainedPermissionPaths detects >32 distinct contained paths', () => {
    const root = makeTempDir('usagii-acp-paths-');
    const paths = Array.from({ length: 33 }, (_, i) => join(root, `file-${i}.txt`));
    const inspected = inspectContainedPermissionPaths(root, { rawInput: { paths } });
    expect(inspected.truncated).toBe(true);
    expect(inspected.paths.length).toBe(32);

    const exact32 = inspectContainedPermissionPaths(root, {
      rawInput: { paths: paths.slice(0, 32) },
    });
    expect(exact32.truncated).toBe(false);
    expect(exact32.paths.length).toBe(32);
  });

  test('AgentHookRunner does not misclassify descriptive read title containing "command" as a write', () => {
    const profile = subagentProfileSchema.parse({
      id: 'explore',
      name: 'Explore',
      role: 'Read-only exploration',
      roleKind: 'explore',
      harnessId: 'inherit',
      providerId: 'openrouter',
      modelId: 'default',
      reasoningEffort: 'low',
      workspaceMode: 'read_only',
      maxTurns: 4,
    });
    const runner = new AgentHookRunner({ profile, cwd: tmpdir(), sandboxPolicy: 'read-only' });
    expect(runner.checkBuiltins('read', 'permission', 'Read src/command.ts').allowed).toBe(true);
    expect(runner.checkBuiltins('execute', 'permission', 'Run command').allowed).toBe(false);
    expect(runner.checkBuiltins('other', 'permission', 'Bash: rm -rf /').allowed).toBe(false);
  });

  test('buildWslAutoVerifyKillScript generates valid POSIX sh syntax', () => {
    const script = buildWslAutoVerifyKillScript('test-token-123');
    expect(script).toContain('\n');
    expect(script).not.toContain('do; ');
    if (process.platform !== 'win32') {
      const check = Bun.spawnSync(['sh', '-n', '-c', script], { stdout: 'pipe', stderr: 'pipe' });
      expect(check.exitCode).toBe(0);
    }
  });

  test.if(process.platform === 'linux')(
    'buildWslAutoVerifyKillScript never confirms a sweep when the matcher itself fails',
    () => {
      const script = buildWslAutoVerifyKillScript(`tok-${process.pid}-${Date.now()}`);
      // A working grep with no tagged process left confirms the sweep.
      expect(Bun.spawnSync(['sh', '-c', script]).exitCode).toBe(0);
      // A grep that cannot run (status 2) must not read as "no tagged process".
      const bin = mkdtempSync(join(tmpdir(), 'usagii-fake-grep-'));
      const fake = join(bin, 'grep');
      writeFileSync(fake, '#!/bin/sh\nexit 2\n');
      chmodSync(fake, 0o755);
      const broken = Bun.spawnSync(['sh', '-c', script], {
        env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}` },
      });
      expect(broken.exitCode).not.toBe(0);
    },
  );

  test('extractOutlineFallback ignores closing brace inside regex literal', () => {
    const src = 'function f(value: string) { return /[}]/.test(value); }\n';
    const symbols = extractOutlineFallback('regex.ts', src);
    const fn = symbols.find((s) => s.name === 'f');
    expect(fn).toBeDefined();
    expect(fn?.startIndex).toBe(0);
    expect(fn?.endIndex).toBe(src.trimEnd().length);
  });

  test('TurnStore openTurns sees turn.ended past the first 128 journal events', async () => {
    const db = new Database(':memory:', { strict: true });
    db.run('PRAGMA foreign_keys = ON');
    runMigrations(db, MIGRATIONS);
    const store = createTurnStore(db, () => Date.now());
    const created = await store.createThread({
      principalId: 'u1',
      title: 'Long thread',
      commandId: 'c-create',
    });
    const t1 = await store.startTurn({
      principalId: 'u1',
      threadId: created.threadId,
      commandId: 'c-t1',
      presetId: 'builder',
      route: 'fake',
      prompt: 'hi',
    });
    let offset = 0;
    for (let i = 0; i < 135; i += 1) {
      await store.appendText({
        principalId: 'u1',
        threadId: created.threadId,
        turnId: t1.turnId,
        commandId: `c-txt-${i}`,
        startByte: offset,
        text: 'a',
      });
      offset += 1;
    }
    await store.finishTurn({
      principalId: 'u1',
      threadId: created.threadId,
      turnId: t1.turnId,
      commandId: 'c-end-1',
      status: 'completed',
      needsReview: false,
      reason: 'completed',
      usage: null,
    });
    await store.startTurn({
      principalId: 'u1',
      threadId: created.threadId,
      commandId: 'c-t2',
      presetId: 'builder',
      route: 'fake',
      prompt: 'next',
    });
    const row = db
      .query<{ status: string; needs_review: number }, [string]>(
        'SELECT status, needs_review FROM turn WHERE turn_id = ?1',
      )
      .get(t1.turnId);
    expect(row?.status).toBe('completed');
    expect(row?.needs_review).toBe(0);
  });

  test('TurnCheckpointStore refuses final-entry symlink on legacy restore and does not delete target', () => {
    if (process.platform === 'win32') return;
    const root = makeTempDir('usagii-legacy-symlink-');
    const store = new TurnCheckpointStore();
    const notes = join(root, 'notes.txt');
    const draft = join(root, 'draft.txt');
    writeFileSync(notes, 'important notes');
    store.capturePreEdit({
      threadId: 'th-1',
      turnId: 'turn-1',
      worktreeRoot: root,
      filePath: draft,
    });
    symlinkSync(notes, draft);
    const res = store.rewindFromTurn({
      threadId: 'th-1',
      turnId: 'turn-1',
      worktreeRoot: root,
    });
    expect(res.rewound).toBe(false);
    expect(res.skippedFiles).toContain('draft.txt');
    expect(existsSync(notes)).toBe(true);
    expect(readFileSync(notes, 'utf8')).toBe('important notes');
    expect(store.hasOpenRewindAttempt(root, 'th-1')).toBe(true);
  });

  test('resolveEditorconfigEol blocks symlink escape, supports ..cache dir, and stops on unset', () => {
    if (process.platform === 'win32') return;
    const outer = makeTempDir('usagii-ec-outer-');
    const root = join(outer, 'repo');
    const sub = join(root, '..cache', 'nested');
    mkdirSync(sub, { recursive: true });
    writeFileSync(join(outer, 'secret.ec'), '[*]\nend_of_line = crlf\n');
    writeFileSync(join(root, '.editorconfig'), 'root = true\n[*]\nend_of_line = crlf\n');
    const targetFile = join(sub, 'new.txt');

    const {
      existsSync: ex,
      lstatSync: ls,
      readFileSync: rf,
      realpathSync: rp,
      statSync: st,
    } = require('node:fs') as typeof import('node:fs');
    const fsPort = {
      existsSync: ex,
      lstatSync: ls,
      readFileSync: rf,
      realpathSync: rp,
      statSync: st,
    };

    // `..cache` is a valid in-worktree directory and inherits root `.editorconfig`.
    expect(resolveEditorconfigEol(root, targetFile, fsPort)).toBe('crlf');

    // `end_of_line = unset` in child stops inheritance from root.
    writeFileSync(join(sub, '.editorconfig'), '[*]\nend_of_line = unset\n');
    expect(resolveEditorconfigEol(root, targetFile, fsPort)).toBeNull();

    // Symlinked `.editorconfig` pointing outside worktree is ignored.
    rmSync(join(sub, '.editorconfig'));
    rmSync(join(root, '.editorconfig'));
    symlinkSync(join(outer, 'secret.ec'), join(sub, '.editorconfig'));
    expect(resolveEditorconfigEol(root, targetFile, fsPort)).toBeNull();
  });

  test('resolveCanonicalWorktreeKey resolves WSL symlinks within distro while keeping distros distinct', async () => {
    const resolver = async (_distro: string, linuxPath: string): Promise<string | null> => {
      if (linuxPath === '/home/dev/link-repo') return '/home/dev/real-repo';
      return linuxPath;
    };
    const a = await resolveCanonicalWorktreeKey('\\\\wsl$\\Ubuntu\\home\\dev\\link-repo', {
      resolveWslRealpath: resolver,
    });
    const b = await resolveCanonicalWorktreeKey('\\\\wsl$\\Ubuntu\\home\\dev\\real-repo', {
      resolveWslRealpath: resolver,
    });
    const c = await resolveCanonicalWorktreeKey('\\\\wsl$\\Debian\\home\\dev\\real-repo', {
      resolveWslRealpath: resolver,
    });
    expect(a).toBe('wsl:ubuntu:/home/dev/real-repo');
    expect(a).toBe(b);
    expect(a).not.toBe(c);

    const unresolved = await resolveCanonicalWorktreeKeyDetailed(
      '\\\\wsl$\\Ubuntu\\home\\dev\\link-repo',
      { resolveWslRealpath: async () => null },
    );
    expect(unresolved.wslUnresolvedDistro).toBe('ubuntu');
  });

  test('default WSL realpath probe passes a shell-metacharacter path verbatim as one --exec argv entry', async () => {
    const hostile = '/home/dev/x;$(touch /tmp/pwn)`id`\'q"&|<>*';
    const calls: Array<readonly string[]> = [];
    const runWsl = async (args: readonly string[]): Promise<string | null> => {
      calls.push(args);
      return `${hostile}\n`;
    };
    const detailed = await resolveCanonicalWorktreeKeyDetailed(hostile, {
      distro: 'Ubuntu',
      runWsl,
    });
    expect(calls).toEqual([['-d', 'Ubuntu', '--exec', 'realpath', hostile]]);
    // Never the shell-mediated `--` command mode.
    expect(calls[0]?.indexOf('--exec')).toBe(2);
    expect(detailed.key).toBe(`wsl:ubuntu:${hostile}`);
    expect(detailed.wslUnresolvedDistro).toBeUndefined();

    const viaUnc = await resolveCanonicalWorktreeKey('\\\\wsl$\\Ubuntu\\home\\dev\\$(id);`x`', {
      runWsl,
    });
    expect(calls[1]).toEqual(['-d', 'Ubuntu', '--exec', 'realpath', '/home/dev/$(id);`x`']);
    expect(viaUnc).toBe(`wsl:ubuntu:${hostile}`);
  });

  test('default WSL realpath probe keeps significant whitespace in the resolved directory name', async () => {
    const runWsl = async (args: readonly string[]): Promise<string | null> => `${args[4]}\n`;
    const parent = await resolveCanonicalWorktreeKeyDetailed('/home/dev/repo ', {
      distro: 'Ubuntu',
      runWsl,
    });
    expect(parent.key).toBe('wsl:ubuntu:/home/dev/repo ');
    expect(parent.wslUnresolvedDistro).toBeUndefined();
    const child = await resolveCanonicalWorktreeKeyDetailed('/home/dev/repo /sub', {
      distro: 'Ubuntu',
      runWsl,
    });
    expect(worktreeKeysOverlap(parent.key, child.key)).toBe(true);
    const leading = await resolveCanonicalWorktreeKey('/home/dev/ repo', {
      distro: 'Ubuntu',
      runWsl: async () => '/home/dev/ repo\n',
    });
    expect(leading).toBe('wsl:ubuntu:/home/dev/ repo');
  });

  test('default WSL realpath probe never runs for a non-absolute or option-like path', async () => {
    expect(buildWslRealpathArgs('Ubuntu', '-e')).toBeNull();
    expect(buildWslRealpathArgs('Ubuntu', 'rel/path')).toBeNull();
    expect(buildWslRealpathArgs('-x', '/home')).toBeNull();
    expect(buildWslRealpathArgs('Ubuntu', '/home/a\0b')).toBeNull();
  });

  test('extractOutlineFallback does not treat identifier "of" or postfix "++" as a regex prefix spanning into next function', () => {
    for (const src of [
      'function f(of) { return of / 2; } function g() { return 4 / 2; }\n',
      'function f(x) { x++ / 2; } function g() { return 4 / 2; }\n',
      'function f(x) { x-- / 2; } function g() { return 4 / 2; }\n',
    ]) {
      const symbols = extractOutlineFallback('div.js', src);
      const fnF = symbols.find((s) => s.name === 'f');
      expect(fnF).toBeDefined();
      // Either omitted (fail closed -> unsupported_span) or bounded strictly to f, never g.
      if (fnF?.endIndex !== undefined) {
        expect(fnF.endIndex).toBeLessThanOrEqual(src.indexOf('function g'));
      }
    }
  });

  test('TurnCheckpointStore clears orphan .jsonl journals before starting a new rewind attempt', () => {
    const root = makeTempDir('usagii-orphan-journal-');
    const store = new TurnCheckpointStore();
    const target = join(root, 'a.txt');
    writeFileSync(target, 'v1\n', 'utf8');
    store.capturePreEdit({
      threadId: 'th-orphan',
      turnId: 't1',
      worktreeRoot: root,
      filePath: target,
    });
    writeFileSync(target, 'v2\n', 'utf8');
    // Plant an orphan `.jsonl` with no `.json` header marking `a.txt` already done.
    const rewindsDir = join(root, '.usagii', 'checkpoints', 'rewinds');
    mkdirSync(rewindsDir, { recursive: true });
    writeFileSync(
      join(rewindsDir, 'th-orphan.jsonl'),
      `${JSON.stringify({ attemptId: 'old-attempt', op: 'done', path: 'a.txt' })}\n`,
      'utf8',
    );
    const res = store.rewindFromTurn({ threadId: 'th-orphan', turnId: 't1', worktreeRoot: root });
    expect(res.rewound).toBe(true);
    expect(res.restoredFiles).toContain('a.txt');
    expect(readFileSync(target, 'utf8')).toBe('v1\n');
  });

  test('extractOutlineFallback distinguishes TypeScript postfix ! from prefix ! before /', () => {
    const postfix = 'function f(x?: number) { return x! / 2; } function g() { return 4 / 2; }';
    const postfixSymbols = extractOutlineFallback('postfix.ts', postfix);
    const fnPostfix = postfixSymbols.find((s) => s.name === 'f');
    expect(fnPostfix?.endIndex).toBe(postfix.indexOf('} function g') + 1);

    const prefix = 'function f(s: string) { return !/}/.test(s); } function g() { return 1; }';
    const prefixSymbols = extractOutlineFallback('prefix.ts', prefix);
    const fnPrefix = prefixSymbols.find((s) => s.name === 'f');
    expect(fnPrefix?.endIndex).toBe(prefix.indexOf('} function g') + 1);

    const ambiguous =
      'function f(x?: () => number) { return x()! / 2; } function g() { return 4 / 2; }';
    const ambiguousSymbols = extractOutlineFallback('ambiguous.ts', ambiguous);
    const fnAmbiguous = ambiguousSymbols.find((s) => s.name === 'f');
    expect(fnAmbiguous).toBeDefined();
    if (fnAmbiguous?.endIndex !== undefined) {
      expect(fnAmbiguous.endIndex).toBeLessThanOrEqual(ambiguous.indexOf('function g'));
    }

    // Division `/` must not be confused with a completed regex literal before prefix `!`.
    const divThenPrefixBang = "function f(x) { return x / !/}/.test('new'); }";
    const divSymbols = extractOutlineFallback('div-bang.js', divThenPrefixBang);
    expect(divSymbols.find((s) => s.name === 'f')?.endIndex).toBe(divThenPrefixBang.length);

    // Unicode line terminators (U+2028 / U+2029) separate statements, so `!` on the next line is prefix.
    const lsPrefixBang = "function f(x) { x\u2028 !/}/.test('new'); }";
    const lsSymbols = extractOutlineFallback('ls-bang.js', lsPrefixBang);
    expect(lsSymbols.find((s) => s.name === 'f')?.endIndex).toBe(lsPrefixBang.length);

    // Go line comments end only at LF, not U+2028/U+2029.
    const goComment = 'package main\nfunc f() { // note\u2028 }\n println("new")\n}\n';
    const goSymbols = extractOutlineFallback('a.go', goComment);
    expect(goSymbols.find((s) => s.name === 'f')?.endIndex).toBe(goComment.lastIndexOf('}') + 1);
  });

  test('createProcessRunnerExec forwards USAGII_AUTO_VERIFY_RUN_ID via WSLENV on WSL roots', async () => {
    let capturedEnv: Record<string, string | undefined> | undefined;
    const fakeRunner = {
      spawnManaged(input: { env?: Record<string, string | undefined> }) {
        capturedEnv = input.env;
        const handlers = new Map<string, (...args: unknown[]) => void>();
        const proc = {
          pid: undefined,
          stdout: null,
          stderr: null,
          once(event: string, fn: (...args: unknown[]) => void) {
            handlers.set(event, fn);
            if (event === 'close') {
              queueMicrotask(() => fn(0));
            }
          },
        };
        return { process: proc, job: undefined };
      },
    };
    const exec = createProcessRunnerExec(fakeRunner as never, {
      WSLENV: 'EXISTING_VAR/u',
    });
    const result = await exec({
      command: 'echo ok',
      worktreeRoot: '\\\\wsl$\\Ubuntu\\home\\dev\\repo',
      timeoutMs: 5_000,
    });
    expect(result.exitCode).toBe(0);
    expect(capturedEnv?.USAGII_AUTO_VERIFY_RUN_ID).toMatch(/^usagii-verify-/);
    expect(capturedEnv?.WSLENV).toBe('EXISTING_VAR/u:USAGII_AUTO_VERIFY_RUN_ID');
  });
});
