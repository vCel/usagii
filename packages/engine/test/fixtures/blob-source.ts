/** S2.28 test fixture: synthetic blob bytes and injected fs port. No real files. */

export interface BlobBytes {
  readonly bytes: Uint8Array;
  readonly mediaType: string;
  readonly width: number;
  readonly height: number;
  readonly profile: string;
}

export interface FsPort {
  /** Writes bytes to a temp path and renames atomically; records operations. */
  writeTempAndRename(bytes: Uint8Array, name: string): { ok: boolean; path: string };
  /** Reads previously stored bytes by digest; mutating them simulates corruption. */
  read(digest: string): Uint8Array | undefined;
  operations(): readonly string[];
}

export interface BlobDescriptor {
  readonly digest: string;
  readonly mediaType: string;
  readonly width: number;
  readonly height: number;
  readonly profile: string;
  readonly ordinal: number;
}

export const SYNTHETIC_PROFILE = 'profile-test';

/** Deterministic tiny byte arrays; never a real image or a filesystem path. */
export function syntheticBytes(seed: number, size = 16): Uint8Array {
  const out = new Uint8Array(size);
  for (let i = 0; i < size; i++) out[i] = (seed + i) & 0xff;
  return out;
}

export function makeFsPort(): FsPort {
  const stored = new Map<string, Uint8Array>();
  const ops: string[] = [];
  return {
    writeTempAndRename(bytes, name) {
      ops.push(`temp:${name}`);
      const digest = digestOf(bytes);
      stored.set(digest, bytes.slice());
      ops.push(`rename:${digest}`);
      return { ok: true, path: `synthetic://blob/${digest}` };
    },
    read(digest) {
      ops.push(`read:${digest}`);
      return stored.get(digest);
    },
    operations: () => ops,
  };
}

/** Test-owned stable digest for assertions only; production hashes independently. */
export function digestOf(bytes: Uint8Array): string {
  let h = 0x811c9dc5;
  for (const b of bytes) {
    h ^= b;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0').repeat(8).slice(0, 64);
}
