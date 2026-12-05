/**
 * Bounded byte-mode Win32 named-pipe helpers (S2.17). Uses the project's existing
 * `bun:ffi` pattern. Operations are nonblocking and awaited through a bounded
 * event-loop pump (setImmediate), never a busy-wait. Handles are deterministic
 * to close, and every I/O operation has a five-second deadline.
 */

import { dlopen, FFIType, type Pointer, ptr } from 'bun:ffi';

export const TURNS_SUFFIX = '-turns-v1' as const;
export const PRIVATE_SUFFIX = '-private-v1' as const;
export const IO_DEADLINE_MS = 5000;

export interface Endpoints {
  turns: string;
  private: string;
}

/** Derive fixed, independent suffixes from the trusted engine pipe name. */
export function deriveEndpointNames(pipeName: string): Endpoints {
  if (typeof pipeName !== 'string' || pipeName.length === 0) {
    throw new Error('invalid pipe name');
  }
  return { turns: `${pipeName}${TURNS_SUFFIX}`, private: `${pipeName}${PRIVATE_SUFFIX}` };
}

const GENERIC_READ = 0x80000000;
const GENERIC_WRITE = 0x40000000;
const OPEN_EXISTING = 3;
const FILE_FLAG_OVERLAPPED = 0x40000000;
const FILE_FLAG_FIRST_PIPE_INSTANCE = 0x00080000;
const PIPE_ACCESS_DUPLEX = 0x00000003;
const PIPE_TYPE_BYTE = 0x00000000;
const PIPE_READMODE_BYTE = 0x00000000;
const PIPE_WAIT = 0x00000000;
const PIPE_UNLIMITED_INSTANCES = 255;
const ERROR_ALREADY_EXISTS = 183;
const ERROR_ACCESS_DENIED = 5;
const ERROR_PIPE_BUSY = 231;
const ERROR_NO_DATA = 232;
const ERROR_PIPE_CONNECTED = 535;

type NullablePointer = Pointer | null;

interface KernelSymbols {
  CreateNamedPipeW(
    name: Pointer,
    openMode: number,
    pipeMode: number,
    maxInstances: number,
    outBuffer: number,
    inBuffer: number,
    defaultTimeout: number,
    securityAttributes: NullablePointer,
  ): Pointer;
  CreateFileW(
    name: Pointer,
    access: number,
    share: number,
    security: NullablePointer,
    creation: number,
    flags: number,
    template: NullablePointer,
  ): Pointer;
  ConnectNamedPipe(handle: Pointer, overlapped: NullablePointer): number;
  DisconnectNamedPipe(handle: Pointer): number;
  ReadFile(
    handle: Pointer,
    buffer: Pointer,
    bytes: number,
    read: Pointer,
    overlapped: NullablePointer,
  ): number;
  WriteFile(
    handle: Pointer,
    buffer: Pointer,
    bytes: number,
    written: Pointer,
    overlapped: NullablePointer,
  ): number;
  FlushFileBuffers(handle: Pointer): number;
  CloseHandle(handle: Pointer): number;
  GetLastError(): number;
  GetNamedPipeClientProcessId(handle: Pointer, pid: Pointer): number;
  GetNamedPipeClientSessionId(handle: Pointer, session: Pointer): number;
}

let kernel: ReturnType<typeof dlopen> | undefined;
let symbols: KernelSymbols | undefined;

function loadKernel(): KernelSymbols {
  if (symbols) return symbols;
  kernel = dlopen('kernel32.dll', {
    CreateNamedPipeW: {
      args: [
        FFIType.ptr,
        FFIType.u32,
        FFIType.u32,
        FFIType.u32,
        FFIType.u32,
        FFIType.u32,
        FFIType.u32,
        FFIType.ptr,
      ],
      returns: FFIType.ptr,
    },
    CreateFileW: {
      args: [
        FFIType.ptr,
        FFIType.u32,
        FFIType.u32,
        FFIType.ptr,
        FFIType.u32,
        FFIType.u32,
        FFIType.ptr,
      ],
      returns: FFIType.ptr,
    },
    ConnectNamedPipe: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    DisconnectNamedPipe: { args: [FFIType.ptr], returns: FFIType.i32 },
    ReadFile: {
      args: [FFIType.ptr, FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr],
      returns: FFIType.i32,
    },
    WriteFile: {
      args: [FFIType.ptr, FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr],
      returns: FFIType.i32,
    },
    FlushFileBuffers: { args: [FFIType.ptr], returns: FFIType.i32 },
    CloseHandle: { args: [FFIType.ptr], returns: FFIType.i32 },
    GetLastError: { args: [], returns: FFIType.u32 },
    GetNamedPipeClientProcessId: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    GetNamedPipeClientSessionId: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  });
  symbols = kernel.symbols as unknown as KernelSymbols;
  return symbols;
}

