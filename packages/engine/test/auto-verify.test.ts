import { describe, expect, test } from 'bun:test';
import { type AutoVerifyConfig, autoVerifyResultPayloadSchema } from '@usagii/shared';
import {
  type AutoVerifyExec,
  type AutoVerifyExecInput,
  AutoVerifyRunner,
  MAX_DIAGNOSTIC_CHARS,
} from '../src/orchestrator/auto-verify';

const CONFIG: AutoVerifyConfig = {
  enabled: true,
  command: 'bun test',
  maxRetries: 2,
  timeoutMs: 60_000,
};

function fakeExec(
  results: ReadonlyArray<{ exitCode: number | null; output: string; timedOut?: boolean }>,
) {
  const calls: AutoVerifyExecInput[] = [];
  let i = 0;
  const exec: AutoVerifyExec = async (input) => {
    calls.push(input);
    const r = results[Math.min(i, results.length - 1)];
    i += 1;
    return { exitCode: r?.exitCode ?? 0, output: r?.output ?? '', timedOut: r?.timedOut ?? false };
  };
  return { exec, calls };
}

const run = (
  runner: AutoVerifyRunner,
  attempt: number,
  overrides: Partial<Parameters<AutoVerifyRunner['run']>[0]> = {},
) =>
  runner.run({
    config: CONFIG,
    didMutateFiles: true,
    attempt,
    worktreeRoot: '/home/dev/repo',
    distro: 'Ubuntu',
    ...overrides,
  });

