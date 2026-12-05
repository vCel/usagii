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
import { join } from 'node:path';
import { ApprovalPolicyEngine } from '../src/acp/approvals';
import {
  resolveContainedPath,
  WorktreeBroker,
  WorktreeBrokerError,
} from '../src/acp/worktree-broker';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('Slice 2 & 3: Worktree Path Guard & Broker (R9)', () => {
  test('allows contained reads/writes and blocks traversal, UNC, ADS, cross-env, and symlink escapes with zero path leakage', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-wt-guard-'));
    tempDirs.push(dir);
    const outsideDir = mkdtempSync(join(tmpdir(), 'usagii-wt-outside-'));
    tempDirs.push(outsideDir);

    const insideFile = join(dir, 'src', 'hello.txt');
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(insideFile, 'line1\nline2\nline3', 'utf8');
    writeFileSync(join(outsideDir, 'secret.txt'), 'TOP_SECRET', 'utf8');

    // Attempt symlink/junction inside worktree pointing outside root.
    const symlinkTarget = join(dir, 'escape-link');
    let symlinkCreated = false;
    try {
      symlinkSync(outsideDir, symlinkTarget, 'junction');
      symlinkCreated = true;
    } catch {
      symlinkCreated = false;
    }

    const grantedBroker = new WorktreeBroker({
      worktreeRoot: dir,
      authorizeMutation: async () => true,
      maxFileBytes: 128,
    });

    // Valid read with line/limit slicing.
    expect(await grantedBroker.readTextFile({ path: 'src/hello.txt', line: 2, limit: 1 })).toEqual({
      content: 'line2',
    });

    // Valid write inside root.
    await grantedBroker.writeTextFile({ path: 'notes/out.txt', content: 'written' });
    expect(readFileSync(join(dir, 'notes', 'out.txt'), 'utf8')).toBe('written');

    const badPaths = [
      '..\\outside.txt',
      outsideDir,
      `${outsideDir}\\secret.txt`,
      '\\\\evil-server\\share\\file.txt',
      '\\\\?\\C:\\Windows\\System32\\drivers\\etc\\hosts',
      'src\\hello.txt:ads_stream',
      '/etc/passwd',
      'bad\0name.txt',
    ];
    if (symlinkCreated) {
      badPaths.push('escape-link\\secret.txt');
    }

    for (const bad of badPaths) {
      let caught: unknown;
      try {
        resolveContainedPath(dir, bad);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(WorktreeBrokerError);
      expect((caught as WorktreeBrokerError).code).toBe('path_denied');
      // Never embed the offending path or root path in error text.
      expect((caught as Error).message).not.toContain(outsideDir);
      expect((caught as Error).message).not.toContain('evil-server');
    }

    // Write size limit enforcement.
    try {
      await grantedBroker.writeTextFile({ path: 'big.txt', content: 'x'.repeat(256) });
      throw new Error('expected size_limit');
    } catch (err) {
      expect((err as WorktreeBrokerError).code).toBe('size_limit');
    }
  });

  test('enforces mutation approvals for fs/write and terminal/create and bounds terminal output', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-wt-term-'));
    tempDirs.push(dir);

    const deniedBroker = new WorktreeBroker({
      worktreeRoot: dir,
      authorizeMutation: async () => false,
    });
    try {
      await deniedBroker.writeTextFile({ path: 'blocked.txt', content: 'nope' });
      throw new Error('expected approval_denied');
    } catch (err) {
      expect((err as WorktreeBrokerError).code).toBe('approval_denied');
    }
    expect(existsSync(join(dir, 'blocked.txt'))).toBe(false);

    try {
      await deniedBroker.terminalCreate({ command: process.execPath, args: ['-v'] });
      throw new Error('expected approval_denied');
    } catch (err) {
      expect((err as WorktreeBrokerError).code).toBe('approval_denied');
    }

    const allowedBroker = new WorktreeBroker({
      worktreeRoot: dir,
      authorizeMutation: async () => true,
      maxTerminalOutputBytes: 32,
      baseEnv: process.env,
    });
    const created = await allowedBroker.terminalCreate({
      command: process.execPath,
      args: ['-e', 'console.log("0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ")'],
    });
    const exit = await allowedBroker.terminalWaitForExit(created.terminalId);
    expect(exit.exitCode).toBe(0);
    const out = allowedBroker.terminalOutput(created.terminalId);
    expect(out.truncated).toBe(true);
    expect(Buffer.byteLength(out.output, 'utf8')).toBeLessThanOrEqual(32);
    await allowedBroker.disposeAll();
  });

  test('denies .git writes, passes path/command detail to approvals, validates line/limit', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-wt-git-'));
    tempDirs.push(dir);
    mkdirSync(join(dir, '.git', 'hooks'), { recursive: true });
    writeFileSync(join(dir, 'a.txt'), 'l1\nl2', 'utf8');
    const details: Array<string | undefined> = [];
    const broker = new WorktreeBroker({
      worktreeRoot: dir,
      authorizeMutation: async (_kind, _key, detail) => {
        details.push(detail);
        return true;
      },
    });

    for (const bad of ['.git/hooks/pre-commit', '.GIT/config', 'sub/.git', '.git./config']) {
      let caught: unknown;
      try {
        await broker.writeTextFile({ path: bad, content: 'x' });
      } catch (err) {
        caught = err;
      }
      expect((caught as WorktreeBrokerError).code).toBe('path_denied');
    }
    expect(details).toHaveLength(0);

    await broker.writeTextFile({ path: 'src/ok.txt', content: 'x' });
    expect(details[0]?.replaceAll('\\', '/')).toBe('src/ok.txt');

    for (const args of [{ line: 0 }, { line: 1.5 }, { limit: -1 }, { line: Number.NaN }]) {
      let caught: unknown;
      try {
        await broker.readTextFile({ path: 'a.txt', ...args });
      } catch (err) {
        caught = err;
      }
      expect((caught as WorktreeBrokerError).code).toBe('invalid_argument');
    }
  });

  test('terminal cap is race-safe across concurrent creates and keeps byte-exact tail output', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-wt-cap-'));
    tempDirs.push(dir);
    const broker = new WorktreeBroker({
      worktreeRoot: dir,
      authorizeMutation: async () => {
        await new Promise((r) => setTimeout(r, 20));
        return true;
      },
      maxActiveTerminals: 1,
      maxTerminalOutputBytes: 10,
      baseEnv: process.env,
    });
    const results = await Promise.allSettled([
      broker.terminalCreate({
        command: process.execPath,
        args: ['-e', 'process.stdout.write("é".repeat(40))'],
      }),
      broker.terminalCreate({ command: process.execPath, args: ['-v'] }),
    ]);
    const ok = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(ok).toHaveLength(1);
    expect(((rejected[0] as PromiseRejectedResult).reason as WorktreeBrokerError).code).toBe(
      'terminal_limit',
    );
    const { terminalId } = (ok[0] as PromiseFulfilledResult<{ terminalId: string }>).value;
    await broker.terminalWaitForExit(terminalId);
    const out = broker.terminalOutput(terminalId);
    expect(out.truncated).toBe(true);
    expect(out.output.length).toBeGreaterThan(0);
    expect(out.output).not.toContain('�');

    // Exited terminal no longer counts toward the cap.
    const again = await broker.terminalCreate({ command: process.execPath, args: ['-v'] });
    await broker.terminalWaitForExit(again.terminalId);
    await broker.disposeAll();
  });
});

