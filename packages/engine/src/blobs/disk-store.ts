import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { BlobMediaType } from '@usagii/shared';
import { DbError } from '../db/errors';

const MAX_BLOB_BYTES = 16 * 1024 * 1024;
const DIGEST_RE = /^[0-9a-f]{64}$/;

interface StoredBlobMeta {
  readonly mediaType: BlobMediaType;
  readonly width: number;
  readonly height: number;
  readonly byteLength: number;
}

function hasValidImageHeader(mediaType: BlobMediaType, bytes: Uint8Array): boolean {
  if (mediaType === 'image/png') {
    const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    return bytes.length >= sig.length && sig.every((b, i) => bytes[i] === b);
  }
  if (mediaType === 'image/jpeg') {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (mediaType === 'image/gif') {
    if (bytes.length < 6) return false;
    const header = String.fromCharCode(...bytes.subarray(0, 6));
    return header === 'GIF87a' || header === 'GIF89a';
  }
  if (bytes.length < 12) return false;
  const riff = String.fromCharCode(...bytes.subarray(0, 4));
  const webp = String.fromCharCode(...bytes.subarray(8, 12));
  return riff === 'RIFF' && webp === 'WEBP';
}

function sha256Hex(bytes: Uint8Array): string {
  return new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
}

function writeAtomic(targetPath: string, data: Uint8Array | string): void {
  const tmpPath = `${targetPath}.tmp-${randomUUID()}`;
  try {
    // `wx`: create exclusively, so a pre-existing file or link at the temp path is never written through.
    writeFileSync(tmpPath, data, { flag: 'wx' });
    renameSync(tmpPath, targetPath);
  } catch (error) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
      // Ignore temp cleanup failure.
    }
    throw error;
  }
}

/**
 * @primitive DiskBlobStore
 * @invariants Profile-local content-addressed blob store on disk. Image blobs keep the original
 * `put`/`get` contract (magic-header + dimension validation, digest-named files in the store root).
 * Text blobs (`putText`/`getText`, e.g. large tool outputs) live in a separate `text/` sub-namespace
 * so an image digest can never collide with a text digest, and carry no image header/dimensions.
 * Both namespaces verify the SHA-256 digest on read and never log raw bytes or filesystem paths.
 * @consumers `DurableChatService` (`blob.put`/`blob.get`, `tool.update` output persistence), `main.ts`
 */
export class DiskBlobStore {
  private readonly blobsDir: string;

  constructor(blobsDir: string) {
    this.blobsDir = blobsDir;
    mkdirSync(this.blobsDir, { recursive: true });
  }

  put(input: {
    readonly mediaType: BlobMediaType;
    readonly width: number;
    readonly height: number;
    readonly contentBase64: string;
  }): {
    readonly digest: string;
    readonly mediaType: BlobMediaType;
    readonly width: number;
    readonly height: number;
    readonly byteLength: number;
  } {
    if (
      !Number.isInteger(input.width) ||
      input.width < 1 ||
      input.width > 16_384 ||
      !Number.isInteger(input.height) ||
      input.height < 1 ||
      input.height > 16_384
    ) {
      throw new DbError('malformed', 'invalid image dimensions');
    }
    const bytes = new Uint8Array(Buffer.from(input.contentBase64, 'base64'));
    if (bytes.length === 0 || bytes.length > MAX_BLOB_BYTES) {
      throw new DbError('malformed', 'image exceeds size limits');
    }
    if (!hasValidImageHeader(input.mediaType, bytes)) {
      throw new DbError('malformed', 'image signature mismatch');
    }
    const digest = sha256Hex(bytes);
    const dataPath = join(this.blobsDir, digest);
    const metaPath = join(this.blobsDir, `${digest}.meta.json`);
    if (!existsSync(dataPath)) {
      writeAtomic(dataPath, bytes);
    }
    if (!existsSync(metaPath)) {
      const meta: StoredBlobMeta = {
        mediaType: input.mediaType,
        width: input.width,
        height: input.height,
        byteLength: bytes.length,
      };
      writeAtomic(metaPath, JSON.stringify(meta));
    }
    return {
      digest,
      mediaType: input.mediaType,
      width: input.width,
      height: input.height,
      byteLength: bytes.length,
    };
  }

  get(digest: string): {
    readonly digest: string;
    readonly mediaType: BlobMediaType;
    readonly width: number;
    readonly height: number;
    readonly contentBase64: string;
  } {
    if (!DIGEST_RE.test(digest)) {
      throw new DbError('malformed', 'invalid blob digest');
    }
    const dataPath = join(this.blobsDir, digest);
    const metaPath = join(this.blobsDir, `${digest}.meta.json`);
    if (!existsSync(dataPath) || !existsSync(metaPath)) {
      throw new DbError('not_found', 'blob not found');
    }
    const bytes = new Uint8Array(readFileSync(dataPath));
    if (sha256Hex(bytes) !== digest) {
      throw new DbError('corrupt', 'blob integrity check failed');
    }
    const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as StoredBlobMeta;
    return {
      digest,
      mediaType: meta.mediaType,
      width: meta.width,
      height: meta.height,
      contentBase64: Buffer.from(bytes).toString('base64'),
    };
  }

  private textBlobsDir(): string {
    const dir = join(this.blobsDir, 'text');
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  /**
   * Stores UTF-8 text in the `text/` namespace and returns its content digest. Idempotent:
   * re-putting identical content rewrites nothing.
   */
  putText(contentText: string): {
    readonly digest: string;
    readonly byteLength: number;
  } {
    const bytes = new TextEncoder().encode(contentText);
    if (bytes.length === 0 || bytes.length > MAX_BLOB_BYTES) {
      throw new DbError('malformed', 'text blob exceeds size limits');
    }
    const digest = sha256Hex(bytes);
    const dir = this.textBlobsDir();
    const dataPath = join(dir, digest);
    const metaPath = join(dir, `${digest}.meta.json`);
    if (!existsSync(dataPath)) {
      writeAtomic(dataPath, bytes);
    }
    if (!existsSync(metaPath)) {
      writeAtomic(metaPath, JSON.stringify({ mediaType: 'text/plain', byteLength: bytes.length }));
    }
    return { digest, byteLength: bytes.length };
  }

  /**
   * Loads text stored by {@link putText}, verifying its SHA-256 digest and recorded byte length.
   */
  getText(digest: string): {
    readonly digest: string;
    readonly mediaType: 'text/plain';
    readonly byteLength: number;
    readonly contentText: string;
  } {
    if (!DIGEST_RE.test(digest)) {
      throw new DbError('malformed', 'invalid blob digest');
    }
    const dir = join(this.blobsDir, 'text');
    const dataPath = join(dir, digest);
    const metaPath = join(dir, `${digest}.meta.json`);
    if (!existsSync(dataPath) || !existsSync(metaPath)) {
      throw new DbError('not_found', 'blob not found');
    }
    const bytes = new Uint8Array(readFileSync(dataPath));
    if (sha256Hex(bytes) !== digest) {
      throw new DbError('corrupt', 'blob integrity check failed');
    }
    const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as { byteLength?: unknown };
    if (meta.byteLength !== bytes.length) {
      throw new DbError('corrupt', 'blob integrity check failed');
    }
    return {
      digest,
      mediaType: 'text/plain',
      byteLength: bytes.length,
      contentText: new TextDecoder().decode(bytes),
    };
  }
}
