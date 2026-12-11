import type { JSX } from '@solidjs/web';
import { createSignal, For, Show } from 'solid-js';
import { Button } from '../../components/primitives/Button';
import { cn } from '../../lib/cn';
import { FileText, Image, Plus, X } from '../icon';

/** Compact file/image attachment captured via clipboard paste or file picker inside an inline prompt. */
export interface InlinePromptAttachment {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly dataUrl?: string;
}

export interface InlineAttachmentBarProps {
  readonly attachments: readonly InlinePromptAttachment[];
  readonly disabled?: boolean;
  readonly onAdd: (items: readonly InlinePromptAttachment[]) => void;
  readonly onRemove: (id: string) => void;
  /**
   * Most attachments this bar may hold, for callers that share one allowance across several bars.
   * Defaults to `MAX_INLINE_ATTACHMENT_COUNT`.
   */
  readonly maxAttachments?: number;
  /** Wraps each file-picker read, so the caller can hold Submit until it finishes. */
  readonly trackRead?: <T>(read: Promise<T>) => Promise<T>;
  readonly class?: string;
}

/** Counts attachment reads still in flight, so a form can wait for them before it submits. */
export interface AttachmentReadTracker {
  /** True while at least one tracked read has not finished. */
  readonly reading: () => boolean;
  /** Tracks `read` until it settles (a failed read counts as finished) and returns it. */
  readonly track: <T>(read: Promise<T>) => Promise<T>;
}

/** Creates an {@link AttachmentReadTracker}. Call it inside a component. */
export function createAttachmentReadTracker(): AttachmentReadTracker {
  const [count, setCount] = createSignal(0);
  return {
    reading: () => count() > 0,
    track: (read) => {
      setCount((n) => n + 1);
      return read.finally(() => setCount((n) => Math.max(0, n - 1)));
    },
  };
}

/**
 * Longest inline `data:` URL kept for an attachment, counted in characters of the encoded URL
 * (base64 is about a third larger than the file). Mirrors `MAX_INLINE_ATTACHMENT_DATA_URL_CHARS` in
 * `@usagii/shared`, which the engine enforces; primitives stay free of shared imports.
 */
const MAX_INLINE_DATA_URL_CHARS = 32_768;
/** Most attachments one prompt keeps. Mirrors `MAX_INLINE_ATTACHMENTS` in `@usagii/shared`. */
export const MAX_INLINE_ATTACHMENT_COUNT = 6;
/**
 * Most data URL characters one whole answer carries, across every attachment list it sends. A GenUI
 * submit is at most 64 KiB of JSON, so this leaves room for the answer's other fields; a file that
 * would go past it is kept as "name only".
 */
export const MAX_INLINE_TOTAL_DATA_URL_CHARS = 40_000;

let nextAttachmentSeq = 0;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.round(kb)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

/** Length of `data:<mime>;base64,<payload>` for a file of `sizeBytes`. */
function estimatedDataUrlLength(sizeBytes: number, mimeType: string): number {
  return 'data:;base64,'.length + mimeType.length + Math.ceil(sizeBytes / 3) * 4;
}

function readFileAsDataUrl(file: File): Promise<string | undefined> {
  if (
    estimatedDataUrlLength(file.size, file.type || 'application/octet-stream') >
      MAX_INLINE_DATA_URL_CHARS ||
    typeof FileReader === 'undefined'
  ) {
    return Promise.resolve(undefined);
  }
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      resolve(
        typeof result === 'string' && result.length <= MAX_INLINE_DATA_URL_CHARS
          ? result
          : undefined,
      );
    };
    reader.onerror = () => resolve(undefined);
    reader.readAsDataURL(file);
  });
}

export async function readFileListAttachments(
  files: FileList | readonly File[],
): Promise<readonly InlinePromptAttachment[]> {
  const list = Array.from(files).slice(0, MAX_INLINE_ATTACHMENT_COUNT);
  const out: InlinePromptAttachment[] = [];
  for (const file of list) {
    nextAttachmentSeq += 1;
    // Taken before the read so overlapping reads never share an id.
    const seq = nextAttachmentSeq;
    const dataUrl = await readFileAsDataUrl(file);
    out.push({
      id: `att-${Date.now()}-${seq}`,
      name: file.name || (file.type.startsWith('image/') ? 'pasted-image.png' : 'attachment'),
      mimeType: file.type || 'application/octet-stream',
      sizeBytes: file.size,
      ...(dataUrl ? { dataUrl } : {}),
    });
  }
  return out;
}

export async function extractClipboardAttachments(
  event: ClipboardEvent,
): Promise<readonly InlinePromptAttachment[]> {
  const dt = event.clipboardData;
  if (!dt) return [];
  const collected: File[] = [];
  if (dt.files && dt.files.length > 0) {
    for (const file of Array.from(dt.files)) {
      collected.push(file);
    }
  } else if (dt.items && dt.items.length > 0) {
    for (const item of Array.from(dt.items)) {
      if (item.kind === 'file') {
        const file = item.getAsFile();
        if (file) collected.push(file);
      }
    }
  }
  if (collected.length === 0) return [];
  // Keep the browser's own paste when the clipboard also holds text (e.g. cells copied from a
  // spreadsheet carry both), so the typed answer still receives it.
  if (!dt.getData?.('text/plain')) event.preventDefault();
  return readFileListAttachments(collected);
}

/** Data URL characters a list of attachments carries. */
export function inlineDataUrlChars(attachments: readonly InlinePromptAttachment[]): number {
  let total = 0;
  for (const item of attachments) total += item.dataUrl?.length ?? 0;
  return total;
}