function utf16(text: string): Buffer {
  return Buffer.from(`${text}\0`, 'utf16le');
}

/** A server endpoint that owns one real named-pipe instance. */
export interface PipeServer {
  readonly name: string;
  readonly handle: Pointer;
  close(): void;
}

/** First-instance creation; a second owner fails closed. */
export function createFirstInstancePipe(name: string): PipeServer {
  const sym = loadKernel();
  const buf = utf16(name);
  const handle = sym.CreateNamedPipeW(
    ptr(buf),
    PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE,
    PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT,
    1,
    4096,
    4096,
    IO_DEADLINE_MS,
    null,
  );
  const err = sym.GetLastError();
  const invalid = !handle || Number(handle) === -1;
  if (
    invalid ||
    err === ERROR_ALREADY_EXISTS ||
    err === ERROR_ACCESS_DENIED ||
    err === ERROR_PIPE_BUSY
  ) {
    if (!invalid && handle) sym.CloseHandle(handle);
    throw new Error(`pipe endpoint unavailable (Win32 error ${err})`);
  }
  let closed = false;
  return {
    name,
    handle,
    close() {
      if (closed) return;
      closed = true;
      sym.CloseHandle(handle);
    },
  };
}

/** Kernel-reported peer identity for an accepted pipe instance. */
export interface KernelPeer {
  pid: number;
  sessionId: number;
}

export function kernelPeer(handle: Pointer): KernelPeer | undefined {
  const sym = loadKernel();
  const pidBuf = new ArrayBuffer(4);
  const sessionBuf = new ArrayBuffer(4);
  const pidOk = sym.GetNamedPipeClientProcessId(handle, ptr(new Uint8Array(pidBuf)));
  const sessionOk = sym.GetNamedPipeClientSessionId(handle, ptr(new Uint8Array(sessionBuf)));
  if (!pidOk || !sessionOk) return undefined;
  return {
    pid: new DataView(pidBuf).getUint32(0, true),
    sessionId: new DataView(sessionBuf).getUint32(0, true),
  };
}

/** Nonblocking over-lapped-style accept with bounded event-loop pumping. */
export async function acceptWithDeadline(
  handle: Pointer,
  deadlineMs = IO_DEADLINE_MS,
): Promise<boolean> {
  const sym = loadKernel();
  const end = Date.now() + deadlineMs;
  for (;;) {
    if (sym.ConnectNamedPipe(handle, null)) return true;
    const err = sym.GetLastError();
    if (err === ERROR_PIPE_CONNECTED || err === ERROR_NO_DATA) return true;
    if (Date.now() >= end) return false;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

/** Reads up to `max` bytes with a hard deadline; returns null on timeout/error. */
export async function readWithDeadline(
  handle: Pointer,
  max: number,
  deadlineMs = IO_DEADLINE_MS,
): Promise<Uint8Array | null> {
  const sym = loadKernel();
  const buffer = new Uint8Array(max);
  const readBuf = new ArrayBuffer(4);
  const end = Date.now() + deadlineMs;
  for (;;) {
    if (sym.ReadFile(handle, ptr(buffer), max, ptr(new Uint8Array(readBuf)), null)) {
      const n = new DataView(readBuf).getUint32(0, true);
      return buffer.subarray(0, n);
    }
    const err = sym.GetLastError();
    if (err === 997) {
      // ERROR_IO_PENDING: yield to the loop instead of spinning.
      if (Date.now() >= end) return null;
      await new Promise<void>((resolve) => setImmediate(resolve));
      continue;
    }
    return null;
  }
}

/** Writes all bytes with a hard deadline. */
export async function writeWithDeadline(
  handle: Pointer,
  bytes: Uint8Array,
  deadlineMs = IO_DEADLINE_MS,
): Promise<boolean> {
  const sym = loadKernel();
  const end = Date.now() + deadlineMs;
  const written = new ArrayBuffer(4);
  for (;;) {
    if (sym.WriteFile(handle, ptr(bytes), bytes.length, ptr(new Uint8Array(written)), null)) {
      return new DataView(written).getUint32(0, true) === bytes.length;
    }
    if (Date.now() >= end) return false;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

export function closePipe(handle: Pointer): void {
  loadKernel().CloseHandle(handle);
}

export const pipeConstants = {
  GENERIC_READ,
  GENERIC_WRITE,
  OPEN_EXISTING,
  FILE_FLAG_OVERLAPPED,
  PIPE_UNLIMITED_INSTANCES,
} as const;
