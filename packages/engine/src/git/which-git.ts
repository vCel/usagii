import { buildDistroArgv } from '../wsl/cli';
import { classifyPath, PathError } from '../wsl/paths';

/** A WSL path never yields `git.exe` (blueprint §9 rule 6). */
export type GitRoute =
  | { env: 'windows'; command: string[] }
  | { env: 'wsl'; distro: string; command: string[] };

export function resolveGit(repoPath: string, defaultDistro?: string): GitRoute {
  const path = classifyPath(repoPath);
  switch (path.kind) {
    case 'wsl':
      return { env: 'wsl', distro: path.distro, command: ['git', '-C', path.linuxPath] };
    case 'posix':
      if (defaultDistro === undefined) {
        throw new PathError('needs_distro', 'a Linux path needs a distro');
      }
      return { env: 'wsl', distro: defaultDistro, command: ['git', '-C', path.path] };
    case 'windows':
    case 'unc':
      return { env: 'windows', command: ['git.exe', '-C', path.path] };
  }
}

export function toProcessArgv(route: GitRoute): string[] {
  return route.env === 'wsl'
    ? ['wsl.exe', ...buildDistroArgv(route.distro, route.command)]
    : route.command;
}
