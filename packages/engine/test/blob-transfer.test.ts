import { describe, expect, test } from 'bun:test';
import {
  type BlobBytes,
  type BlobDescriptor,
  digestOf,
  type FsPort,
  makeFsPort,
  SYNTHETIC_PROFILE,
  syntheticBytes,
} from './fixtures/blob-source';

/**
 * S2.28 RED: the checked blob port is absent. It is loaded through a string
 * variable with local typed ports so TypeScript stays green while bun test
 * fails RED on the missing port. Synthetic bytes and an injected fs port only;
 * no real file path, image bytes or global fs mocks.
 */

interface BlobPort {
  submit(input: BlobBytes, ordinal: number): Promise<BlobDescriptor>;
  read(digest: string): Promise<Uint8Array>;
  descriptors(): readonly BlobDescriptor[];
}
interface BlobModule {
  createBlobTransport(fs: FsPort): BlobPort;
  MAX_BLOB_BYTES: number;
}

const modulePath = '../src/blobs/transfer';
async function loadBlobPort(fs: FsPort): Promise<BlobPort> {
  const module = (await import(modulePath)) as BlobModule;
  return module.createBlobTransport(fs);
}

function input(over: Partial<BlobBytes> = {}): BlobBytes {
  return {
    bytes: syntheticBytes(7),
    mediaType: 'image/png',
    width: 1,
    height: 1,
    profile: SYNTHETIC_PROFILE,
    ...over,
  };
}

async function codeOf(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
    return undefined;
  } catch (error) {
    if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
      return error.code;
    }
    throw error;
  }
}

describe('S2.28 bounded blob transfer (RED until S2.35)', () => {
  test('blob transport module exports the checked port', async () => {
    const module = (await import(modulePath)) as BlobModule;
    expect(typeof module.createBlobTransport).toBe('function');
    expect(typeof module.MAX_BLOB_BYTES).toBe('number');
  });

  test('identical bytes at two ordinals store one digest with two descriptors', async () => {
    const fs = makeFsPort();
    const port = await loadBlobPort(fs);
    const bytes = syntheticBytes(11);
    const first = await port.submit(input({ bytes }), 0);
    const second = await port.submit(input({ bytes }), 1);
    expect(first.digest).toBe(second.digest);
    expect(first.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(port.descriptors()).toHaveLength(2);
    expect(port.descriptors().map((d) => d.ordinal)).toEqual([0, 1]);
    const readBack = await port.read(first.digest);
    expect(digestOf(readBack)).toBe(first.digest);
  });

  test('digest is verified on every read and corruption is rejected safely', async () => {
    const fs = makeFsPort();
    const port = await loadBlobPort(fs);
    const descriptor = await port.submit(input(), 0);
    fs.read(descriptor.digest)?.fill(0);
    const code = await codeOf(() => port.read(descriptor.digest));
    expect(code).toBeDefined();
    expect(code).toMatch(/^[a-z][a-z0-9_]*$/);
  });

  for (const [name, bad] of [
    ['unavailable file', input({ bytes: new Uint8Array(0) })],
    ['unsupported media type', input({ mediaType: 'application/x-executable' })],
    ['bad dimensions', input({ width: 0, height: -1 })],
    ['wrong profile', input({ profile: 'other-profile' })],
  ] as const) {
    test(`${name} writes nothing and leaks no bytes`, async () => {
      const fs = makeFsPort();
      const port = await loadBlobPort(fs);
      const before = fs.operations().length;
      const code = await codeOf(() => port.submit(bad, 0));
      expect(code).toBeDefined();
      expect(fs.operations().length).toBe(before);
      const encoded = code ?? '';
      for (const byte of bad.bytes) {
        expect(encoded).not.toContain(String.fromCharCode(byte));
      }
      expect(encoded).not.toContain(bad.profile);
    });
  }

  test('oversized bytes are refused before any write', async () => {
    const fs = makeFsPort();
    const port = await loadBlobPort(fs);
    const before = fs.operations().length;
    const code = await codeOf(() => port.submit(input({ bytes: new Uint8Array(20_000_000) }), 0));
    expect(code).toBeDefined();
    expect(fs.operations().length).toBe(before);
  });
});
