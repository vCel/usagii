import { Database } from 'bun:sqlite';
import {
  type AnnotationSendPreview,
  type AnnotationShape,
  annotationSendPreviewSchema,
  type CssSpaceRect,
  type DomAccessibilityNode,
  type FrozenAnnotationRecord,
  type FrozenFrameMetadata,
  frozenAnnotationRecordSchema,
  type LocatorCandidate,
  type PartAnchor,
} from '@usagii/shared';
import { computeBoundingNormalizedRect, normalizedToCssSpace } from './annotation-coords';
import { createDiskFsPort, createPreviewBlobPort, type FsPort } from './artifact-port';
import { redactSensitiveText } from './trace-redaction';

export type AnnotationStoreErrorCode =
  | 'stale_navigation_context'
  | 'not_found'
  | 'invalid_annotation'
  | 'db_failed';

export class AnnotationStoreError extends Error {
  readonly code: AnnotationStoreErrorCode;

  constructor(code: AnnotationStoreErrorCode, message: string) {
    super(message);
    this.name = 'AnnotationStoreError';
    this.code = code;
  }
}

export interface SaveAnnotationInput {
  readonly annotationId: string;
  readonly anchor: PartAnchor;
  readonly frame: FrozenFrameMetadata;
  readonly screenshotBytes: Uint8Array;
  readonly screenshotMediaType: string;
  readonly shapes: readonly AnnotationShape[];
  readonly cssMapping: readonly CssSpaceRect[];
  readonly domSnapshotExcerpt: readonly DomAccessibilityNode[];
  readonly locatorCandidates: readonly LocatorCandidate[];
  readonly noteText: string;
}

export interface ProfileAnnotationStore {
  saveAnnotation(input: SaveAnnotationInput): Promise<FrozenAnnotationRecord>;
  getAnnotation(annotationId: string): FrozenAnnotationRecord | null;
  listByAnchor(
    messageId: string,
    startOrdinal?: number,
    endOrdinal?: number,
  ): readonly FrozenAnnotationRecord[];
  readVerifiedScreenshot(blobDigest: string): Promise<Uint8Array>;
  close(): void;
}

/**
 * Validates frame freshness and builds the exact region + redacted text preview before attaching
 * an annotation to the thread. Rejects stale navigation context; never auto-forwards to providers.
 */
export function buildAnnotationSendPreview(input: {
  readonly frozenFrame: FrozenFrameMetadata;
  readonly currentTarget: {
    readonly targetId: string;
    readonly frameId: string;
    readonly navigationGeneration: number;
  };
  readonly shapes: readonly AnnotationShape[];
  readonly noteText: string;
  readonly redactor?: (text: string) => string;
}): AnnotationSendPreview {
  if (
    input.frozenFrame.targetId !== input.currentTarget.targetId ||
    input.frozenFrame.frameId !== input.currentTarget.frameId ||
    input.frozenFrame.navigationGeneration !== input.currentTarget.navigationGeneration
  ) {
    throw new AnnotationStoreError(
      'stale_navigation_context',
      'frozen annotation frame no longer matches active navigation generation',
    );
  }
  if (input.shapes.length === 0) {
    throw new AnnotationStoreError(
      'invalid_annotation',
      'at least one annotation shape is required',
    );
  }

  const boundingRegionNorm = computeBoundingNormalizedRect(input.shapes);
  const boundingRegionCss = normalizedToCssSpace(boundingRegionNorm, input.frozenFrame);
  const redactor = input.redactor ?? ((t: string) => redactSensitiveText(t));

  return annotationSendPreviewSchema.parse({
    targetId: input.frozenFrame.targetId,
    frameId: input.frozenFrame.frameId,
    navigationGeneration: input.frozenFrame.navigationGeneration,
    screenshotHash: input.frozenFrame.screenshotHash,
    boundingRegionNorm,
    boundingRegionCss,
    shapeCount: input.shapes.length,
    redactedText: redactor(input.noteText),
    autoForwardToProvider: false,
  });
}

function initAnnotationSchema(db: Database): void {
  db.run('PRAGMA journal_mode = WAL');
  db.run('PRAGMA foreign_keys = ON');
  db.run('PRAGMA synchronous = NORMAL');
  db.run(`CREATE TABLE IF NOT EXISTS preview_blob_desc (
    source_profile TEXT NOT NULL CHECK(length(source_profile) BETWEEN 1 AND 64),
    digest TEXT NOT NULL CHECK(length(digest) = 64),
    media_type TEXT NOT NULL,
    width INTEGER NOT NULL CHECK(width > 0),
    height INTEGER NOT NULL CHECK(height > 0),
    bytes_length INTEGER NOT NULL CHECK(bytes_length > 0),
    PRIMARY KEY(source_profile, digest)
  ) STRICT`);
  db.run(`CREATE TABLE IF NOT EXISTS preview_annotation (
    annotation_id TEXT PRIMARY KEY CHECK(length(annotation_id) BETWEEN 1 AND 64),
    source_profile TEXT NOT NULL CHECK(length(source_profile) BETWEEN 1 AND 64),
    message_id TEXT NOT NULL CHECK(length(message_id) BETWEEN 1 AND 64),
    part_start INTEGER NOT NULL CHECK(part_start >= 0),
    part_end INTEGER NOT NULL CHECK(part_end >= part_start),
    screenshot_digest TEXT NOT NULL CHECK(length(screenshot_digest) = 64),
    record_json TEXT NOT NULL CHECK(json_valid(record_json)),
    created_at INTEGER NOT NULL CHECK(created_at > 0),
    FOREIGN KEY(source_profile, screenshot_digest)
      REFERENCES preview_blob_desc(source_profile, digest)
  ) STRICT`);
  db.run(
    'CREATE INDEX IF NOT EXISTS preview_annotation_anchor ON preview_annotation(source_profile, message_id, part_start, part_end)',
  );
}

