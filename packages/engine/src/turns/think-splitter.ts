/**
 * @primitive Streaming `<think>` / `<thought>` / `<reasoning>` tag splitter (engine service).
 * @invariants
 * - Splits inline reasoning tags emitted inside prose streams into separate `onThought` and
 *   `onProse` callbacks in real time, including tags split across arbitrary chunk boundaries.
 * - Buffers at most `MAX_TAG_LEN` trailing characters when an incomplete `<` prefix is seen;
 *   never drops text on unclosed tags (`flush()` drains remaining buffered text).
 * - Case-insensitive tag matching; ignores unrelated `<...>` angle brackets (e.g. generics or HTML).
 * @consumers `DurableChatService` (`durable-chat.ts`)
 */

export interface ThinkTagSplitterCallbacks {
  readonly onProse: (text: string) => void;
  readonly onThought: (text: string) => void;
}

const OPEN_TAGS = ['<think>', '<thought>', '<reasoning>'] as const;
const CLOSE_TAGS = ['</think>', '</thought>', '</reasoning>'] as const;

function partialTagSuffixLength(text: string, tags: readonly string[]): number {
  const lower = text.toLowerCase();
  const maxCheck = Math.min(lower.length, 12);
  for (let len = maxCheck; len >= 1; len -= 1) {
    const tail = lower.slice(lower.length - len);
    if (!tail.startsWith('<')) continue;
    for (const tag of tags) {
      if (tag.startsWith(tail)) return len;
    }
  }
  return 0;
}

function findEarliestTag(
  text: string,
  tags: readonly string[],
): { index: number; tag: string } | null {
  const lower = text.toLowerCase();
  let bestIndex = -1;
  let bestTag = '';
  for (const tag of tags) {
    const idx = lower.indexOf(tag);
    if (idx !== -1 && (bestIndex === -1 || idx < bestIndex)) {
      bestIndex = idx;
      bestTag = tag;
    }
  }
  return bestIndex === -1 ? null : { index: bestIndex, tag: bestTag };
}

export class ThinkTagSplitter {
  private readonly onProse: (text: string) => void;
  private readonly onThought: (text: string) => void;
  private activeCloseTag: string | null = null;
  private pending = '';
  private sawLeadingProse = false;

  constructor(callbacks: ThinkTagSplitterCallbacks) {
    this.onProse = callbacks.onProse;
    this.onThought = callbacks.onThought;
  }

  push(chunk: string): void {
    if (!chunk) return;
    this.pending += chunk;

    while (this.pending.length > 0) {
      if (this.activeCloseTag === null) {
        const hit = findEarliestTag(this.pending, OPEN_TAGS);
        if (hit) {
          const before = this.pending.slice(0, hit.index);
          if (before.length > 0) {
            if (before.trim().length > 0) this.sawLeadingProse = true;
            if (this.sawLeadingProse) this.onProse(before);
          }
          this.pending = this.pending.slice(hit.index + hit.tag.length);
          this.activeCloseTag = `</${hit.tag.slice(1)}`;
          continue;
        }
        const hold = partialTagSuffixLength(this.pending, OPEN_TAGS);
        const emitLen = this.pending.length - hold;
        if (emitLen > 0) {
          const emit = this.pending.slice(0, emitLen);
          if (emit.trim().length > 0) this.sawLeadingProse = true;
          if (this.sawLeadingProse) this.onProse(emit);
          this.pending = this.pending.slice(emitLen);
        }
        return;
      }

      const closeTags = [this.activeCloseTag] as const;
      const hit = findEarliestTag(this.pending, closeTags);
      if (hit) {
        const thoughtPart = this.pending.slice(0, hit.index);
        if (thoughtPart.length > 0) this.onThought(thoughtPart);
        this.pending = this.pending.slice(hit.index + hit.tag.length);
        this.activeCloseTag = null;
        continue;
      }
      const hold = partialTagSuffixLength(this.pending, closeTags);
      const emitLen = this.pending.length - hold;
      if (emitLen > 0) {
        this.onThought(this.pending.slice(0, emitLen));
        this.pending = this.pending.slice(emitLen);
      }
      return;
    }
  }

  flush(): void {
    if (!this.pending) return;
    const rest = this.pending;
    this.pending = '';
    if (this.activeCloseTag !== null) {
      this.onThought(rest);
      this.activeCloseTag = null;
    } else if (this.sawLeadingProse || rest.trim().length > 0) {
      this.onProse(rest);
    }
  }
}

export { CLOSE_TAGS, OPEN_TAGS };
