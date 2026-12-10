import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';
import type { RewindScope } from '@usagii/shared';
import { resolveContainedPath } from '../acp/worktree-broker';

/**
 * @primitive TurnCheckpointStore
 * @invariants
 * - Stores content-addressed pre-edit file snapshots keyed by `(threadId, turnId)` inside `<worktreeRoot>/.usagii/checkpoints` (or explicit `storageDir`).
 * - Legacy read fallback: without an explicit `storageDir`, manifests and blobs missing under `.usagii/checkpoints` are read from the pre-rename `<worktreeRoot>/.uraura/checkpoints`; writes always go to `.usagii`. The legacy tree is never modified or moved.
 * - First-touch-per-turn invariant: only the initial pre-turn state of each file is captured during a turn so `/rewind` restores the exact pre-turn bytes even across multiple edits.
 * - Never mutates Git history or unrelated dirty working-tree files.
 * - Rewinding a turn-created file that has since become a directory or symlink never follows the link or deletes the directory: it is reported in `skippedFiles` (`now_a_directory` / `now_a_symlink`).
 * - Legacy-only `rewindFromTurn` persists an attempt header (`<base>/rewinds/<threadId>.json` with `attemptId`, `targetTurnId`, `turnIds`, `startedAt`) written once on start (after clearing any orphan `.jsonl`), plus an O(1) append-only NDJSON step journal (`<base>/rewinds/<threadId>.jsonl`) recording `attemptId`-bound `pending`, `done`, and `clear_pending` entries; both files are removed on completion or reset.
 * - Capture covers brokered ACP `fs/write_text_file` only (via `AcpAdapterOptions.onBeforeWrite` → `WorktreeBroker.onBeforeWrite`); writes a harness makes directly on disk are not observed.
 * - Legacy fallback since migration v30: `CheckpointManager` (`turn_checkpoints`) captures first; this store captures a file only when that fails (`capturePreEditDetailed` returns no record or `captured: false`), also when a shadow row for the turn exists.
 * - Snapshots are always read and restored under the root they were captured in (a thread's bound root, which may be a subdirectory of the Git top-level the shadow checkpoint records); `DurableChatService` maps them into the shadow root's coordinates and picks the earliest snapshot per path across both stores before restoring.
 * - Restoring a path whose current bytes already match the snapshot does not rewrite it.
 * - `rewindFromTurn` persists its progress (`<base>/rewinds/<threadId>.json`: target turn + restored paths) before the first restore and after every finished path, and deletes it once every path succeeded, so a retry — also after a restart — never rewrites a path an earlier attempt restored (even if the user changed it since). An unfinished attempt for another target turn or over another manifest range (a turn added or removed since, recorded as `turnIds`), or an unreadable progress file, is reset instead: the progress file is deleted without writing any other file and the result is `rewound: false`, `skippedReasons._` = `rewind_attempt_reset` with the attempt's restored (possibly partly restored state) paths in `skippedFiles` (capped), or `rewind_attempt_reset_failed` with nothing changed when the header delete fails (the header delete is the commit point; a failed step-journal delete is cleanup, still reported as `rewind_attempt_reset`, and a new attempt never publishes its header until that stale journal is removed); the next request runs a fresh attempt. Mixed shadow + legacy rewinds keep their legacy progress with the shadow attempt instead (`CheckpointStore`).
 * @consumers `DurableChatService` (fallback `onBeforeWrite` capture, `rewindThreadFromTurn` for pre-v30 turns, `listCheckpointTurnIds`), `packages/engine/test/turn-checkpoint-store.test.ts`, `packages/engine/test/durable-chat-wiring.test.ts`
 */

export interface PreEditFileSnapshot {
  readonly relativePath: string;
  readonly existed: boolean;
  readonly sha256?: string;
  readonly byteLength?: number;
  readonly capturedAt: number;
}

export interface TurnCheckpointManifest {
  readonly threadId: string;
  readonly turnId: string;
  readonly worktreeRoot: string;
  readonly createdAt: number;
  readonly files: Record<string, PreEditFileSnapshot>;
}

