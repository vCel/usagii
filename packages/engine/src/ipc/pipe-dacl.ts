import { dlopen, FFIType, ptr, toArrayBuffer } from 'bun:ffi';

/**
 * @primitive Pipe DACL hardening (`packages/engine/src/ipc/pipe-dacl.ts`, engine IPC layer)
 * @invariants
 * - Bun/libuv create named pipes with the default descriptor, which grants read access to
 *   Everyone (WD) and Anonymous (AN) and full access to Administrators (BA). `secureListeningPipe`
 *   replaces it right after `listen()` with the protected owner-only DACL
 *   `D:P(A;;GA;;;SY)(A;;GA;;;<current user SID>)`: no Everyone, Users, Authenticated Users,
 *   Anonymous or Administrators entries.
 * - The descriptor belongs to the pipe, not one instance, so it holds for every instance libuv
 *   creates later (verified by reading it back after many connections).
 * - Applying it opens one short-lived client handle to the pipe (servers see one empty
 *   connection). The result is read back and checked; any failure throws `PipeDaclError` and the
 *   caller must refuse to serve (fail closed).
 * - SDDL prints some well-known SIDs as two-letter aliases (the built-in Administrator account, RID 500,
 *   as `LA`: GitHub's hosted runner runs as it). Verification therefore compares the read-back against the
 *   trustees Windows itself prints for the requested SID (`printedUserTrustee`), never a hand-written alias
 *   table, and still requires exactly two trustees: `SY` and the current user.
 * - Only Windows named pipes are affected; elsewhere the functions are no-ops.
 * @consumers `EnginePipeServer` (v1), `AhpPipeTransport` (`-ahp-v1`), `PrivateKeyPipeServer`
 *   (`-private-v1`); packages/engine/test/pipe-dacl.test.ts.
 */

export class PipeDaclError extends Error {
  constructor(readonly code: string) {
    super(`pipe DACL ${code}`);
    this.name = 'PipeDaclError';
  }
}

const READ_CONTROL = 0x0002_0000;
const WRITE_DAC = 0x0004_0000;
const TOKEN_QUERY = 0x8;
const TOKEN_USER = 1;
const OPEN_EXISTING = 3;
const SDDL_REVISION_1 = 1;
const DACL_SECURITY_INFORMATION = 0x4;
const PROTECTED_DACL_SECURITY_INFORMATION = 0x8000_0000;
const SID_RE = /^S-1-\d+(?:-\d+)+$/;

interface Win32 {
  k32: {
    CreateFileW(
      name: Uint8Array | ReturnType<typeof ptr>,
      access: number,
      share: number,
      security: null,
      creation: number,
      flags: number,
      template: null,
    ): bigint | number;
    CloseHandle(handle: bigint): number;
    GetLastError(): number;
    GetCurrentProcess(): bigint | number;
    LocalFree(memory: bigint): bigint | number;
  };
  adv: {
    OpenProcessToken(process: bigint, access: number, out: ReturnType<typeof ptr>): number;
    GetTokenInformation(
      token: bigint,
      cls: number,
      buffer: ReturnType<typeof ptr>,
      length: number,
      returned: ReturnType<typeof ptr>,
    ): number;
    ConvertSidToStringSidW(sid: bigint, out: ReturnType<typeof ptr>): number;
    ConvertStringSecurityDescriptorToSecurityDescriptorW(
      sddl: ReturnType<typeof ptr>,
      revision: number,
      out: ReturnType<typeof ptr>,
      size: null,
    ): number;
    SetKernelObjectSecurity(handle: bigint, info: number, descriptor: bigint): number;
    GetKernelObjectSecurity(
      handle: bigint,
      info: number,
      buffer: ReturnType<typeof ptr>,
      length: number,
      needed: ReturnType<typeof ptr>,
    ): number;
    ConvertSecurityDescriptorToStringSecurityDescriptorW(
      descriptor: ReturnType<typeof ptr>,
      revision: number,
      info: number,
      out: ReturnType<typeof ptr>,
      length: ReturnType<typeof ptr>,
    ): number;
  };
}

let win32: Win32 | undefined;

