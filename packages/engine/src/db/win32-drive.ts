import { dlopen, FFIType } from 'bun:ffi';
import type { DriveProbe } from './paths';

function load() {
  return dlopen('kernel32.dll', {
    GetDriveTypeW: { args: [FFIType.ptr], returns: FFIType.u32 },
    QueryDosDeviceW: { args: [FFIType.ptr, FFIType.ptr, FFIType.u32], returns: FFIType.u32 },
  });
}

let kernel32: ReturnType<typeof load> | undefined;

function symbols() {
  kernel32 ??= load();
  return kernel32.symbols;
}

function wide(text: string): Buffer {
  return Buffer.from(`${text}\u0000`, 'utf16le');
}

const TARGET_CHARS = 1024;

/** Real drive probe through kernel32 (GetDriveTypeW + QueryDosDeviceW). Windows only; loaded lazily. */
export const win32DriveProbe: DriveProbe = {
  driveType(root) {
    return symbols().GetDriveTypeW(wide(root));
  },
  dosDevice(drive) {
    const out = Buffer.alloc(TARGET_CHARS * 2);
    const chars = symbols().QueryDosDeviceW(wide(drive), out, TARGET_CHARS);
    if (chars === 0) return null;
    return out.toString('utf16le', 0, chars * 2).split('\u0000')[0] ?? null;
  },
};