/**
 * Profile-scoped durable SQLite + M2-compatible blob store for frozen-frame annotations.
 */
export function createProfileAnnotationStore(options: {
  readonly dbPath: string;
  readonly blobDir: string;
  readonly profileId: string;
  readonly fsPort?: FsPort;
  readonly now?: () => number;
}): ProfileAnnotationStore {
  const db = new Database(options.dbPath, { strict: true });
  initAnnotationSchema(db);
  const fsPort = options.fsPort ?? createDiskFsPort(options.blobDir);
  const blobs = createPreviewBlobPort(fsPort, options.profileId);
  const now = options.now ?? Date.now;

  return {
    async saveAnnotation(input): Promise<FrozenAnnotationRecord> {
      const desc = await blobs.submit(
        {
          bytes: input.screenshotBytes,
          mediaType: input.screenshotMediaType,
          width: input.frame.imageWidthPx,
          height: input.frame.imageHeightPx,
          profile: options.profileId,
        },
        input.anchor.startOrdinal,
      );

      const frameWithHash: FrozenFrameMetadata = {
        ...input.frame,
        screenshotHash: desc.digest,
      };
      const record: FrozenAnnotationRecord = frozenAnnotationRecordSchema.parse({
        annotationId: input.annotationId,
        sourceProfile: options.profileId,
        anchor: input.anchor,
        frame: frameWithHash,
        shapes: [...input.shapes],
        cssMapping: [...input.cssMapping],
        domSnapshotExcerpt: [...input.domSnapshotExcerpt],
        locatorCandidates: [...input.locatorCandidates],
        noteText: redactSensitiveText(input.noteText),
        screenshotBlobDigest: desc.digest,
        autoForwardToProvider: false,
        createdAt: now(),
      });

      const tx = db.transaction(() => {
        db.run(
          `INSERT OR IGNORE INTO preview_blob_desc (
             source_profile, digest, media_type, width, height, bytes_length
           ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
          [
            options.profileId,
            desc.digest,
            desc.mediaType,
            desc.width,
            desc.height,
            desc.bytesLength,
          ],
        );
        db.run(
          `INSERT INTO preview_annotation (
             annotation_id, source_profile, message_id, part_start, part_end,
             screenshot_digest, record_json, created_at
           ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
          [
            record.annotationId,
            options.profileId,
            record.anchor.messageId,
            record.anchor.startOrdinal,
            record.anchor.endOrdinal,
            desc.digest,
            JSON.stringify(record),
            record.createdAt,
          ],
        );
      });
      tx.immediate();
      return record;
    },

    getAnnotation(annotationId: string): FrozenAnnotationRecord | null {
      const row = db
        .query<{ record_json: string }, [string, string]>(
          'SELECT record_json FROM preview_annotation WHERE source_profile = ?1 AND annotation_id = ?2',
        )
        .get(options.profileId, annotationId);
      if (!row) return null;
      return frozenAnnotationRecordSchema.parse(JSON.parse(row.record_json));
    },

    listByAnchor(
      messageId: string,
      startOrdinal?: number,
      endOrdinal?: number,
    ): readonly FrozenAnnotationRecord[] {
      const rows =
        startOrdinal !== undefined && endOrdinal !== undefined
          ? db
              .query<{ record_json: string }, [string, string, number, number]>(
                `SELECT record_json FROM preview_annotation
                 WHERE source_profile = ?1 AND message_id = ?2
                   AND part_end >= ?3 AND part_start <= ?4
                 ORDER BY part_start, created_at`,
              )
              .all(options.profileId, messageId, startOrdinal, endOrdinal)
          : db
              .query<{ record_json: string }, [string, string]>(
                `SELECT record_json FROM preview_annotation
                 WHERE source_profile = ?1 AND message_id = ?2
                 ORDER BY part_start, created_at`,
              )
              .all(options.profileId, messageId);
      return rows.map((r) => frozenAnnotationRecordSchema.parse(JSON.parse(r.record_json)));
    },

    async readVerifiedScreenshot(blobDigest: string): Promise<Uint8Array> {
      const row = db
        .query<{ found: number }, [string, string]>(
          'SELECT 1 AS found FROM preview_blob_desc WHERE source_profile = ?1 AND digest = ?2',
        )
        .get(options.profileId, blobDigest);
      if (!row) {
        throw new AnnotationStoreError('not_found', 'screenshot blob not found for profile');
      }
      return await blobs.read(blobDigest);
    },

    close(): void {
      db.close();
    },
  };
}