function load(): Win32 {
  if (win32) return win32;
  const k32 = dlopen('kernel32.dll', {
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
      returns: FFIType.i64,
    },
    CloseHandle: { args: [FFIType.i64], returns: FFIType.i32 },
    GetLastError: { args: [], returns: FFIType.u32 },
    GetCurrentProcess: { args: [], returns: FFIType.i64 },
    LocalFree: { args: [FFIType.i64], returns: FFIType.i64 },
  });
  const adv = dlopen('advapi32.dll', {
    OpenProcessToken: { args: [FFIType.i64, FFIType.u32, FFIType.ptr], returns: FFIType.i32 },
    GetTokenInformation: {
      args: [FFIType.i64, FFIType.u32, FFIType.ptr, FFIType.u32, FFIType.ptr],
      returns: FFIType.i32,
    },
    ConvertSidToStringSidW: { args: [FFIType.i64, FFIType.ptr], returns: FFIType.i32 },
    ConvertStringSecurityDescriptorToSecurityDescriptorW: {
      args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr],
      returns: FFIType.i32,
    },
    SetKernelObjectSecurity: {
      args: [FFIType.i64, FFIType.u32, FFIType.i64],
      returns: FFIType.i32,
    },
    GetKernelObjectSecurity: {
      args: [FFIType.i64, FFIType.u32, FFIType.ptr, FFIType.u32, FFIType.ptr],
      returns: FFIType.i32,
    },
    ConvertSecurityDescriptorToStringSecurityDescriptorW: {
      args: [FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.ptr],
      returns: FFIType.i32,
    },
  });
  win32 = {
    k32: k32.symbols as unknown as Win32['k32'],
    adv: adv.symbols as unknown as Win32['adv'],
  };
  return win32;
}

const wide = (text: string) => Buffer.from(`${text}\0`, 'utf16le');

/** Reads a LocalAlloc'd NUL-terminated UTF-16 string and frees it. */
function takeWide(address: bigint, maxChars = 8192): string {
  const { k32 } = load();
  try {
    const bytes = new Uint8Array(toArrayBuffer(Number(address) as never, 0, maxChars * 2));
    let end = 0;
    while (end + 1 < bytes.length && (bytes[end] !== 0 || bytes[end + 1] !== 0)) end += 2;
    return Buffer.from(bytes.subarray(0, end)).toString('utf16le');
  } finally {
    k32.LocalFree(address);
  }
}

function openPipe(path: string, access: number): bigint {
  const { k32 } = load();
  const handle = BigInt(
    k32.CreateFileW(ptr(wide(path)), access >>> 0, 0, null, OPEN_EXISTING, 0, null),
  );
  if (handle === -1n || handle === 0n) {
    throw new PipeDaclError(`open_failed_${k32.GetLastError()}`);
  }
  return handle;
}

/** The current process's user SID (`S-1-5-21-…`). */
export function currentProcessSid(): string {
  const { k32, adv } = load();
  const tokenOut = new BigUint64Array(1);
  if (!adv.OpenProcessToken(BigInt(k32.GetCurrentProcess()), TOKEN_QUERY, ptr(tokenOut))) {
    throw new PipeDaclError('token_unavailable');
  }
  const token = tokenOut[0] as bigint;
  try {
    const buffer = new Uint8Array(512);
    const returned = new Uint32Array(1);
    if (!adv.GetTokenInformation(token, TOKEN_USER, ptr(buffer), buffer.length, ptr(returned))) {
      throw new PipeDaclError('token_user_unavailable');
    }
    const sidAddress = new DataView(buffer.buffer).getBigUint64(0, true);
    const out = new BigUint64Array(1);
    if (!adv.ConvertSidToStringSidW(sidAddress, ptr(out)))
      throw new PipeDaclError('sid_conversion');
    const sid = takeWide(out[0] as bigint, 256);
    if (!SID_RE.test(sid)) throw new PipeDaclError('sid_format');
    return sid;
  } finally {
    k32.CloseHandle(token);
  }
}

/** Protected DACL granting generic-all to LocalSystem and `sid` only. */
export function ownerOnlySddl(sid: string): string {
  if (!SID_RE.test(sid)) throw new PipeDaclError('sid_format');
  return `D:P(A;;GA;;;SY)(A;;GA;;;${sid})`;
}

/** Reads the pipe's DACL as SDDL (opens one short-lived client handle). */
export function readPipeDacl(pipePath: string): string {
  const { k32, adv } = load();
  const handle = openPipe(pipePath, READ_CONTROL);
  try {
    const descriptor = new Uint8Array(8192);
    const needed = new Uint32Array(1);
    if (
      !adv.GetKernelObjectSecurity(
        handle,
        DACL_SECURITY_INFORMATION,
        ptr(descriptor),
        descriptor.length,
        ptr(needed),
      )
    ) {
      throw new PipeDaclError(`read_failed_${k32.GetLastError()}`);
    }
    const out = new BigUint64Array(1);
    const length = new Uint32Array(1);
    if (
      !adv.ConvertSecurityDescriptorToStringSecurityDescriptorW(
        ptr(descriptor),
        SDDL_REVISION_1,
        DACL_SECURITY_INFORMATION,
        ptr(out),
        ptr(length),
      )
    ) {
      throw new PipeDaclError('sddl_conversion');
    }
    return takeWide(out[0] as bigint);
  } finally {
    k32.CloseHandle(handle);
  }
}

