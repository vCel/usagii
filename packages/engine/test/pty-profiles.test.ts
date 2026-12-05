import { describe, expect, test } from 'bun:test';
import {
  PtyTerminalManager,
  utf8IncompleteTail,
  utf8LeadingContinuation,
} from '../src/pty/manager';
import {
  listAvailableProfiles,
  resolveDefaultShell,
  resolveShell,
  type ShellProbe,
} from '../src/pty/profiles';

const probe = (
  platform: NodeJS.Platform,
  onPath: Record<string, string>,
  files: string[] = [],
  env: Record<string, string> = {},
): ShellProbe => ({
  platform,
  which: (name) => onPath[name] ?? null,
  exists: (path) => files.includes(path),
  env,
});

const WIN_BASE = {
  powershell: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
  cmd: 'C:\\Windows\\System32\\cmd.exe',
  wsl: 'C:\\Windows\\System32\\wsl.exe',
  // The WSL launcher, not Git Bash: must not count as gitbash.
  bash: 'C:\\Windows\\System32\\bash.exe',
};

describe('terminal profiles', () => {
  test('windows: pwsh falls back to Windows PowerShell when PowerShell 7 is missing', () => {
    const p = probe('win32', WIN_BASE);
    expect(resolveShell('pwsh', p)?.profile).toBe('powershell');
    expect(resolveDefaultShell(p)?.profile).toBe('powershell');
    expect(listAvailableProfiles(p)).toEqual({
      available: ['powershell', 'cmd', 'wsl'],
      defaultProfile: 'powershell',
    });
  });

  test('windows: finds PowerShell 7 and Git Bash under Program Files', () => {
    const p = probe(
      'win32',
      WIN_BASE,
      ['C:\\PF\\PowerShell\\7\\pwsh.exe', 'C:\\PF\\Git\\bin\\bash.exe'],
      { ProgramFiles: 'C:\\PF' },
    );
    expect(resolveShell('pwsh', p)?.command[0]).toBe('C:\\PF\\PowerShell\\7\\pwsh.exe');
    expect(resolveShell('gitbash', p)?.command).toEqual([
      'C:\\PF\\Git\\bin\\bash.exe',
      '--login',
      '-i',
    ]);
    expect(listAvailableProfiles(p).available).toEqual([
      'pwsh',
      'powershell',
      'cmd',
      'gitbash',
      'wsl',
    ]);
  });

  test('posix: never offers Windows shells; default follows $SHELL', () => {
    const p = probe(
      'darwin',
      { zsh: '/bin/zsh', bash: '/bin/bash', sh: '/bin/sh', cmd: '/usr/bin/cmd' },
      [],
      { SHELL: '/bin/bash' },
    );
    expect(resolveShell('cmd', p)).toBeNull();
    expect(resolveShell('powershell', p)).toBeNull();
    expect(resolveShell('pwsh', p)).toBeNull();
    expect(resolveShell('bash', p)?.command).toEqual(['/bin/bash', '-l']);
    expect(listAvailableProfiles(p)).toEqual({
      available: ['zsh', 'bash', 'sh'],
      defaultProfile: 'bash',
    });
  });

  test('posix: without $SHELL the first available shell is the default', () => {
    const p = probe('linux', { bash: '/usr/bin/bash', pwsh: '/usr/bin/pwsh' });
    expect(resolveDefaultShell(p)?.profile).toBe('bash');
    expect(listAvailableProfiles(p).available).toEqual(['bash', 'pwsh']);
  });

  test('no shell at all resolves to null instead of guessing', () => {
    expect(resolveDefaultShell(probe('linux', {}))).toBeNull();
    expect(listAvailableProfiles(probe('linux', {})).defaultProfile).toBeNull();
  });

  test('no project: the shell starts in the home folder with the default profile', async () => {
    const spawned: { command: readonly string[]; cwd?: string }[] = [];
    const manager = new PtyTerminalManager({
      baseEnv: { USERPROFILE: 'C:\\Users\\someone', HOME: '/home/someone' },
      probe: probe('win32', WIN_BASE),
      spawnImpl: (command, options) => {
        spawned.push({ command, cwd: options.cwd });
        return {
          pid: undefined,
          terminal: { write() {}, resize() {}, close() {} },
          exited: new Promise<number>(() => {}),
          kill() {},
        };
      },
    });
    const opened = manager.open({ cols: 80, rows: 24 });
    expect(opened.profile).toBe('powershell');
    expect(spawned[0]?.cwd).toBe('C:\\Users\\someone');
    expect(spawned[0]?.command[0]).toBe(WIN_BASE.powershell);
    await manager.close(opened.terminalId);
  });

  test('utf8 boundaries: reads never split a multibyte sequence', () => {
    const euro = new Uint8Array([0x61, 0xe2, 0x82, 0xac]); // "a€"
    expect(utf8IncompleteTail(euro)).toBe(0);
    expect(utf8IncompleteTail(euro.subarray(0, 3))).toBe(2);
    expect(utf8IncompleteTail(euro.subarray(0, 2))).toBe(1);
    expect(utf8LeadingContinuation(euro.subarray(2))).toBe(2);
    expect(utf8LeadingContinuation(euro)).toBe(0);
  });
});
