import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  AnnotationSendPreview,
  AnnotationShape,
  CssSpaceRect,
  DomAccessibilityNode,
  FrozenAnnotationRecord,
  FrozenFrameMetadata,
  LocatorCandidate,
  PartAnchor,
} from '@usagii/shared';

interface BlobBytes {
  readonly bytes: Uint8Array;
  readonly mediaType: string;
  readonly width: number;
  readonly height: number;
  readonly profile: string;
}

interface BlobDescriptor {
  readonly digest: string;
  readonly mediaType: string;
  readonly width: number;
  readonly height: number;
  readonly profile: string;
  readonly ordinal: number;
  readonly bytesLength: number;
}

interface FsPort {
  writeTempAndRename(bytes: Uint8Array, name: string): { ok: boolean; path: string };
  read(digest: string): Uint8Array | undefined;
  operations(): readonly string[];
}

interface ArtifactBlobPort {
  submit(input: BlobBytes, ordinal: number): Promise<BlobDescriptor>;
  read(digest: string): Promise<Uint8Array>;
  descriptors(): readonly BlobDescriptor[];
}

interface ProfileAnnotationStore {
  saveAnnotation(input: {
    annotationId: string;
    anchor: PartAnchor;
    frame: FrozenFrameMetadata;
    screenshotBytes: Uint8Array;
    screenshotMediaType: string;
    shapes: readonly AnnotationShape[];
    cssMapping: readonly CssSpaceRect[];
    domSnapshotExcerpt: readonly DomAccessibilityNode[];
    locatorCandidates: readonly LocatorCandidate[];
    noteText: string;
  }): Promise<FrozenAnnotationRecord>;
  getAnnotation(annotationId: string): FrozenAnnotationRecord | null;
  listByAnchor(
    messageId: string,
    startOrdinal?: number,
    endOrdinal?: number,
  ): readonly FrozenAnnotationRecord[];
  readVerifiedScreenshot(blobDigest: string): Promise<Uint8Array>;
  close(): void;
}

interface ArtifactPortModule {
  createPreviewBlobPort(fs: FsPort, profileId: string): ArtifactBlobPort;
  createDiskFsPort(blobDir: string): FsPort;
  MAX_PREVIEW_BLOB_BYTES: number;
}

interface AnnotationStoreModule {
  buildAnnotationSendPreview(input: {
    frozenFrame: FrozenFrameMetadata;
    currentTarget: { targetId: string; frameId: string; navigationGeneration: number };
    shapes: readonly AnnotationShape[];
    noteText: string;
    redactor?: (text: string) => string;
  }): AnnotationSendPreview;
  createProfileAnnotationStore(options: {
    dbPath: string;
    blobDir: string;
    profileId: string;
    fsPort?: FsPort;
    now?: () => number;
  }): ProfileAnnotationStore;
}

const artifactPath = '../src/preview/artifact-port';
const storePath = '../src/preview/annotation-store';

async function loadModules(): Promise<{
  artifact: ArtifactPortModule;
  store: AnnotationStoreModule;
}> {
  const artifact = (await import(artifactPath)) as ArtifactPortModule;
  const store = (await import(storePath)) as AnnotationStoreModule;
  return { artifact, store };
}

function makeMemoryFsPort(): { fs: FsPort; corrupt: (digest: string) => void } {
  const map = new Map<string, Uint8Array>();
  const ops: string[] = [];
  return {
    corrupt(digest) {
      const buf = map.get(digest);
      if (buf) buf.fill(0xff);
    },
    fs: {
      writeTempAndRename(bytes, name) {
        ops.push(`temp:${name}`);
        const hasher = new Bun.CryptoHasher('sha256');
        hasher.update(bytes);
        const digest = hasher.digest('hex');
        map.set(digest, bytes.slice());
        ops.push(`rename:${digest}`);
        return { ok: true, path: `mem://${digest}` };
      },
      read(digest) {
        ops.push(`read:${digest}`);
        return map.get(digest);
      },
      operations: () => ops,
    },
  };
}

async function errorCodeOf(run: () => Promise<unknown> | unknown): Promise<string | undefined> {
  try {
    await run();
    return undefined;
  } catch (err) {
    if (err instanceof Error && 'code' in err && typeof err.code === 'string') {
      return err.code;
    }
    throw err;
  }
}