/** Replaces the pipe's DACL with `sddl` (opens one short-lived client handle). */
export function applyPipeDacl(pipePath: string, sddl: string): void {
  const { k32, adv } = load();
  const handle = openPipe(pipePath, READ_CONTROL | WRITE_DAC);
  try {
    const out = new BigUint64Array(1);
    if (
      !adv.ConvertStringSecurityDescriptorToSecurityDescriptorW(
        ptr(wide(sddl)),
        SDDL_REVISION_1,
        ptr(out),
        null,
      )
    ) {
      throw new PipeDaclError('sddl_invalid');
    }
    const descriptor = out[0] as bigint;
    try {
      const info = (DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION) >>> 0;
      if (!adv.SetKernelObjectSecurity(handle, info, descriptor)) {
        throw new PipeDaclError(`set_failed_${k32.GetLastError()}`);
      }
    } finally {
      k32.LocalFree(descriptor);
    }
  } finally {
    k32.CloseHandle(handle);
  }
}

/** Trustees named in a DACL SDDL string, e.g. `['SY', 'S-1-5-21-…']`. */
export function daclTrustees(sddl: string): string[] {
  return [...sddl.matchAll(/\(([^)]*)\)/g)].map((m) => (m[1] as string).split(';')[5] ?? '');
}

/** Trustees Windows itself prints for `sddl` (it aliases some well-known SIDs, e.g. RID 500 -> `LA`). */
export function canonicalTrustees(sddl: string): string[] {
  const { k32, adv } = load();
  const created = new BigUint64Array(1);
  if (
    !adv.ConvertStringSecurityDescriptorToSecurityDescriptorW(
      ptr(wide(sddl)),
      SDDL_REVISION_1,
      ptr(created),
      null,
    )
  ) {
    throw new PipeDaclError('sddl_invalid');
  }
  const descriptor = created[0] as bigint;
  try {
    const out = new BigUint64Array(1);
    const length = new Uint32Array(1);
    if (
      !adv.ConvertSecurityDescriptorToStringSecurityDescriptorW(
        Number(descriptor) as never,
        SDDL_REVISION_1,
        DACL_SECURITY_INFORMATION,
        ptr(out),
        ptr(length),
      )
    ) {
      throw new PipeDaclError('sddl_conversion');
    }
    return daclTrustees(takeWide(out[0] as bigint));
  } finally {
    k32.LocalFree(descriptor);
  }
}

/**
 * How a DACL read-back names the user `sid`: the SID itself, or the alias Windows prints for it. Off
 * Windows there is no aliasing, so it is `sid`.
 */
export function printedUserTrustee(sid: string): string {
  if (process.platform !== 'win32') return sid;
  const printed = canonicalTrustees(ownerOnlySddl(sid)).filter((trustee) => trustee !== 'SY');
  if (printed.length !== 1) throw new PipeDaclError('sddl_conversion');
  return printed[0] as string;
}

/**
 * True when the DACL is protected and names exactly LocalSystem and the user: `sid`, or `printedSid`, the
 * form the OS prints for it. `printedSid` defaults to `printedUserTrustee(sid)`; it is a parameter so the
 * rule is testable on any OS.
 */
export function isOwnerOnlyDacl(
  sddl: string,
  sid: string,
  printedSid: string = printedUserTrustee(sid),
): boolean {
  if (!sddl.startsWith('D:P')) return false;
  const trustees = daclTrustees(sddl);
  if (trustees.length !== 2 || !trustees.includes('SY')) return false;
  const user = trustees.find((trustee) => trustee !== 'SY');
  return user !== undefined && (user === sid || user === printedSid);
}

/**
 * Applies and verifies the owner-only DACL on a listening Windows pipe. Throws `PipeDaclError`
 * on any failure; callers must then stop serving.
 */
export function secureListeningPipe(pipePath: string): void {
  if (process.platform !== 'win32') return;
  const sid = currentProcessSid();
  applyPipeDacl(pipePath, ownerOnlySddl(sid));
  const applied = readPipeDacl(pipePath);
  if (!isOwnerOnlyDacl(applied, sid)) throw new PipeDaclError('verify_failed');
}
