import { describe, expect, test } from 'bun:test';
import {
  buildDistroArgv,
  listDistros,
  type Runner,
  type RunResult,
  runInDistro,
  spawnRunner,
  WSL_EXEC_STYLE,
  type WslDistro,
} from '../src/wsl/cli';
import { decodeWslOutput } from '../src/wsl/decode';
import { parseDistroNames } from '../src/wsl/list';
import { PathError } from '../src/wsl/paths';

function fakeRunner(responses: Record<string, RunResult>) {
  const calls: string[][] = [];
  const runner: Runner = async (argv) => {
    calls.push([...argv]);
    const reply = responses[argv.join(' ')];
    if (!reply) throw new Error(`unexpected argv: ${argv.join(' ')}`);
    return reply;
  };
  return { runner, calls };
}

function result(exitCode: number, stdout: Uint8Array): RunResult {
  return { exitCode, stdout, stderr: new Uint8Array() };
}

const utf16 = (text: string) => Buffer.from(text, 'utf16le');

describe('buildDistroArgv', () => {
  test('exec style', () => {
    expect(buildDistroArgv('Ubuntu', ['git', 'status'], 'exec')).toEqual([
      '-d',
      'Ubuntu',
      '--exec',
      'git',
      'status',
    ]);
  });

  test('separator style', () => {
    expect(buildDistroArgv('Ubuntu', ['git', 'status'], 'separator')).toEqual([
      '-d',
      'Ubuntu',
      '--',
      'git',
      'status',
    ]);
  });

  test('the default style is the one recorded in findings-wsl.md', () => {
    expect(buildDistroArgv('Ubuntu', ['uname'])).toEqual(
      buildDistroArgv('Ubuntu', ['uname'], WSL_EXEC_STYLE),
    );
  });

  test('rejects an invalid distro name and an empty command', () => {
    expect(() => buildDistroArgv('bad name', ['x'])).toThrow(PathError);
    expect(() => buildDistroArgv('Ubuntu', [])).toThrow('command must not be empty');
  });
});

describe('listDistros', () => {
  test('lists distros and marks the running ones', async () => {
    const { runner, calls } = fakeRunner({
      '--list --quiet': result(0, utf16('Ubuntu\r\ndocker-desktop\r\n')),
      '--list --running --quiet': result(0, utf16('Ubuntu\r\n')),
    });
    expect<WslDistro[]>(await listDistros(runner)).toEqual([
      { name: 'Ubuntu', running: true },
      { name: 'docker-desktop', running: false },
    ]);
    expect(calls).toEqual([
      ['--list', '--quiet'],
      ['--list', '--running', '--quiet'],
    ]);
  });

  test('treats a failing running-query as no running distros', async () => {
    const { runner } = fakeRunner({
      '--list --quiet': result(0, utf16('Ubuntu\r\n')),
      '--list --running --quiet': result(1, utf16('There are no running distributions.\r\n')),
    });
    expect<WslDistro[]>(await listDistros(runner)).toEqual([{ name: 'Ubuntu', running: false }]);
  });

  test('throws WslError list_failed when listing fails', async () => {
    const { runner } = fakeRunner({ '--list --quiet': result(4294967295, new Uint8Array()) });
    await expect(listDistros(runner)).rejects.toMatchObject({
      name: 'WslError',
      code: 'list_failed',
    });
  });
});

describe('runInDistro', () => {
  test('routes the command through wsl.exe -d and decodes UTF-8 output', async () => {
    const argv = buildDistroArgv('Ubuntu', ['uname', '-s']);
    const { runner } = fakeRunner({ [argv.join(' ')]: result(0, Buffer.from('Linux\n', 'utf8')) });
    expect(await runInDistro('Ubuntu', ['uname', '-s'], runner)).toEqual({
      exitCode: 0,
      stdout: 'Linux\n',
      stderr: '',
    });
  });
});

test.skipIf(process.platform !== 'win32')(
  'spawnRunner runs the real wsl.exe',
  async () => {
    const reply = await spawnRunner(['--list', '--quiet']);
    expect(reply.exitCode).toBe(0);
    // Which distros exist depends on the machine (a hosted CI runner has WSL but none); what must hold is
    // that the real UTF-16 output decodes into clean names.
    const names = parseDistroNames(decodeWslOutput(reply.stdout));
    for (const name of names) {
      expect(name.length).toBeGreaterThan(0);
      expect(name).not.toContain('\u0000');
    }
  },
  30_000,
);