describe('Slice 3: ApprovalPolicyEngine Deny/Ask/Allow & Single-Resolution Latch (R8)', () => {
  test('enforces single-resolution latch, allow_tool_in_thread reuse, stale refusal, and abort/timeout denial', async () => {
    const approvals = new ApprovalPolicyEngine({ defaultMode: 'ask', timeoutMs: 250 });

    const requestedIds: string[] = [];
    const pending1 = approvals.requestApproval(
      {
        threadId: 'th-1',
        turnId: 'turn-1',
        sessionId: 'sess-1',
        toolCallId: 'tc-1',
        toolKey: 'edit:write_file',
        title: 'Write config',
        toolKind: 'edit',
      },
      {
        onRequested: (rec) => requestedIds.push(rec.requestId),
      },
    );

    expect(requestedIds).toHaveLength(1);
    const reqId = requestedIds[0] ?? '';

    // First resolution succeeds.
    const firstResolve = approvals.resolveRequest(reqId, 'allow_tool_in_thread', 'th-1');
    expect(firstResolve.ok).toBe(true);
    expect((await pending1).decision).toBe('allow_tool_in_thread');

    // Reusing / re-resolving the same requestId fails closed.
    const secondResolve = approvals.resolveRequest(reqId, 'reject_once', 'th-1');
    expect(secondResolve).toEqual({ ok: false, code: 'already_resolved' });
    expect(approvals.resolveRequest('unknown-id', 'allow_once', 'th-1')).toEqual({
      ok: false,
      code: 'not_found',
    });

    // Subsequent identical toolKey in same thread is automatically allowed via thread grant.
    const grantedImmediately = await approvals.requestApproval({
      threadId: 'th-1',
      turnId: 'turn-2',
      sessionId: 'sess-1',
      toolCallId: 'tc-2',
      toolKey: 'edit:write_file',
      title: 'Write config 2',
      toolKind: 'edit',
    });
    expect(grantedImmediately.reason).toBe('thread_grant');

    // Timeout denies unanswered requests safely.
    const timedOut = await approvals.requestApproval({
      threadId: 'th-1',
      turnId: 'turn-2',
      sessionId: 'sess-1',
      toolCallId: 'tc-3',
      toolKey: 'exec:bash',
      title: 'Run command',
      toolKind: 'execute',
    });
    expect(timedOut.decision).toBe('reject_once');
    expect(timedOut.reason).toBe('timeout');

    // cancelAllPending denies active requests on stop/switch/shutdown.
    const cancelledPromise = approvals.requestApproval({
      threadId: 'th-1',
      turnId: 'turn-3',
      sessionId: 'sess-1',
      toolCallId: 'tc-4',
      toolKey: 'exec:test',
      title: 'Run test',
      toolKind: 'execute',
    });
    expect(approvals.cancelAllPending('stop')).toBe(1);
    const cancelledRes = await cancelledPromise;
    expect(cancelledRes.decision).toBe('reject_once');
    expect(cancelledRes.reason).toBe('stop');
  });
});
