import { decodeWslOutput } from './decode';
import { parseDistroNames } from './list';
import { assertDistroName } from './paths';

export type WslExecStyle = 'exec' | 'separator';

/** Chosen from `wsl.exe --help` on the dev machine; see findings-wsl.md (S2.3). */
export const WSL_EXEC_STYLE: WslExecStyle = 'exec';

export interface RunResult {
  exitCode: number;
  stdout: Uint8Array;
  stderr: Uint8Array;
}

export type Runner = (argv: readonly string[]) => Promise<RunResult>;

export interface WslDistro {
  name: string;
  running: boolean;
}

export class WslError extends Error {
  readonly code: 'list_failed';
  readonly exitCode: number;

  constructor(code: 'list_failed', exitCode: number) {
    super(`wsl.exe failed with exit code ${exitCode}`);
    this.name = 'WslError';
    this.code = code;
    this.exitCode = exitCode;
  }
}

export const spawnRunner: Runner = async (argv) => {
  const proc = Bun.spawn(['wsl.exe', ...argv], {
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    windowsHide: true,
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).bytes(),
    new Response(proc.stderr).bytes(),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
};

export function buildDistroArgv(
  distro: string,
  command: readonly string[],
  style: WslExecStyle = WSL_EXEC_STYLE,
): string[] {
  assertDistroName(distro);
  if (command.length === 0) {
    throw new Error('command must not be empty');
  }
  return ['-d', distro, style === 'exec' ? '--exec' : '--', ...command];
}

/** Enumerates installed distros (names via `--list --quiet`, so localized headers never matter). */
export async function listDistros(runner: Runner = spawnRunner): Promise<WslDistro[]> {
  const all = await runner(['--list', '--quiet']);
  if (all.exitCode !== 0) {
    throw new WslError('list_failed', all.exitCode);
  }
  const running = await runner(['--list', '--running', '--quiet']);
  const runningNames = new Set(
    running.exitCode === 0 ? parseDistroNames(decodeWslOutput(running.stdout)) : [],
  );
  return parseDistroNames(decodeWslOutput(all.stdout)).map((name) => ({
    name,
    running: runningNames.has(name),
  }));
}

/** Paths in `command` must be Linux paths. */
export async function runInDistro(
  distro: string,
  command: readonly string[],
  runner: Runner = spawnRunner,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const reply = await runner(buildDistroArgv(distro, command));
  return {
    exitCode: reply.exitCode,
    stdout: decodeWslOutput(reply.stdout),
    stderr: decodeWslOutput(reply.stderr),
  };
}
