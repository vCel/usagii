import type { GitDiffFile, GitDiffHunk, GitDiffLine } from '@usagii/shared';

function hashHunkId(key: string): string {
  return new Bun.CryptoHasher('sha256').update(key).digest('hex').slice(0, 16);
}

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

function stripPrefix(rawPath: string): string {
  if (rawPath.startsWith('a/') || rawPath.startsWith('b/')) {
    return rawPath.slice(2);
  }
  return rawPath;
}

/**
 * Parses `git diff` / `git diff --cached` unified patch output into structured files,
 * hunks (including independently applicable patch snippets), and numbered lines for Unified/Split UIs.
 */
export function parseUnifiedDiff(rawDiff: string): GitDiffFile[] {
  const normalized = rawDiff.replace(/\r\n/g, '\n');
  if (normalized.trim().length === 0) {
    return [];
  }

  const lines = normalized.split('\n');
  const files: GitDiffFile[] = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    if (!line.startsWith('diff --git ')) {
      i += 1;
      continue;
    }

    const headerParts = line.slice('diff --git '.length).split(' ');
    let oldPath = stripPrefix(headerParts[0] ?? 'unknown');
    let newPath = stripPrefix(headerParts[1] ?? oldPath);
    let status: GitDiffFile['status'] = 'modified';
    let isBinary = false;
    const preamble: string[] = [line];

    i += 1;
    while (i < lines.length) {
      const next = lines[i] ?? '';
      if (next.startsWith('diff --git ') || next.startsWith('@@ ')) {
        break;
      }
      preamble.push(next);
      if (next.startsWith('new file mode ')) {
        status = 'added';
      } else if (next.startsWith('deleted file mode ')) {
        status = 'deleted';
      } else if (next.startsWith('rename from ')) {
        status = 'renamed';
        oldPath = next.slice('rename from '.length);
      } else if (next.startsWith('rename to ')) {
        status = 'renamed';
        newPath = next.slice('rename to '.length);
      } else if (next.startsWith('--- ') && next !== '--- /dev/null') {
        oldPath = stripPrefix(next.slice(4));
      } else if (next.startsWith('+++ ') && next !== '+++ /dev/null') {
        newPath = stripPrefix(next.slice(4));
      } else if (next.startsWith('Binary files ') || next === 'GIT binary patch') {
        isBinary = true;
      }
      i += 1;
    }

    const hunks: GitDiffHunk[] = [];
    let addedCount = 0;
    let removedCount = 0;

    while (i < lines.length && (lines[i] ?? '').startsWith('@@ ')) {
      const hunkHeader = lines[i] ?? '';
      const match = HUNK_HEADER_RE.exec(hunkHeader);
      const oldStart = match ? Number.parseInt(match[1] ?? '0', 10) : 0;
      const oldLines = match?.[2] !== undefined ? Number.parseInt(match[2], 10) : 1;
      const newStart = match ? Number.parseInt(match[3] ?? '0', 10) : 0;
      const newLines = match?.[4] !== undefined ? Number.parseInt(match[4], 10) : 1;

      const rawHunkBody: string[] = [];
      const diffLines: GitDiffLine[] = [];
      let oldCursor = oldStart;
      let newCursor = newStart;

      i += 1;
      while (i < lines.length) {
        const bodyLine = lines[i] ?? '';
        if (bodyLine.startsWith('diff --git ') || bodyLine.startsWith('@@ ')) {
          break;
        }
        if (i === lines.length - 1 && bodyLine === '') {
          i += 1;
          break;
        }
        if (bodyLine.startsWith('+')) {
          rawHunkBody.push(bodyLine);
          diffLines.push({
            kind: 'add',
            oldLine: null,
            newLine: newCursor,
            text: bodyLine.slice(1),
          });
          newCursor += 1;
          addedCount += 1;
        } else if (bodyLine.startsWith('-')) {
          rawHunkBody.push(bodyLine);
          diffLines.push({
            kind: 'del',
            oldLine: oldCursor,
            newLine: null,
            text: bodyLine.slice(1),
          });
          oldCursor += 1;
          removedCount += 1;
        } else if (bodyLine.startsWith(' ')) {
          rawHunkBody.push(bodyLine);
          diffLines.push({
            kind: 'context',
            oldLine: oldCursor,
            newLine: newCursor,
            text: bodyLine.slice(1),
          });
          oldCursor += 1;
          newCursor += 1;
        } else if (bodyLine.startsWith('\\ No newline at end of file')) {
          rawHunkBody.push(bodyLine);
        } else {
          break;
        }
        i += 1;
      }

      const patch = `${preamble.join('\n')}\n${hunkHeader}\n${rawHunkBody.join('\n')}\n`;
      const hunkId = hashHunkId(`${newPath}:${oldStart}:${newStart}:${hunkHeader}:${hunks.length}`);
      hunks.push({
        hunkId,
        header: hunkHeader.slice(0, 256),
        oldStart,
        oldLines,
        newStart,
        newLines,
        patch,
        lines: diffLines,
      });
    }

    files.push({
      oldPath,
      newPath,
      status,
      isBinary,
      addedCount,
      removedCount,
      hunks,
    });
  }

  return files;
}