export interface RewindTurnResult {
  readonly rewound: boolean;
  readonly restoredFiles: readonly string[];
  readonly removedFiles: readonly string[];
  /**
   * Files that could not be restored (missing/corrupt blob, invalid manifest entry, a turn-created
   * file that is now a directory, or an I/O error).
   */
  readonly skippedFiles?: readonly string[];
  /**
   * Engine-local diagnostics: why each `skippedFiles` entry was skipped, keyed by relative path
   * (`missing_digest`, `missing_blob`, `now_a_directory`, `restore_failed: <message>`). Not sent
   * over the wire; `turn.rewind` replies carry only `skippedFiles`.
   */
  readonly skippedReasons?: Readonly<Record<string, string>>;
  /**
   * The attempt-level reason (also written to `skippedReasons._` for engine diagnostics): a
   * whole-rewind refusal or reset (`rewind_attempt_reset`, `no_checkpoint`, `completion_failed`,
   * …). Read this, never the `_` key, which may name a skipped file called `_`.
   */
  readonly attemptReason?: string;
}

/** Durable progress of a thread's unfinished `rewindFromTurn` (`<base>/rewinds/<thread>.json` + `.jsonl`). */
interface RewindAttemptFile {
  /** Per-attempt generation id binding append-only `.jsonl` step entries to this header. */
  readonly attemptId?: string;
  readonly threadId: string;
  readonly targetTurnId: string;
  /** Snapshot paths (store coordinates) already restored by this attempt. */
  readonly completedPaths: string[];
  readonly startedAt: number;
  /**
   * Turn ids of the manifests the attempt covered (target first). A retry over another range —
   * e.g. a later turn wrote a completed path since — resets instead of skipping that path.
   * Absent in files written before this field existed, which are reset too.
   */
  readonly turnIds?: string[];
  /**
   * Write-ahead: paths whose restore was started and whose outcome is not yet recorded. Saved
   * before the filesystem is touched and moved to `completedPaths` after. On retry a pending path
   * already at its snapshot state counts as done; any other pending path resets the attempt
   * without writing (the user may have edited it since the interrupted restore).
   */
  pendingPaths?: string[];
}

function sanitizeSegment(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 128) || 'default';
  if (cleaned === raw && raw !== '.' && raw !== '..') return cleaned;
  // Lossy sanitising (`a/b` vs `a_b`) must not collide: suffix a short hash of the original.
  const hash = new Bun.CryptoHasher('sha256').update(raw).digest('hex').slice(0, 8);
  return `${cleaned.slice(0, 119)}-${hash}`;
}

const SHA256_PATTERN = /^[0-9a-f]{64}$/;

/** Current checkpoint root first (all writes), then the pre-rename root (read-only fallback). */
const CHECKPOINT_DIR_SEGMENTS = ['.usagii', '.uraura'] as const;
/** Most paths a `rewind_attempt_reset` result lists (matches `CheckpointManager`). */
const REWIND_RESET_MAX_FILES = 200;

function sha256Hex(bytes: Uint8Array): string {
  return new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
}

/** True when `path` is a regular file whose bytes hash to `sha256`. */
function isRegularFileWithDigest(path: string, sha256: string): boolean {
  try {
    if (!lstatSync(path).isFile()) return false;
    return sha256Hex(readFileSync(path)) === sha256;
  } catch {
    return false;
  }
}

function writeAtomic(targetPath: string, data: string | Uint8Array): void {
  const dir = dirname(targetPath);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${targetPath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmpPath, data);
  renameSync(tmpPath, targetPath);
}

export class TurnCheckpointStore {
  private readonly storageDir?: string;

  constructor(options: { readonly storageDir?: string } = {}) {
    this.storageDir = options.storageDir;
  }

  /** Write location: always `<worktreeRoot>/.usagii/checkpoints` (or the explicit `storageDir`). */
  private resolveBaseDir(worktreeRoot: string): string {
    return this.storageDir ?? join(worktreeRoot, CHECKPOINT_DIR_SEGMENTS[0], 'checkpoints');
  }

  /**
   * Read locations in priority order: the current `.usagii/checkpoints`, then the pre-rename
   * `.uraura/checkpoints` so turns recorded before the rename can still be rewound. An explicit
   * `storageDir` has no legacy fallback.
   */
  private readBaseDirs(worktreeRoot: string): readonly string[] {
    if (this.storageDir) return [this.storageDir];
    return CHECKPOINT_DIR_SEGMENTS.map((segment) => join(worktreeRoot, segment, 'checkpoints'));
  }

  private manifestRelPath(threadId: string, turnId: string): string {
    return join('turns', sanitizeSegment(threadId), `${sanitizeSegment(turnId)}.json`);
  }

  private manifestPath(worktreeRoot: string, threadId: string, turnId: string): string {
    return join(this.resolveBaseDir(worktreeRoot), this.manifestRelPath(threadId, turnId));
  }

