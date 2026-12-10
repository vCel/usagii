/**
 * @primitive windowsCmdExe (trusted Windows command interpreter path)
 * @invariants Returns `<system directory>\cmd.exe`, where the system directory comes from
 * `GetSystemDirectoryW` (kernel32), never from `ComSpec`, `SystemRoot`, `windir`, `PATH` or the
 * working directory: an environment value would let whoever sets it choose the program that runs
 * every `.cmd`/`.bat` shim, and a bare `cmd.exe` is searched in the spawn cwd (an untrusted
 * worktree) first. Falls back to `C:\Windows\System32\cmd.exe` off Windows (never spawned there)
 * or if the call fails. Resolved once and cached.
 * @consumers `ProcessRunner.spawnManaged` (`.cmd`/`.bat` shims), `createProcessRunnerExec`
 * (Auto-Verify on Windows roots), `acp/probe.ts` (`runCliCommand` shims),
 * `packages/engine/test/windows-cmd.test.ts`
 */
import { dlopen, FFIType, ptr } from 'bun:ffi';

const FALLBACK_SYSTEM_DIR = 'C:\\Windows\\System32';

let cached: string | undefined;

/** Reads the system directory through kernel32; `null` when unavailable. */
function querySystemDirectory(): string | null {
  if (process.platform !== 'win32') return null;
  try {
    const k32 = dlopen('kernel32.dll', {
      GetSystemDirectoryW: { args: [FFIType.ptr, FFIType.u32], returns: FFIType.u32 },
    });
    try {
      const buf = new Uint16Array(520);
      const len = k32.symbols.GetSystemDirectoryW(ptr(buf), buf.length);
      if (len === 0 || len >= buf.length) return null;
      const dir = String.fromCharCode(...buf.subarray(0, len));
      return /^[A-Za-z]:\\/.test(dir) ? dir : null;
    } finally {
      k32.close();
    }
  } catch {
    return null;
  }
}

function cmdExeIn(systemDir: string | null): string {
  return `${(systemDir ?? FALLBACK_SYSTEM_DIR).replace(/\\+$/, '')}\\cmd.exe`;
}

/**
 * `<system directory>\cmd.exe`, independent of the environment. `query` replaces the kernel32
 * lookup (tests only) and bypasses the cache.
 */
export function windowsCmdExe(query?: () => string | null): string {
  if (query) return cmdExeIn(query());
  cached ??= cmdExeIn(querySystemDirectory());
  return cached;
}