/**
 * Appends newly captured attachments, keeping at most `limit` in total (default
 * `MAX_INLINE_ATTACHMENT_COUNT`, never more). `dataUrlCharsElsewhere` counts data URLs the same
 * answer already carries in other lists; a new file whose content would push the answer past
 * `MAX_INLINE_TOTAL_DATA_URL_CHARS` is kept without its data URL, so its chip reads "name only".
 */
export function appendInlineAttachments(
  current: readonly InlinePromptAttachment[],
  added: readonly InlinePromptAttachment[],
  limit: number = MAX_INLINE_ATTACHMENT_COUNT,
  dataUrlCharsElsewhere = 0,
): readonly InlinePromptAttachment[] {
  if (added.length === 0) return current;
  const cap = Math.max(current.length, Math.min(limit, MAX_INLINE_ATTACHMENT_COUNT));
  let used = dataUrlCharsElsewhere + inlineDataUrlChars(current);
  const next = [...current];
  for (const item of added) {
    if (next.length >= cap) break;
    const size = item.dataUrl?.length ?? 0;
    if (size > 0 && used + size > MAX_INLINE_TOTAL_DATA_URL_CHARS) {
      const { dataUrl: _dropped, ...nameOnly } = item;
      next.push(nameOnly);
      continue;
    }
    used += size;
    next.push(item);
  }
  return next;
}

export function serializeInlineAttachments(
  attachments: readonly InlinePromptAttachment[],
): readonly Record<string, unknown>[] {
  return attachments.slice(0, MAX_INLINE_ATTACHMENT_COUNT).map((item) => ({
    name: item.name,
    mimeType: item.mimeType,
    sizeBytes: item.sizeBytes,
    ...(item.dataUrl && item.dataUrl.length <= MAX_INLINE_DATA_URL_CHARS
      ? { dataUrl: item.dataUrl }
      : {}),
  }));
}

/**
 * @primitive InlineAttachmentBar
 * @invariants
 * - Generic, domain-free file/image attachment strip for inline prompt inputs (clipboard paste + file picker).
 * - Owns the hidden `<input type="file" />` inside `primitives/controls/*` so feature modules never render raw inputs.
 * - Caps attached items (`MAX_INLINE_ATTACHMENT_COUNT` in total, enforced by `appendInlineAttachments`) and inline
 *   data URLs (by encoded length) to stay inside GenUI JSON payload bounds; a chip whose file was too large to
 *   inline is marked "name only" so the user knows its content is not sent. Uses Warm Usagi tokens only.
 * @consumers `GenUiChoice`, `GenUiResponseBar`, `GenUiPagedPrompt`
 */
export function InlineAttachmentBar(props: InlineAttachmentBarProps): JSX.Element {
  let fileInputRef: HTMLInputElement | undefined;

  const handleFilesSelected = (files: FileList | null): void => {
    if (!files || files.length === 0 || props.disabled) return;
    const read = readFileListAttachments(files);
    void (props.trackRead ? props.trackRead(read) : read).then((added) => {
      if (added.length > 0) props.onAdd(added);
    });
  };

  return (
    <div class={cn('ura-inline-attach-bar', props.class)}>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        class="sr-only"
        tabindex={-1}
        aria-label="Attach files"
        disabled={props.disabled}
        onChange={(event) => {
          handleFilesSelected(event.currentTarget.files);
          event.currentTarget.value = '';
        }}
      />

      <Show when={props.attachments.length > 0}>
        <ul class="ura-inline-attach-chips list-none m-0 p-0" aria-label="Attached files">
          <For each={props.attachments}>
            {(item) => {
              const isImage = item.mimeType.startsWith('image/');
              return (
                <li class="ura-inline-attach-chip">
                  <Show
                    when={isImage}
                    fallback={
                      <FileText
                        class="w-3 h-3 stroke-icon shrink-0 text-fg-muted"
                        aria-hidden="true"
                      />
                    }
                  >
                    <Image class="w-3 h-3 stroke-icon shrink-0 text-fg-muted" aria-hidden="true" />
                  </Show>
                  <span class="ura-inline-attach-name truncate">{item.name}</span>
                  <span class="ura-inline-attach-size font-code text-fg-muted">
                    {formatBytes(item.sizeBytes)}
                  </span>
                  <Show when={!item.dataUrl}>
                    <span
                      class="ura-inline-attach-size text-fg-muted"
                      title="Too large to include with this answer, so only the file name and size are sent"
                    >
                      name only
                    </span>
                  </Show>
                  <Show when={!props.disabled}>
                    <button
                      type="button"
                      class="ura-inline-attach-remove"
                      aria-label={`Remove ${item.name}`}
                      onClick={() => props.onRemove(item.id)}
                    >
                      <X class="w-3 h-3 stroke-icon" aria-hidden="true" />
                    </button>
                  </Show>
                </li>
              );
            }}
          </For>
        </ul>
      </Show>

      <Show
        when={
          !props.disabled &&
          props.attachments.length < (props.maxAttachments ?? MAX_INLINE_ATTACHMENT_COUNT)
        }
      >
        <div class="ura-inline-attach-trigger-row">
          <Button
            size="xs"
            variant="ghost"
            disabled={props.disabled}
            onClick={() => fileInputRef?.click()}
          >
            <Plus class="w-3 h-3 stroke-icon" aria-hidden="true" />
            <span>Attach or paste file</span>
          </Button>
        </div>
      </Show>
    </div>
  );
}