  /** First existing manifest for the turn across the read locations, or null. */
  private findManifestFile(worktreeRoot: string, threadId: string, turnId: string): string | null {
    const rel = this.manifestRelPath(threadId, turnId);
    for (const base of this.readBaseDirs(worktreeRoot)) {
      const file = join(base, rel);
      if (existsSync(file)) return file;
    }
    return null;
  }

  private assertDigest(sha256: string): void {
    if (!SHA256_PATTERN.test(sha256)) {
      throw new Error(`invalid_checkpoint_digest: ${sha256}`);
    }
  }

  private blobPath(worktreeRoot: string, sha256: string): string {
    this.assertDigest(sha256);
    return join(this.resolveBaseDir(worktreeRoot), 'blobs', sha256);
  }

  /** Bytes of the first blob matching `sha256` across the read locations, or null. */
  private readBlob(worktreeRoot: string, sha256: string): Buffer | null {
    this.assertDigest(sha256);
    for (const base of this.readBaseDirs(worktreeRoot)) {
      const blob = join(base, 'blobs', sha256);
      if (!existsSync(blob)) continue;
      const bytes = readFileSync(blob);
      if (sha256Hex(bytes) === sha256) return bytes;
    }
    return null;
  }

  /**
   * `true` when the file at `snap.relativePath` already holds the snapshot's state: a regular file
   * with the recorded digest (`existed`), or absent (`!existed`). Anything unreadable or
   * uncontained is `false` (the outcome cannot be verified). The recorded directory entry itself is
   * checked: a link there (even to a file holding the digest) is not the recorded file.
   */
  isAtSnapshot(worktreeRoot: string, snap: PreEditFileSnapshot): boolean {
    try {
      // Containment as for a restore (also of the parent directories).
      resolveContainedPath(worktreeRoot, snap.relativePath, { forWrite: true, exact: true });
      // The recorded entry itself, never what a link there points at: a final-entry link (even to
      // a file with the saved digest) is not the recorded regular file / absence. Its parent is
      // resolved on its own, so a final link into another directory is never followed.
      const parentRel = dirname(snap.relativePath);
      const parent = resolveContainedPath(worktreeRoot, parentRel === '' ? '.' : parentRel, {
        forWrite: true,
        exact: true,
      });
      const entry = join(parent, basename(snap.relativePath));
      let st: ReturnType<typeof lstatSync> | null;
      try {
        st = lstatSync(entry);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false;
        st = null;
      }
      if (!snap.existed) return st === null;
      if (st === null || !st.isFile() || st.isSymbolicLink()) return false;
      return !!snap.sha256 && isRegularFileWithDigest(entry, snap.sha256);
    } catch {
      return false;
    }
  }