describe('S5.10 M2-compatible blob descriptors & durable frozen annotations (RED until S5.14)', () => {
  test('blob port validates profile/type/dimensions/size, deduplicates, and rejects corruption', async () => {
    const { artifact } = await loadModules();
    const mem = makeMemoryFsPort();
    const port = artifact.createPreviewBlobPort(mem.fs, 'profile-alpha');

    const png = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4]);
    const d1 = await port.submit(
      { bytes: png, mediaType: 'image/png', width: 2, height: 2, profile: 'profile-alpha' },
      0,
    );
    const d2 = await port.submit(
      { bytes: png, mediaType: 'image/png', width: 2, height: 2, profile: 'profile-alpha' },
      1,
    );
    expect(d1.digest).toBe(d2.digest);
    expect(d1.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(port.descriptors().map((d) => d.ordinal)).toEqual([0, 1]);
    expect(await port.read(d1.digest)).toEqual(png);

    const beforeOps = mem.fs.operations().length;
    expect(
      await errorCodeOf(() =>
        port.submit(
          {
            bytes: png,
            mediaType: 'image/png',
            width: 2,
            height: 2,
            profile: 'profile-other',
          },
          0,
        ),
      ),
    ).toBe('wrong_profile');
    expect(
      await errorCodeOf(() =>
        port.submit(
          {
            bytes: png,
            mediaType: 'application/x-msdownload',
            width: 2,
            height: 2,
            profile: 'profile-alpha',
          },
          0,
        ),
      ),
    ).toBe('unsupported_media_type');
    expect(
      await errorCodeOf(() =>
        port.submit(
          {
            bytes: new Uint8Array(0),
            mediaType: 'image/png',
            width: 2,
            height: 2,
            profile: 'profile-alpha',
          },
          0,
        ),
      ),
    ).toBe('empty_blob');
    expect(mem.fs.operations().length).toBe(beforeOps);

    mem.corrupt(d1.digest);
    expect(await errorCodeOf(() => port.read(d1.digest))).toBe('blob_digest_mismatch');
  });

  test('annotations survive refresh, full DB/store restart and source removal with exact anchor and hash', async () => {
    const { store } = await loadModules();
    const dir = mkdtempSync(join(tmpdir(), 'usagii-m5-ann-'));
    const dbPath = join(dir, 'profile.db');
    const blobDir = join(dir, 'blobs');
    const sourceFile = join(dir, 'ephemeral-source.html');
    await Bun.write(sourceFile, '<h1>Temporary preview page</h1>');

    const pngBytes = new Uint8Array([137, 80, 78, 71, 0, 0, 0, 13, 73, 72, 68, 82, 9, 8, 7, 6]);
    const hasher = new Bun.CryptoHasher('sha256');
    hasher.update(pngBytes);
    const expectedHash = hasher.digest('hex');

    const frame: FrozenFrameMetadata = {
      targetId: 'preview-1',
      frameId: 'frame-main',
      navigationGeneration: 7,
      pageUrl: `file://${sourceFile}`,
      viewportWidthCss: 1280,
      viewportHeightCss: 800,
      imageWidthPx: 2560,
      imageHeightPx: 1600,
      scrollX: 40,
      scrollY: 120,
      zoom: 1,
      deviceScaleFactor: 2,
      hostDpiScale: 1.5,
      screenshotHash: expectedHash,
      capturedAt: 1_763_000_000_000,
    };

    const shapes: AnnotationShape[] = [
      { tool: 'box', rect: { x: 0.125, y: 0.25, width: 0.375, height: 0.25 } },
      { tool: 'text', at: { x: 0.125, y: 0.25 }, label: 'Header wraps awkwardly' },
    ];
    const cssMapping: CssSpaceRect[] = [
      { x: 200, y: 320, width: 480, height: 200 },
      { x: 200, y: 320, width: 0, height: 0 },
    ];
    const locators: LocatorCandidate[] = [
      { locatorKind: 'testid', selector: '[data-testid="hero-title"]', confidence: 0.99 },
    ];

    try {
      const storeA = store.createProfileAnnotationStore({
        dbPath,
        blobDir,
        profileId: 'profile-alpha',
        now: () => 1_763_000_000_123,
      });
      const saved = await storeA.saveAnnotation({
        annotationId: 'ann-1',
        anchor: { messageId: 'msg-42', startOrdinal: 1, endOrdinal: 2 },
        frame,
        screenshotBytes: pngBytes,
        screenshotMediaType: 'image/png',
        shapes,
        cssMapping,
        domSnapshotExcerpt: [
          {
            nodeId: 'hero',
            role: 'heading',
            name: 'Hero',
            tagName: 'h1',
            boundsCss: { x: 200, y: 320, width: 480, height: 200 },
            testId: 'hero-title',
          },
        ],
        locatorCandidates: locators,
        noteText: 'Check hero overlap at 150% DPI',
      });
      expect(saved.autoForwardToProvider).toBe(false);
      expect(saved.screenshotBlobDigest).toBe(expectedHash);
      expect(saved.sourceProfile).toBe('profile-alpha');
      storeA.close();

      // Remove original source page; saved artifact & annotation must remain self-contained.
      rmSync(sourceFile, { force: true });

      const reopened = store.createProfileAnnotationStore({
        dbPath,
        blobDir,
        profileId: 'profile-alpha',
      });
      const loaded = reopened.getAnnotation('ann-1');
      expect(loaded).toEqual(saved);
      expect(reopened.listByAnchor('msg-42', 1, 2)).toEqual([saved]);
      expect(await reopened.readVerifiedScreenshot(saved.screenshotBlobDigest)).toEqual(pngBytes);
      reopened.close();

      // Different profile cannot read another profile's saved annotation or blob.
      const foreign = store.createProfileAnnotationStore({
        dbPath,
        blobDir,
        profileId: 'profile-beta',
      });
      expect(foreign.getAnnotation('ann-1')).toBeNull();
      expect(await errorCodeOf(() => foreign.readVerifiedScreenshot(expectedHash))).toBe(
        'not_found',
      );
      foreign.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('send preview verifies exact region/text, rejects stale navigation context, and never auto-forwards', async () => {
    const { store } = await loadModules();
    const providerForwardCalls: string[] = [];

    const frame: FrozenFrameMetadata = {
      targetId: 'preview-1',
      frameId: 'frame-main',
      navigationGeneration: 9,
      pageUrl: 'http://127.0.0.1:4173/',
      viewportWidthCss: 1000,
      viewportHeightCss: 800,
      imageWidthPx: 2000,
      imageHeightPx: 1600,
      scrollX: 0,
      scrollY: 100,
      zoom: 1,
      deviceScaleFactor: 2,
      hostDpiScale: 1,
      screenshotHash: 'c'.repeat(64),
      capturedAt: 1_763_000_000_000,
    };

    const preview = store.buildAnnotationSendPreview({
      frozenFrame: frame,
      currentTarget: { targetId: 'preview-1', frameId: 'frame-main', navigationGeneration: 9 },
      shapes: [{ tool: 'box', rect: { x: 0.2, y: 0.25, width: 0.3, height: 0.25 } }],
      noteText: 'Bearer sk-synthetic-leak should be redacted',
      redactor: (t) => t.replace(/sk-[a-z0-9-]+/gi, '[REDACTED]'),
    });
    expect(preview.autoForwardToProvider).toBe(false);
    expect(preview.boundingRegionNorm).toEqual({ x: 0.2, y: 0.25, width: 0.3, height: 0.25 });
    expect(preview.boundingRegionCss).toEqual({ x: 200, y: 300, width: 300, height: 200 });
    expect(preview.redactedText).not.toContain('sk-synthetic-leak');
    expect(providerForwardCalls).toHaveLength(0);

    expect(
      await errorCodeOf(() =>
        store.buildAnnotationSendPreview({
          frozenFrame: frame,
          currentTarget: {
            targetId: 'preview-1',
            frameId: 'frame-main',
            navigationGeneration: 10,
          },
          shapes: [{ tool: 'box', rect: { x: 0.2, y: 0.25, width: 0.3, height: 0.25 } }],
          noteText: 'stale frame test',
        }),
      ),
    ).toBe('stale_navigation_context');
  });
});
