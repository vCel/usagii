import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const MAX_PREVIEW_BLOB_BYTES = 16 * 1024 * 1024;

const ALLOWED_MEDIA_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'application/json']);

export type PreviewBlobErrorCode =
  | 'wrong_profile'
  | 'unsupported_media_type'
  | 'empty_blob'
  | 'invalid_dimensions'
  | 'blob_too_large'
  | 'write_failed'
  | 'not_found'
  | 'blob_digest_mismatch';

export class PreviewBlobError extends Error {
  readonly code: PreviewBlobErrorCode;

  constructor(code: PreviewBlobErrorCode, message: string) {
    super(message);
    this.name = 'PreviewBlobError';
    this.code = code;
  }
}

export interface BlobBytes {
  readonly bytes: Uint8Array;
  readonly mediaType: string;
  readonly width: number;
  readonly height: number;
  readonly profile: string;
}

export interface BlobDescriptor {
  readonly digest: string;
  readonly mediaType: string;
  readonly width: number;
  readonly height: number;
  readonly profile: string;
  readonly ordinal: number;
  readonly bytesLength: number;
}

export interface FsPort {
  writeTempAndRename(bytes: Uint8Array, name: string): { ok: boolean; path: string };
  read(digest: string): Uint8Array | undefined;
  operations(): readonly string[];
}

export interface ArtifactBlobPort {
  readonly profileId?: string;
  submit(input: BlobBytes, ordinal: number): Promise<BlobDescriptor>;
  read(digest: string): Promise<Uint8Array>;
  descriptors(): readonly BlobDescriptor[];
}

function sha256Hex(bytes: Uint8Array): string {
  const hasher = new Bun.CryptoHasher('sha256');
  hasher.update(bytes);
  return hasher.digest('hex');
}

/** Creates a local NTFS atomic temp+rename blob filesystem port inside `blobDir`. */
export function createDiskFsPort(blobDir: string): FsPort {
  mkdirSync(blobDir, { recursive: true });
  const ops: string[] = [];

  return {
    writeTempAndRename(bytes, name) {
      const digest = sha256Hex(bytes);
      const safeName = name.replace(/[^a-zA-Z0-9._-]/g, '_');
      const tmpPath = join(blobDir, `.tmp-${safeName}-${process.pid}-${Date.now()}`);
      const finalPath = join(blobDir, digest);
      ops.push(`temp:${safeName}`);
      writeFileSync(tmpPath, bytes);
      renameSync(tmpPath, finalPath);
      ops.push(`rename:${digest}`);
      return { ok: true, path: finalPath };
    },
    read(digest) {
      if (!/^[0-9a-f]{64}$/.test(digest)) {
        return undefined;
      }
      ops.push(`read:${digest}`);
      const finalPath = join(blobDir, digest);
      if (!existsSync(finalPath)) {
        return undefined;
      }
      return new Uint8Array(readFileSync(finalPath));
    },
    operations: () => ops,
  };
}

/**
 * M2-compatible bounded content-addressed artifact port verifying profile, media type,
 * dimensions, size limit and SHA-256 integrity on write and read without leaking bytes.
 */
export function createPreviewBlobPort(fsPort: FsPort, profileId: string): ArtifactBlobPort {
  const recorded: BlobDescriptor[] = [];

  return {
    profileId,
    async submit(input, ordinal): Promise<BlobDescriptor> {
      if (input.profile !== profileId) {
        throw new PreviewBlobError('wrong_profile', 'blob belongs to a different profile');
      }
      if (input.bytes.byteLength === 0) {
        throw new PreviewBlobError('empty_blob', 'blob bytes must not be empty');
      }
      if (input.bytes.byteLength > MAX_PREVIEW_BLOB_BYTES) {
        throw new PreviewBlobError('blob_too_large', 'blob exceeds maximum allowed size');
      }
      if (!ALLOWED_MEDIA_TYPES.has(input.mediaType)) {
        throw new PreviewBlobError('unsupported_media_type', 'unsupported blob media type');
      }
      if (
        !Number.isInteger(input.width) ||
        input.width <= 0 ||
        !Number.isInteger(input.height) ||
        input.height <= 0
      ) {
        throw new PreviewBlobError('invalid_dimensions', 'blob dimensions must be positive');
      }
      const digest = sha256Hex(input.bytes);
      const writeResult = fsPort.writeTempAndRename(input.bytes, `${digest}-${ordinal}`);
      if (!writeResult.ok) {
        throw new PreviewBlobError('write_failed', 'failed to persist blob');
      }
      const descriptor: BlobDescriptor = {
        digest,
        mediaType: input.mediaType,
        width: input.width,
        height: input.height,
        profile: profileId,
        ordinal,
        bytesLength: input.bytes.byteLength,
      };
      recorded.push(descriptor);
      return descriptor;
    },

    async read(digest): Promise<Uint8Array> {
      if (!/^[0-9a-f]{64}$/.test(digest)) {
        throw new PreviewBlobError('not_found', 'blob not found');
      }
      const bytes = fsPort.read(digest);
      if (!bytes) {
        throw new PreviewBlobError('not_found', 'blob not found');
      }
      if (sha256Hex(bytes) !== digest) {
        throw new PreviewBlobError('blob_digest_mismatch', 'blob digest verification failed');
      }
      return bytes;
    },

    descriptors: () => recorded,
  };
}
