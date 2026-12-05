import { closeSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { ExplorerEntry } from '@usagii/shared';
import { resolveContainedPath, WorktreeBrokerError } from '../acp/worktree-broker';

const SKIPPED_DIRS = new Set(['.git', 'node_modules']);
const MAX_EXPLORER_ENTRIES = 500;
const MAX_PREVIEW_BYTES = 262_144;

function toForwardRel(baseRel: string, name: string): string {
  return baseRel ? `${baseRel.replace(/\\/g, '/').replace(/\/+$/, '')}/${name}` : name;
}

/**
 * Lists one directory strictly contained inside `rootPath` (enforced via `resolveContainedPath`),
 * skipping `.git` / `node_modules` and capping at 500 entries.
 */
export function listWorktreeDirectory(rootPath: string, relPath = ''): ExplorerEntry[] {
  const cleanRel = relPath.trim();
  const target = cleanRel
    ? resolveContainedPath(rootPath, cleanRel)
    : resolveContainedPath(rootPath, '.');
  const entries = readdirSync(target, { withFileTypes: true });
  const mapped: ExplorerEntry[] = [];

  for (const entry of entries) {
    if (SKIPPED_DIRS.has(entry.name)) continue;
    const childRel = toForwardRel(cleanRel, entry.name);
    const full = join(target, entry.name);
    let isDir = entry.isDirectory();
    let sizeBytes = 0;
    try {
      const st = statSync(full);
      isDir = st.isDirectory();
      sizeBytes = isDir ? 0 : st.size;
    } catch {
      continue;
    }
    mapped.push({
      name: entry.name,
      relPath: childRel,
      isDir,
      sizeBytes,
    });
  }

  mapped.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return mapped.slice(0, MAX_EXPLORER_ENTRIES);
}

/**
 * Reads a bounded UTF-8 file preview strictly inside `rootPath` (up to 256 KiB).
 * Binary files containing NUL bytes return `{ isBinary: true, content: '' }`.
 */
export function readWorktreeFilePreview(
  rootPath: string,
  relPath: string,
): {
  readonly isBinary: boolean;
  readonly truncated: boolean;
  readonly content: string;
} {
  if (!relPath.trim()) {
    throw new WorktreeBrokerError('path_denied');
  }
  const resolved = resolveContainedPath(rootPath, relPath);
  const st = statSync(resolved);
  if (!st.isFile()) {
    throw new WorktreeBrokerError('path_denied');
  }
  const toRead = Math.min(st.size, MAX_PREVIEW_BYTES);
  const buf = Buffer.alloc(toRead);
  const fd = openSync(resolved, 'r');
  try {
    let offset = 0;
    while (offset < toRead) {
      const readNow = readSync(fd, buf, offset, toRead - offset, offset);
      if (readNow <= 0) break;
      offset += readNow;
    }
    const slice = buf.subarray(0, offset);
    if (slice.includes(0)) {
      return { isBinary: true, truncated: st.size > MAX_PREVIEW_BYTES, content: '' };
    }
    return {
      isBinary: false,
      truncated: st.size > MAX_PREVIEW_BYTES,
      content: slice.toString('utf8'),
    };
  } finally {
    closeSync(fd);
  }
}
