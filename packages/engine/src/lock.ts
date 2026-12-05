import { dlopen, FFIType, ptr } from 'bun:ffi';

/** Thrown when another Usagii engine already holds the per-user lock (R3). */
export class EngineLockError extends Error {
  readonly code: 'already_running' | 'lock_failed';

  constructor(code: 'already_running' | 'lock_failed', message: string) {
    super(message);
    this.name = 'EngineLockError';
    this.code = code;
  }
}

export interface EngineLock {
  readonly name: string;
  release(): void;
}

const ERROR_ALREADY_EXISTS = 183;

const kernel32 = dlopen('kernel32.dll', {
  CreateMutexW: {
    args: [FFIType.ptr, FFIType.i32, FFIType.ptr],
    returns: FFIType.ptr,
  },
  GetLastError: {
    args: [],
    returns: FFIType.u32,
  },
  CloseHandle: {
    args: [FFIType.ptr],
    returns: FFIType.i32,
  },
});

function toUtf16Z(text: string): Buffer {
  return Buffer.from(`${text}\0`, 'utf16le');
}

/**
 * Acquires a Windows named mutex via kernel32 CreateMutexW.
 * OS-reclaimed automatically if the owning engine crashes.
 */
export function acquireEngineLock(name: string): EngineLock {
  if (name.length === 0) {
    throw new EngineLockError('lock_failed', 'lock name must not be empty');
  }
  const nameBuf = toUtf16Z(name);
  const handle = kernel32.symbols.CreateMutexW(null, 1, ptr(nameBuf));
  const lastErr = kernel32.symbols.GetLastError();
  if (!handle) {
    throw new EngineLockError('lock_failed', `CreateMutexW failed with Win32 error ${lastErr}`);
  }
  if (lastErr === ERROR_ALREADY_EXISTS) {
    kernel32.symbols.CloseHandle(handle);
    throw new EngineLockError('already_running', `engine lock "${name}" is already held`);
  }

  let released = false;
  return {
    name,
    release() {
      if (released) return;
      released = true;
      kernel32.symbols.CloseHandle(handle);
    },
  };
}