describe('AutoVerifyRunner', () => {
  test('skips (spawns nothing) when the turn was read-only', async () => {
    const { exec, calls } = fakeExec([{ exitCode: 0, output: '' }]);
    const runner = new AutoVerifyRunner({ exec });
    expect(await run(runner, 1, { didMutateFiles: false })).toEqual({
      status: 'skipped',
      reason: 'no_mutation',
    });
    expect(calls).toHaveLength(0);
    expect(AutoVerifyRunner.shouldRun(CONFIG, false)).toBe(false);
  });

  test('skips when disabled or the command is blank', async () => {
    const { exec, calls } = fakeExec([{ exitCode: 0, output: '' }]);
    const runner = new AutoVerifyRunner({ exec });
    expect((await run(runner, 1, { config: { ...CONFIG, enabled: false } })).status).toBe(
      'skipped',
    );
    expect((await run(runner, 1, { config: { ...CONFIG, command: '   ' } })).status).toBe(
      'skipped',
    );
    expect((await run(runner, 1, { config: null })).status).toBe('skipped');
    expect(calls).toHaveLength(0);
  });

  test('runs in the owning environment and collapses exit 0 to a 1-line receipt', async () => {
    const verbose = `${'\u001b[32m✓\u001b[0m some test\n'.repeat(400)} 412 pass\n 0 fail\nRan 412 tests across 40 files. [3.2s]\n`;
    const { exec, calls } = fakeExec([{ exitCode: 0, output: verbose }]);
    let t = 1_000;
    const runner = new AutoVerifyRunner({ exec, now: () => (t += 250) });
    const outcome = await run(runner, 1);
    expect(calls).toEqual([
      { command: 'bun test', worktreeRoot: '/home/dev/repo', distro: 'Ubuntu', timeoutMs: 60_000 },
    ]);
    expect(outcome.status).toBe('passed');
    if (outcome.status !== 'passed') throw new Error('unreachable');
    expect(outcome.payload.passed).toBe(true);
    expect(outcome.payload.summary).not.toContain('\n');
    expect(outcome.payload.summary).toContain('412 pass');
    expect(outcome.payload.summary.length).toBeLessThanOrEqual(512);
    expect(outcome.payload.diagnostics).toBeUndefined();
    expect(outcome.healPrompt).toBeUndefined();
    expect(autoVerifyResultPayloadSchema.safeParse(outcome.payload).success).toBe(true);
  });

  test('non-check commands still get a compact receipt on success', async () => {
    const { exec } = fakeExec([{ exitCode: 0, output: 'lots\nof\noutput\n' }]);
    const outcome = await run(new AutoVerifyRunner({ exec }), 1, {
      config: { ...CONFIG, command: 'bun run check:ui-tokens' },
    });
    expect(outcome.status === 'passed' && outcome.payload.summary).toMatch(
      /^\[check passed \(exit 0\): bun run check:ui-tokens/,
    );
  });

  test('exit 1 triggers self-heal retries up to maxRetries, then settles for review', async () => {
    const failure = `\u001b[31merror\u001b[0m: expected 1 to be 2\n  at foo.test.ts:3\n 1 fail\n`;
    const { exec, calls } = fakeExec([{ exitCode: 1, output: failure }]);
    const runner = new AutoVerifyRunner({ exec });

    const first = await run(runner, 1);
    expect(first.status).toBe('failed');
    if (first.status !== 'failed') throw new Error('unreachable');
    expect(first.payload).toMatchObject({
      passed: false,
      attempt: 1,
      willRetry: true,
      exitCode: 1,
    });
    expect(first.payload.diagnostics).toContain('expected 1 to be 2');
    expect(first.payload.diagnostics).not.toContain('\u001b[');
    expect(first.healPrompt).toContain('bun test');
    expect(first.healPrompt).toContain('self-heal attempt 1 of 2');
    expect(first.healPrompt).toContain('expected 1 to be 2');

    const second = await run(runner, 2);
    expect(second.status === 'failed' && second.payload.willRetry).toBe(true);
    expect(second.status === 'failed' && second.healPrompt).toContain('self-heal attempt 2 of 2');

    const third = await run(runner, 3);
    expect(third.status).toBe('failed');
    if (third.status !== 'failed') throw new Error('unreachable');
    expect(third.payload.willRetry).toBe(false);
    expect(third.healPrompt).toBeUndefined();
    expect(third.payload.summary).toContain('needs review');
    expect(calls).toHaveLength(3);
    expect(autoVerifyResultPayloadSchema.safeParse(third.payload).success).toBe(true);
  });

  test('maxRetries 0 never self-heals', async () => {
    const { exec } = fakeExec([{ exitCode: 2, output: 'boom' }]);
    const outcome = await run(new AutoVerifyRunner({ exec }), 1, {
      config: { ...CONFIG, maxRetries: 0 },
    });
    expect(outcome.status === 'failed' && outcome.payload.willRetry).toBe(false);
    expect(outcome.status === 'failed' && outcome.healPrompt).toBeUndefined();
  });

  test('truncates verbose failure diagnostics and reports timeouts', async () => {
    const huge = `HEAD-MARKER\n${'x'.repeat(50_000)}\nTAIL-MARKER`;
    const { exec } = fakeExec([{ exitCode: null, output: huge, timedOut: true }]);
    const outcome = await run(new AutoVerifyRunner({ exec }), 1);
    if (outcome.status !== 'failed') throw new Error('expected failure');
    expect(outcome.payload.diagnostics?.length).toBeLessThanOrEqual(MAX_DIAGNOSTIC_CHARS + 64);
    expect(outcome.payload.diagnostics).toContain('HEAD-MARKER');
    expect(outcome.payload.diagnostics).toContain('TAIL-MARKER');
    expect(outcome.payload.summary).toContain('timed out');
    expect(outcome.healPrompt).toContain('timed out');
    expect(autoVerifyResultPayloadSchema.safeParse(outcome.payload).success).toBe(true);
  });

  test('a spawn error is a failed attempt, not a throw', async () => {
    const runner = new AutoVerifyRunner({
      exec: async () => {
        throw new Error('ENOENT');
      },
    });
    const outcome = await run(runner, 1);
    expect(outcome.status).toBe('failed');
  });

  test('an aborted turn is skipped', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const { exec, calls } = fakeExec([{ exitCode: 1, output: '' }]);
    expect((await run(new AutoVerifyRunner({ exec }), 1, { signal: ctrl.signal })).status).toBe(
      'skipped',
    );
    expect(calls).toHaveLength(0);
  });
});
