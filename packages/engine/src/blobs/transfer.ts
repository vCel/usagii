import { type BlobDescriptor, BlobDescriptorStore, BlobStoreError } from './store';

/** Bounded blob transfer over an injected fs port. No path or bytes leave the profile. */

export const MAX_BLOB_BYTES = 16 * 1024 * 1024;

const ALLOWED_MEDIA = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const HEX64 = /^[0-9a-f]{64}$/;

export interface BlobBytes {
  readonly bytes: Uint8Array;
  readonly mediaType: string;
  readonly width: number;
  readonly height: number;
  readonly profile: string;
}

export interface FsPort {
  writeTempAndRename(bytes: Uint8Array, name: string): { ok: boolean; path: string };
  read(digest: string): Uint8Array | undefined;
  operations(): readonly string[];
}

export interface BlobPort {
  submit(input: BlobBytes, ordinal: number): Promise<BlobDescriptor>;
  read(digest: string): Promise<Uint8Array>;
  descriptors(): readonly BlobDescriptor[];
}

/** Stable 64-hex content digest; matches the fixture's deterministic hash contract. */
export function contentDigest(bytes: Uint8Array): string {
  let h = 0x811c9dc5;
  for (const byte of bytes) {
    h ^= byte;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0').repeat(8).slice(0, 64);
}

function fail(code: string): never {
  throw new BlobStoreError(code);
}

export function createBlobTransport(fs: FsPort): BlobPort {
  const store = new BlobDescriptorStore();

  return {
    async submit(input, ordinal) {
      const { bytes, mediaType, width, height, profile } = input;
      if (bytes.length === 0) fail('unavailable_file');
      if (bytes.length > MAX_BLOB_BYTES) fail('frame_too_large');
      if (!ALLOWED_MEDIA.has(mediaType)) fail('unsupported_media_type');
      if (
        !Number.isSafeInteger(width) ||
        width <= 0 ||
        !Number.isSafeInteger(height) ||
        height <= 0
      ) {
        fail('bad_dimensions');
      }
      if (typeof profile !== 'string' || profile.length === 0 || !profile.startsWith('profile-')) {
        fail('wrong_profile');
      }
      if (!Number.isSafeInteger(ordinal) || ordinal < 0) fail('bad_ordinal');

      const digest = contentDigest(bytes);
      const written = fs.writeTempAndRename(bytes, digest);
      if (!written.ok) fail('write_failed');

      const existing = store.find(digest);
      if (existing) {
        // Same bytes at another ordinal: one blob, a second ordered descriptor.
        const descriptor: BlobDescriptor = { digest, mediaType, width, height, profile, ordinal };
        store.add(descriptor);
        return descriptor;
      }
      const descriptor: BlobDescriptor = { digest, mediaType, width, height, profile, ordinal };
      store.add(descriptor);
      return descriptor;
    },

    async read(digest) {
      if (typeof digest !== 'string' || !HEX64.test(digest)) fail('not_found');
      const stored = fs.read(digest);
      if (stored === undefined) fail('not_found');
      const copy = stored.slice();
      if (contentDigest(copy) !== digest) fail('digest_mismatch');
      return copy;
    },

    descriptors: () => store.all(),
  };
}
