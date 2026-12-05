import { classifyPath, PathError } from '../wsl/paths';
import { DbError } from './errors';

/** Drive queries the classifier needs; the real one is `win32DriveProbe`. */
export interface DriveProbe {
  /** GetDriveTypeW for a root such as `C:\`. */
  driveType(root: string): number;
  /** First QueryDosDeviceW target for a drive such as `C:`, or null. */
  dosDevice(drive: string): string | null;
}

/** GetDriveType: fixed media. */
export const DRIVE_FIXED = 3;
/** GetDriveType: remote (network) drive. */
export const DRIVE_REMOTE = 4;

const NETWORK_DEVICE = /^\\Device\\(?:Mup|[A-Za-z]*Redirector)(?:\\|$)/i;
const MAX_SUBST_DEPTH = 8;

/** Throws DbError unless `path` is an absolute path on a fixed local volume (R5, AC4). */
export function assertLocalDbPath(path: string, probe: DriveProbe): void {
  check(path, probe, 0);
}

function check(path: string, probe: DriveProbe, depth: number): void {
  let classified: ReturnType<typeof classifyPath>;
  try {
    classified = classifyPath(path);
  } catch (error) {
    if (error instanceof PathError) {
      throw new DbError('unsupported_path', 'database path must be an absolute local path');
    }
    throw error;
  }
  if (classified.kind === 'wsl') {
    throw new DbError('wsl', 'database path is inside a WSL distro');
  }
  if (classified.kind === 'unc') {
    throw new DbError('unc', 'database path is a UNC network path');
  }
  if (classified.kind === 'posix') {
    throw new DbError('unsupported_path', 'database path must be a Windows path');
  }
  const drive = `${classified.path.slice(0, 1).toUpperCase()}:`;
  const type = probe.driveType(`${drive}\\`);
  const device = probe.dosDevice(drive);
  if (type === DRIVE_REMOTE || (device !== null && NETWORK_DEVICE.test(device))) {
    throw new DbError('network', 'database path is on a network drive');
  }
  if (device?.startsWith('\\??\\')) {
    if (depth >= MAX_SUBST_DEPTH) {
      throw new DbError('unsupported_path', 'too many nested subst drives');
    }
    const target = device.startsWith('\\??\\UNC\\') ? `\\\\${device.slice(8)}` : device.slice(4);
    const resolved = `${target.replace(/\\$/, '')}${classified.path.slice(2)}`;
    try {
      check(resolved, probe, depth + 1);
    } catch (error) {
      if (error instanceof DbError && error.code === 'unc') {
        throw new DbError('network', 'database path is on a subst drive mapped to a network share');
      }
      throw error;
    }
    return;
  }
  if (type !== DRIVE_FIXED) {
    throw new DbError('unsupported_path', 'database must be on a fixed local volume');
  }
}