  /** Restores a set of snapshots; shared by `rewindTurn` and `rewindFromTurn`. */
  private restoreSnapshots(
    worktreeRoot: string,
    snaps: Iterable<PreEditFileSnapshot>,
  ): {
    restoredFiles: string[];
    removedFiles: string[];
    skippedFiles: string[];
    skippedReasons: Record<string, string>;
  } {
    const restoredFiles: string[] = [];
    const removedFiles: string[] = [];
    const skippedFiles: string[] = [];
    const skippedReasons: Record<string, string> = Object.create(null);
    const skip = (path: string, reason: string): void => {
      skippedFiles.push(path);
      skippedReasons[path] = reason;
    };

    for (const snap of snaps) {
      try {
        // Containment check on the full path (rejects invalid syntax / escaping parents).
        resolveContainedPath(worktreeRoot, snap.relativePath, {
          forWrite: true,
          exact: true,
        });
        // Resolve the parent directory on its own so a final-entry symlink is never followed.
        const parentRel = dirname(snap.relativePath);
        const parent = resolveContainedPath(worktreeRoot, parentRel === '' ? '.' : parentRel, {
          forWrite: true,
          exact: true,
        });
        const entry = join(parent, basename(snap.relativePath));
        let st: ReturnType<typeof lstatSync> | null;
        try {
          st = lstatSync(entry);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          st = null;
        }
        if (snap.existed) {
          if (!snap.sha256) {
            skip(snap.relativePath, 'missing_digest: manifest entry has no sha256');
            continue;
          }
          const bytes = this.readBlob(worktreeRoot, snap.sha256);
          if (!bytes) {
            skip(snap.relativePath, 'missing_blob: snapshot blob is missing or corrupt');
            continue;
          }
          if (st?.isSymbolicLink()) {
            skip(snap.relativePath, 'now_a_symlink: file was replaced by a symbolic link');
            continue;
          }
          if (st?.isDirectory()) {
            skip(snap.relativePath, 'now_a_directory: file was replaced by a directory');
            continue;
          }
          // Already at the snapshot (e.g. restored by an earlier, partially failed attempt): no
          // rewrite, so a retry never touches a finished path.
          if (!isRegularFileWithDigest(entry, snap.sha256)) writeAtomic(entry, bytes);
          restoredFiles.push(snap.relativePath);
        } else if (st !== null) {
          // A turn-created file that is now a symlink or directory is left alone: following a
          // symlink would delete its target, and removing a directory would delete unrecorded files.
          if (st.isSymbolicLink()) {
            skip(
              snap.relativePath,
              'now_a_symlink: turn-created file was replaced by a symbolic link',
            );
            continue;
          }
          if (st.isDirectory()) {
            skip(
              snap.relativePath,
              'now_a_directory: turn-created file was replaced by a directory',
            );
            continue;
          }
          rmSync(entry, { force: true });
          removedFiles.push(snap.relativePath);
        }
      } catch (error) {
        skip(
          snap.relativePath,
          `restore_failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return { restoredFiles, removedFiles, skippedFiles, skippedReasons };
  }

  private loadManifest(
    worktreeRoot: string,
    threadId: string,
    turnId: string,
  ): TurnCheckpointManifest | null {
    const file = this.findManifestFile(worktreeRoot, threadId, turnId);
    if (!file) return null;
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as TurnCheckpointManifest;
    } catch {
      return null;
    }
  }

  /**
   * Captures the pre-edit snapshot of `filePath` inside `worktreeRoot` before mutation.
   * Subsequent edits to the same file in the same `(threadId, turnId)` keep the original snapshot.
   */
  capturePreEdit(input: {
    readonly threadId: string;
    readonly turnId: string;
    readonly worktreeRoot: string;
    readonly filePath: string;
  }): PreEditFileSnapshot {
    return this.capturePreEditDetailed(input).snapshot;
  }

  /**
   * Removes the manifest entry `relativePath` for `(threadId, turnId)` (the manifest file too when
   * it becomes empty). Used when the write a provisional capture was taken for is abandoned, so the
   * snapshot is never listed or restored. Blobs are content-addressed and left in place. The key is
   * the capture-time `snapshot.relativePath` from `capturePreEditDetailed`, never re-resolved: a
   * path replaced by a link since must not select (and remove) another file's entry.
   */
  discardPreEdit(input: {
    readonly threadId: string;
    readonly turnId: string;
    readonly worktreeRoot: string;
    readonly relativePath: string;
  }): boolean {
    const relPath = input.relativePath;
    const manifestFile = this.manifestPath(input.worktreeRoot, input.threadId, input.turnId);
    if (!existsSync(manifestFile)) return false;
    const manifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as TurnCheckpointManifest;
    if (!manifest.files[relPath]) return false;
    delete manifest.files[relPath];
    if (Object.keys(manifest.files).length === 0) rmSync(manifestFile, { force: true });
    else writeAtomic(manifestFile, JSON.stringify(manifest, null, 2));
    return true;
  }

  /** {@link capturePreEdit}, plus whether this call created the entry (`false`: already captured). */
  capturePreEditDetailed(input: {
    readonly threadId: string;
    readonly turnId: string;
    readonly worktreeRoot: string;
    readonly filePath: string;
  }): { readonly snapshot: PreEditFileSnapshot; readonly created: boolean } {
    // Exact: a name is kept verbatim (`notes.txt ` is never trimmed onto `notes.txt`).
    const safePath = resolveContainedPath(input.worktreeRoot, input.filePath, {
      forWrite: true,
      exact: true,
    });
    const rootReal = realpathSync(input.worktreeRoot);
    const rawRel = relative(rootReal, safePath);
    // Convert only the host separator (`\` on Windows) so literal `\` in POSIX names stays intact.
    const relPath = sep === '/' ? rawRel : rawRel.replaceAll(sep, '/');

    const manifestFile = this.manifestPath(input.worktreeRoot, input.threadId, input.turnId);
    const existing = this.loadManifest(input.worktreeRoot, input.threadId, input.turnId);
    const manifest: TurnCheckpointManifest = existing ?? {
      threadId: input.threadId,
      turnId: input.turnId,
      worktreeRoot: rootReal,
      createdAt: Date.now(),
      files: {},
    };

    const alreadyCaptured = manifest.files[relPath];
    if (alreadyCaptured) {
      return { snapshot: alreadyCaptured, created: false };
    }

    let snapshot: PreEditFileSnapshot;
    if (existsSync(safePath)) {
      const bytes = readFileSync(safePath);
      const sha256 = sha256Hex(bytes);
      const blob = this.blobPath(input.worktreeRoot, sha256);
      if (!existsSync(blob)) {
        writeAtomic(blob, bytes);
      }
      snapshot = {
        relativePath: relPath,
        existed: true,
        sha256,
        byteLength: bytes.byteLength,
        capturedAt: Date.now(),
      };
    } else {
      snapshot = {
        relativePath: relPath,
        existed: false,
        capturedAt: Date.now(),
      };
    }

    manifest.files[relPath] = snapshot;
    writeAtomic(manifestFile, JSON.stringify(manifest, null, 2));
    return { snapshot, created: true };
  }

  /**
   * Rewinds all files mutated during `(threadId, turnId)` without touching Git history
   * or any unrelated dirty files in the working tree.
   */
  rewindTurn(input: {
    readonly threadId: string;
    readonly turnId: string;
    readonly worktreeRoot: string;
  }): RewindTurnResult {
    const manifest = this.loadManifest(input.worktreeRoot, input.threadId, input.turnId);
    if (!manifest) {
      return { rewound: false, restoredFiles: [], removedFiles: [] };
    }

    const { restoredFiles, removedFiles, skippedFiles, skippedReasons } = this.restoreSnapshots(
      input.worktreeRoot,
      Object.values(manifest.files),
    );
    return {
      rewound: skippedFiles.length === 0,
      restoredFiles,
      removedFiles,
      skippedFiles,
      skippedReasons,
    };
  }

  /** Restores an explicit list of pre-edit snapshots (used when merging shadow and legacy stores). */
  restoreSelectedSnapshots(
    worktreeRoot: string,
    snapshots: readonly PreEditFileSnapshot[],
  ): RewindTurnResult {
    const { restoredFiles, removedFiles, skippedFiles, skippedReasons } = this.restoreSnapshots(
      worktreeRoot,
      snapshots,
    );
    return {
      rewound: skippedFiles.length === 0,
      restoredFiles,
      removedFiles,
      skippedFiles,
      skippedReasons,
    };
  }

  /** Returns true when `(threadId, turnId)` has a recorded pre-edit checkpoint manifest. */
  hasTurnCheckpoint(threadId: string, turnId: string, worktreeRoot: string): boolean {
    return this.findManifestFile(worktreeRoot, threadId, turnId) !== null;
  }

  /**
   * Rewinds all checkpoints from `turnId` through the latest recorded turn in `threadId`
   * by merging the earliest pre-edit snapshot per file across `turnId..latest`.
   * Respects `scope` (`'code' | 'conversation' | 'both'`). A reset of an unfinished attempt
   * (another target, a changed range, an unverifiable pending path, or a code rewind whose target
   * has no readable manifest) writes no file and reports its completed and pending paths.
   */
  rewindFromTurn(input: {
    readonly threadId: string;
    readonly turnId: string;
    readonly worktreeRoot: string;
    readonly scope?: RewindScope;
  }): RewindTurnResult & { readonly scope: RewindScope; readonly turnsIncluded: number } {
    const scope: RewindScope = input.scope ?? 'both';
    const manifests = this.listTurnCheckpoints(input.threadId, input.worktreeRoot);
    const startIdx = manifests.findIndex((m) => m.turnId === input.turnId);
    if (startIdx < 0) {
      // No readable target (e.g. its manifest became unreadable after a partial rewind): an open
      // attempt would otherwise block the thread forever, since no rewind can reach the reset
      // below. Retire it without restoring anything.
      const stranded =
        scope === 'conversation'
          ? null
          : this.loadRewindAttempt(input.worktreeRoot, input.threadId);
      if (stranded) return this.resetRewindAttempt(input, stranded, scope);
      return { rewound: false, restoredFiles: [], removedFiles: [], scope, turnsIncluded: 0 };
    }

    const slice = manifests.slice(startIdx);
    if (scope === 'conversation') {
      return {
        rewound: true,
        restoredFiles: [],
        removedFiles: [],
        scope,
        turnsIncluded: slice.length,
      };
    }

    // An unfinished attempt binds the thread to its target and checkpoint range: another target
    // could restore paths the first one finished (and the user may have edited since) to
    // different bytes, and a range that gained a turn may hold edits to a path the attempt already
    // marked done. Such a stuck attempt (or an unreadable progress file) is reset without writing
    // any file; the next request runs a fresh attempt.
    const turnIds = slice.map((m) => m.turnId);
    const prior = this.loadRewindAttempt(input.worktreeRoot, input.threadId);
    if (
      prior === 'unreadable' ||
      (prior &&
        (prior.targetTurnId !== input.turnId ||
          prior.turnIds === undefined ||
          prior.turnIds.length !== turnIds.length ||
          prior.turnIds.some((id, i) => id !== turnIds[i])))
    ) {
      return this.resetRewindAttempt(input, prior, scope);
    }

    // Earliest pre-edit snapshot wins per path so rewinding an earlier turn undoes later turns too.
    const earliestByPath = new Map<string, PreEditFileSnapshot>();
    for (const manifest of slice) {
      for (const snap of Object.values(manifest.files)) {
        if (!earliestByPath.has(snap.relativePath)) {
          earliestByPath.set(snap.relativePath, snap);
        }
      }
    }

    // A pending path's restore was interrupted (stop, or a failed progress save). Already at its
    // snapshot state => it finished; otherwise the outcome is unknown and the file may hold edits
    // the user made since, so the attempt is reset without writing anything.
    const priorPending = prior ? [...new Set(prior.pendingPaths ?? [])] : [];
    const verifiedPending: string[] = [];
    const unverified: string[] = [];
    for (const rel of priorPending) {
      const snap = earliestByPath.get(rel);
      if (snap && this.isAtSnapshot(input.worktreeRoot, snap)) verifiedPending.push(rel);
      else unverified.push(rel);
    }
    if (unverified.length > 0) {
      let reason = 'rewind_attempt_reset';
      try {
        this.clearRewindAttempt(input.worktreeRoot, input.threadId);
      } catch {
        reason = 'rewind_attempt_reset_failed';
      }
      return {
        rewound: false,
        restoredFiles: [],
        removedFiles: [],
        // Like any reset: every path the cleared attempt restored (or may have) loses its retry
        // protection, so all of them are reported.
        skippedFiles:
          reason === 'rewind_attempt_reset'
            ? // Restored paths lose their retry protection too: the next attempt rewrites them.
              [...new Set([...(prior?.completedPaths ?? []), ...priorPending])]
                .sort()
                .slice(0, REWIND_RESET_MAX_FILES)
            : [],
        skippedReasons: { _: reason },
        attemptReason: reason,
        scope,
        turnsIncluded: 0,
      };
    }

    // Progress is written once as a header before the first restore, then appended O(1) per step
    // (`pending` before changing the file, `done` or `clear_pending` after), so large rewinds do
    // not rewrite the entire completed list on every path. Each fresh attempt gets a unique
    // `attemptId` (and clears any orphan `.jsonl` before publishing its header) so leftover
    // journal lines from a previous attempt can never enter a new one.
    const attemptId = prior?.attemptId ?? (prior ? undefined : randomUUID());
    const attempt: RewindAttemptFile = {
      ...(attemptId !== undefined ? { attemptId } : {}),
      threadId: input.threadId,
      targetTurnId: input.turnId,
      completedPaths: [...(prior?.completedPaths ?? []), ...verifiedPending],
      startedAt: prior?.startedAt ?? Date.now(),
      turnIds,
      pendingPaths: [],
    };
    const completed = new Set(attempt.completedPaths);
    const restoredFiles: string[] = [];
    const removedFiles: string[] = [];
    const skippedFiles: string[] = [];
    const skippedReasons: Record<string, string> = Object.create(null);
    let saved = prior !== null;
    if (saved && verifiedPending.length > 0) {
      for (const rel of verifiedPending) {
        this.appendRewindStep(input.worktreeRoot, input.threadId, 'done', rel, attemptId);
      }
    }
    for (const snap of earliestByPath.values()) {
      if (completed.has(snap.relativePath)) continue;
      if (!saved) {
        // Clear any orphan journal left behind by an interrupted cleanup before writing the new
        // header; a failure throws here, so no header is ever published over a stale journal.
        this.removeRewindJournal(input.worktreeRoot, input.threadId);
        this.saveRewindAttempt(input.worktreeRoot, attempt);
        saved = true;
      }
      this.appendRewindStep(
        input.worktreeRoot,
        input.threadId,
        'pending',
        snap.relativePath,
        attemptId,
      );
      const one = this.restoreSnapshots(input.worktreeRoot, [snap]);
      restoredFiles.push(...one.restoredFiles);
      removedFiles.push(...one.removedFiles);
      skippedFiles.push(...one.skippedFiles);
      Object.assign(skippedReasons, one.skippedReasons);
      if (one.skippedFiles.length === 0) {
        completed.add(snap.relativePath);
        this.appendRewindStep(
          input.worktreeRoot,
          input.threadId,
          'done',
          snap.relativePath,
          attemptId,
        );
      } else {
        // A skipped path was not changed (atomic write / remove failed before touching it).
        this.appendRewindStep(
          input.worktreeRoot,
          input.threadId,
          'clear_pending',
          snap.relativePath,
          attemptId,
        );
      }
    }
    if (skippedFiles.length === 0 && saved) {
      this.clearRewindAttempt(input.worktreeRoot, input.threadId);
    }

    return {
      rewound: skippedFiles.length === 0,
      restoredFiles,
      removedFiles,
      skippedFiles,
      skippedReasons,
      scope,
      turnsIncluded: slice.length,
    };
  }

  private rewindAttemptPath(worktreeRoot: string, threadId: string): string {
    return join(this.resolveBaseDir(worktreeRoot), 'rewinds', `${sanitizeSegment(threadId)}.json`);
  }

  private rewindAttemptJournalPath(worktreeRoot: string, threadId: string): string {
    return join(this.resolveBaseDir(worktreeRoot), 'rewinds', `${sanitizeSegment(threadId)}.jsonl`);
  }

  /**
   * True when `worktreeRoot` has an unfinished legacy rewind attempt on disk (for `threadId` if
   * provided, or for any thread in `worktreeRoot` if omitted). Fails closed on unreadable dir.
   */
  hasOpenRewindAttempt(worktreeRoot: string, threadId?: string): boolean {
    try {
      if (threadId !== undefined) {
        return existsSync(this.rewindAttemptPath(worktreeRoot, threadId));
      }
      const dir = join(this.resolveBaseDir(worktreeRoot), 'rewinds');
      if (!existsSync(dir)) return false;
      return readdirSync(dir).some((entry) => entry.endsWith('.json'));
    } catch {
      return true;
    }
  }

  /**
   * Clears an unfinished attempt without writing any file and reports the reset:
   * `skippedReasons._ = 'rewind_attempt_reset'` with the capped, deduplicated union of its
   * completed and pending paths (every one loses its retry protection), or
   * `'rewind_attempt_reset_failed'` with no paths when clearing fails.
   */
  private resetRewindAttempt(
    input: { readonly threadId: string; readonly worktreeRoot: string },
    prior: RewindAttemptFile | 'unreadable',
    scope: RewindScope,
  ): RewindTurnResult & { readonly scope: RewindScope; readonly turnsIncluded: number } {
    let reason = 'rewind_attempt_reset';
    try {
      this.clearRewindAttempt(input.worktreeRoot, input.threadId);
    } catch {
      reason = 'rewind_attempt_reset_failed';
    }
    return {
      rewound: false,
      restoredFiles: [],
      removedFiles: [],
      skippedFiles:
        reason === 'rewind_attempt_reset' && prior !== 'unreadable'
          ? [...new Set([...prior.completedPaths, ...(prior.pendingPaths ?? [])])]
              .sort()
              .slice(0, REWIND_RESET_MAX_FILES)
          : [],
      skippedReasons: { _: reason },
      attemptReason: reason,
      scope,
      turnsIncluded: 0,
    };
  }

  /** The thread's unfinished `rewindFromTurn` attempt, `null`, or `'unreadable'` (fail closed). */
  private loadRewindAttempt(
    worktreeRoot: string,
    threadId: string,
  ): RewindAttemptFile | null | 'unreadable' {
    const file = this.rewindAttemptPath(worktreeRoot, threadId);
    if (!existsSync(file)) return null;
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<RewindAttemptFile>;
      if (
        raw.threadId !== threadId ||
        typeof raw.targetTurnId !== 'string' ||
        !Array.isArray(raw.completedPaths) ||
        !raw.completedPaths.every((p) => typeof p === 'string') ||
        typeof raw.startedAt !== 'number' ||
        (raw.attemptId !== undefined && typeof raw.attemptId !== 'string') ||
        (raw.turnIds !== undefined &&
          (!Array.isArray(raw.turnIds) || !raw.turnIds.every((t) => typeof t === 'string'))) ||
        (raw.pendingPaths !== undefined &&
          (!Array.isArray(raw.pendingPaths) ||
            !raw.pendingPaths.every((p) => typeof p === 'string')))
      ) {
        return 'unreadable';
      }
      const completed = new Set<string>(raw.completedPaths);
      const pending = new Set<string>(raw.pendingPaths ?? []);
      const journal = this.rewindAttemptJournalPath(worktreeRoot, threadId);
      if (existsSync(journal)) {
        const lines = readFileSync(journal, 'utf8').split('\n');
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          const entry = JSON.parse(trimmed) as {
            attemptId?: unknown;
            op?: unknown;
            path?: unknown;
          };
          if (typeof entry.path !== 'string') return 'unreadable';
          // Ignore entries belonging to a different attempt generation (e.g. an orphan journal).
          if (raw.attemptId !== undefined && entry.attemptId !== raw.attemptId) continue;
          if (raw.attemptId === undefined && entry.attemptId !== undefined) continue;
          if (entry.op === 'pending') {
            pending.add(entry.path);
          } else if (entry.op === 'done') {
            pending.delete(entry.path);
            completed.add(entry.path);
          } else if (entry.op === 'clear_pending') {
            pending.delete(entry.path);
          } else {
            return 'unreadable';
          }
        }
      }
      return {
        ...(raw.attemptId !== undefined ? { attemptId: raw.attemptId } : {}),
        threadId: raw.threadId,
        targetTurnId: raw.targetTurnId,
        completedPaths: [...completed],
        startedAt: raw.startedAt,
        ...(raw.turnIds !== undefined ? { turnIds: raw.turnIds } : {}),
        pendingPaths: [...pending],
      };
    } catch {
      return 'unreadable';
    }
  }

  private saveRewindAttempt(worktreeRoot: string, attempt: RewindAttemptFile): void {
    writeAtomic(this.rewindAttemptPath(worktreeRoot, attempt.threadId), JSON.stringify(attempt));
  }

  private appendRewindStep(
    worktreeRoot: string,
    threadId: string,
    op: 'pending' | 'done' | 'clear_pending',
    relPath: string,
    attemptId?: string,
  ): void {
    const file = this.rewindAttemptJournalPath(worktreeRoot, threadId);
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(
      file,
      `${JSON.stringify({ ...(attemptId !== undefined ? { attemptId } : {}), op, path: relPath })}\n`,
      'utf8',
    );
  }

  /**
   * Retires the thread's attempt. Removing the header is the commit point (a later request sees
   * no attempt), so only that failure throws; the journal is cleanup: a leftover one is ignored by
   * attempt id and must be removed before a new header is published (see `rewindFromTurn`).
   */
  private clearRewindAttempt(worktreeRoot: string, threadId: string): void {
    rmSync(this.rewindAttemptPath(worktreeRoot, threadId), { force: true });
    try {
      this.removeRewindJournal(worktreeRoot, threadId);
    } catch {
      // Cleanup only; the next attempt's header publish removes it first or fails.
    }
  }

  /** Unlinks the attempt's step journal (throws on failure). */
  private removeRewindJournal(worktreeRoot: string, threadId: string): void {
    rmSync(this.rewindAttemptJournalPath(worktreeRoot, threadId), { force: true });
  }

  /**
   * Lists all stored checkpoint manifests for `threadId` in `worktreeRoot`, merging the current and
   * pre-rename locations (a turn present in both is read from the current one).
   */
  listTurnCheckpoints(threadId: string, worktreeRoot: string): readonly TurnCheckpointManifest[] {
    const seen = new Set<string>();
    const out: TurnCheckpointManifest[] = [];
    for (const base of this.readBaseDirs(worktreeRoot)) {
      const dir = join(base, 'turns', sanitizeSegment(threadId));
      if (!existsSync(dir)) continue;
      for (const entry of readdirSync(dir)) {
        if (!entry.endsWith('.json') || seen.has(entry)) continue;
        try {
          out.push(JSON.parse(readFileSync(join(dir, entry), 'utf8')) as TurnCheckpointManifest);
          seen.add(entry);
        } catch {
          // Ignore corrupt manifest entries.
        }
      }
    }
    return out.sort((a, b) => a.createdAt - b.createdAt);
  }
}
