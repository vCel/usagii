import { describe, expect, test } from 'bun:test';
import { type GitRoute, resolveGit, toProcessArgv } from '../src/git/which-git';
import { PathError } from '../src/wsl/paths';

const WSL_PATHS = [
  '\\\\wsl$\\Ubuntu\\home\\me\\repo',
  '\\\\wsl.localhost\\Ubuntu\\home\\me\\repo',
  '//wsl$/Ubuntu/home/me/repo',
  '\\\\WSL$\\Ubuntu\\home\\me\\repo',
  '\\\\?\\UNC\\wsl.localhost\\Ubuntu\\home\\me\\repo',
];

describe('resolveGit', () => {
  for (const path of WSL_PATHS) {
    test(`WSL path ${path} runs git inside the distro, never git.exe`, () => {
      const route = resolveGit(path);
      expect<GitRoute>(route).toEqual({
        env: 'wsl',
        distro: 'Ubuntu',
        command: ['git', '-C', '/home/me/repo'],
      });
      const argv = toProcessArgv(route);
      expect(argv[0]).toBe('wsl.exe');
      expect(argv).not.toContain('git.exe');
    });
  }

  test('a Linux-absolute path uses the given default distro', () => {
    expect<GitRoute>(resolveGit('/srv/repo', 'Ubuntu')).toEqual({
      env: 'wsl',
      distro: 'Ubuntu',
      command: ['git', '-C', '/srv/repo'],
    });
  });

  test('a Linux-absolute path without a distro is refused with needs_distro', () => {
    let error: unknown;
    try {
      resolveGit('/srv/repo');
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(PathError);
    expect(error).toMatchObject({ code: 'needs_distro' });
  });

  test('Windows and non-WSL UNC paths run git.exe directly', () => {
    const win = resolveGit('C:\\src\\repo');
    expect<GitRoute>(win).toEqual({ env: 'windows', command: ['git.exe', '-C', 'C:\\src\\repo'] });
    expect(toProcessArgv(win)).toEqual(['git.exe', '-C', 'C:\\src\\repo']);
    expect<GitRoute>(resolveGit('\\\\server\\share\\repo')).toEqual({
      env: 'windows',
      command: ['git.exe', '-C', '\\\\server\\share\\repo'],
    });
  });
});
