import { createHash } from 'node:crypto';

/**
 * @primitive SessionReadHashTracker
 * @invariants
 * - Tracks `Bun.hash()` content digests (falling back to Node `crypto.createHash('sha256')` when `Bun` is unavailable)
 *   and prior snapshots per `(sessionKey, normalizedFilePath)` during `fs_read`.
 * - Identical repeat reads return a compact 1-line unchanged receipt instead of re-emitting file contents.
 * - Modified repeat reads return a compact unified diff hunk when the diff is strictly `<50%` of the new file size;
 *   otherwise return full content.
 * - `resetSession(sessionKey)` clears tracked hashes whenever compaction runs so post-compaction reads return full text.
 * @consumers `WorktreeBroker`, `DurableChatService`, `BackgroundCompactor`, `context-handoff.test.ts`
 */

interface TrackedFileRead {
  readonly hash: string;
  readonly content: string;
}

export interface ReadHashResult {
  readonly kind: 'full' | 'unchanged' | 'diff';
  readonly content: string;
  readonly hash: string;
  readonly savedChars: number;
}

export function hashContent(
  content: string,
  bunRuntime: { hash?: (data: string) => number | bigint } | null | undefined = (
    globalThis as { Bun?: { hash?: (data: string) => number | bigint } }
  ).Bun,
): string {
  if (bunRuntime && typeof bunRuntime.hash === 'function') {
    return bunRuntime.hash(content).toString(16);
  }
  return createHash('sha256').update(content).digest('hex').slice(0, 16);
}

/**
 * Computes a compact unified diff hunk between `prev` and `next` using common prefix/suffix trimming
 * with 3 lines of surrounding context. Deterministic and O(N) on line count.
 */
function buildCompactUnifiedDiff(prev: string, next: string, filePath: string): string {
  const oldLines = prev.split(/\r?\n/);
  const newLines = next.split(/\r?\n/);

  let prefix = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) {
    prefix += 1;
  }

  let oldEnd = oldLines.length - 1;
  let newEnd = newLines.length - 1;
  while (oldEnd >= prefix && newEnd >= prefix && oldLines[oldEnd] === newLines[newEnd]) {
    oldEnd -= 1;
    newEnd -= 1;
  }

  const contextLines = 3;
  const hunkOldStart = Math.max(0, prefix - contextLines);
  const hunkNewStart = Math.max(0, prefix - contextLines);
  const hunkOldEnd = Math.min(oldLines.length - 1, oldEnd + contextLines);
  const hunkNewEnd = Math.min(newLines.length - 1, newEnd + contextLines);

  const oldCount = Math.max(0, hunkOldEnd - hunkOldStart + 1);
  const newCount = Math.max(0, hunkNewEnd - hunkNewStart + 1);

  const out: string[] = [
    `--- a/${filePath}`,
    `+++ b/${filePath}`,
    `@@ -${hunkOldStart + 1},${oldCount} +${hunkNewStart + 1},${newCount} @@`,
  ];

  for (let i = hunkOldStart; i < prefix; i += 1) {
    out.push(` ${oldLines[i] ?? ''}`);
  }
  for (let i = prefix; i <= oldEnd; i += 1) {
    out.push(`-${oldLines[i] ?? ''}`);
  }
  for (let i = prefix; i <= newEnd; i += 1) {
    out.push(`+${newLines[i] ?? ''}`);
  }
  for (let i = oldEnd + 1; i <= hunkOldEnd; i += 1) {
    out.push(` ${oldLines[i] ?? ''}`);
  }

  return out.join('\n');
}

export class SessionReadHashTracker {
  private readonly bySession = new Map<string, Map<string, TrackedFileRead>>();
  private readonly hashFn: (content: string) => string;

  constructor(options?: { readonly hashFn?: (content: string) => string }) {
    this.hashFn = options?.hashFn ?? hashContent;
  }

  processRead(input: {
    readonly sessionKey: string;
    readonly filePath: string;
    readonly content: string;
  }): ReadHashResult {
    const normalizedPath = input.filePath.replaceAll('\\', '/');
    const hash = this.hashFn(input.content);
    let files = this.bySession.get(input.sessionKey);
    if (!files) {
      files = new Map();
      this.bySession.set(input.sessionKey, files);
    }

    const previous = files.get(normalizedPath);
    if (!previous) {
      files.set(normalizedPath, { hash, content: input.content });
      return { kind: 'full', content: input.content, hash, savedChars: 0 };
    }

    if (previous.hash === hash && previous.content === input.content) {
      const lineCount = input.content.length === 0 ? 0 : input.content.split(/\r?\n/).length;
      const receipt = `[fs_read unchanged: ${normalizedPath} (${lineCount} lines, hash=${hash}) — content identical to prior read]`;
      return {
        kind: 'unchanged',
        content: receipt,
        hash,
        savedChars: Math.max(0, input.content.length - receipt.length),
      };
    }

    const diff = buildCompactUnifiedDiff(previous.content, input.content, normalizedPath);
    files.set(normalizedPath, { hash, content: input.content });

    if (input.content.length > 0 && diff.length < input.content.length * 0.5) {
      return {
        kind: 'diff',
        content: diff,
        hash,
        savedChars: Math.max(0, input.content.length - diff.length),
      };
    }

    return { kind: 'full', content: input.content, hash, savedChars: 0 };
  }

  hasTracked(sessionKey: string, filePath: string): boolean {
    return this.bySession.get(sessionKey)?.has(filePath.replaceAll('\\', '/')) ?? false;
  }

  resetSession(sessionKey: string): void {
    this.bySession.delete(sessionKey);
  }

  resetAll(): void {
    this.bySession.clear();
  }
}
