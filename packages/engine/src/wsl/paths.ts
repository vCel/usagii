/** A path classified by the environment that owns it. */
export type ClassifiedPath =
  | { kind: 'windows'; path: string }
  | { kind: 'unc'; path: string }
  | { kind: 'wsl'; distro: string; linuxPath: string }
  | { kind: 'posix'; path: string };

/** Error codes for path classification and routing. */
export type PathErrorCode = 'unsupported_path' | 'invalid_distro' | 'needs_distro';

/** Raised when a path or distro name cannot be routed. */
export class PathError extends Error {
  readonly code: PathErrorCode;

  constructor(code: PathErrorCode, message: string) {
    super(message);
    this.name = 'PathError';
    this.code = code;
  }
}

/** Valid WSL distro names: no spaces or path separators. */
export const DISTRO_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Throws PathError('invalid_distro') unless `distro` is a valid WSL distro name. */
export function assertDistroName(distro: string): void {
  if (!DISTRO_NAME.test(distro)) {
    throw new PathError('invalid_distro', 'invalid WSL distro name');
  }
}

const WSL_UNC = /^\\\\(?:wsl\$|wsl\.localhost)\\([^\\]+)(\\.*)?$/i;

/**
 * Classifies a Windows, UNC, WSL (`\\wsl$`, `\\wsl.localhost`) or Linux-absolute path.
 * Throws PathError for relative, drive-relative and device paths.
 */
export function classifyPath(input: string): ClassifiedPath {
  if (input.startsWith('/') && !input.startsWith('//')) {
    return { kind: 'posix', path: input };
  }
  let p = input.replaceAll('/', '\\');
  if (/^\\\\[?.]\\UNC\\/i.test(p)) {
    p = `\\\\${p.slice(8)}`;
  } else if (/^\\\\[?.]\\[A-Za-z]:\\/.test(p)) {
    p = p.slice(4);
  } else if (/^\\\\[?.]\\/.test(p)) {
    throw new PathError('unsupported_path', 'device paths are not supported');
  }
  const wsl = WSL_UNC.exec(p);
  if (wsl) {
    const distro = wsl[1] ?? '';
    assertDistroName(distro);
    return { kind: 'wsl', distro, linuxPath: (wsl[2] ?? '\\').replaceAll('\\', '/') };
  }
  if (p.startsWith('\\\\')) {
    if (/^\\\\[^\\]+\\[^\\]+/.test(p)) {
      return { kind: 'unc', path: p };
    }
    throw new PathError('unsupported_path', 'UNC path needs a server and a share');
  }
  if (/^[A-Za-z]:\\/.test(p)) {
    return { kind: 'windows', path: p };
  }
  throw new PathError('unsupported_path', 'path must be absolute');
}

/** Builds the Windows-side `\\wsl.localhost\<distro>\...` path for a Linux-absolute path. */
export function toWslUnc(distro: string, linuxPath: string): string {
  assertDistroName(distro);
  if (!linuxPath.startsWith('/')) {
    throw new PathError('unsupported_path', 'linux path must be absolute');
  }
  return `\\\\wsl.localhost\\${distro}${linuxPath.replaceAll('/', '\\')}`;
}
