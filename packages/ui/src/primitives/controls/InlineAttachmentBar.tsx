import type { JSX } from '@solidjs/web';
import { For, Show } from 'solid-js';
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
  readonly class?: string;
}

const MAX_INLINE_DATA_URL_BYTES = 24_000;
const MAX_ATTACHMENT_COUNT = 6;

let nextAttachmentSeq = 0;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.round(kb)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

function readFileAsDataUrl(file: File): Promise<string | undefined> {
  if (file.size > MAX_INLINE_DATA_URL_BYTES || typeof FileReader === 'undefined') {
    return Promise.resolve(undefined);
  }
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      resolve(typeof reader.result === 'string' ? reader.result : undefined);
    };
    reader.onerror = () => resolve(undefined);
    reader.readAsDataURL(file);
  });
}

export async function readFileListAttachments(
  files: FileList | readonly File[],
): Promise<readonly InlinePromptAttachment[]> {
  const list = Array.from(files).slice(0, MAX_ATTACHMENT_COUNT);
  const out: InlinePromptAttachment[] = [];
  for (const file of list) {
    nextAttachmentSeq += 1;
    const dataUrl = await readFileAsDataUrl(file);
    out.push({
      id: `att-${Date.now()}-${nextAttachmentSeq}`,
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
  event.preventDefault();
  return readFileListAttachments(collected);
}

export function serializeInlineAttachments(
  attachments: readonly InlinePromptAttachment[],
): readonly Record<string, unknown>[] {
  return attachments.slice(0, MAX_ATTACHMENT_COUNT).map((item) => ({
    name: item.name,
    mimeType: item.mimeType,
    sizeBytes: item.sizeBytes,
    ...(item.dataUrl && item.dataUrl.length <= MAX_INLINE_DATA_URL_BYTES
      ? { dataUrl: item.dataUrl }
      : {}),
  }));
}

/**
 * @primitive InlineAttachmentBar
 * @invariants
 * - Generic, domain-free file/image attachment strip for inline prompt inputs (clipboard paste + file picker).
 * - Owns the hidden `<input type="file" />` inside `primitives/controls/*` so feature modules never render raw inputs.
 * - Caps attached items and inline data URLs to stay well inside GenUI JSON payload bounds; uses Warm Usagi tokens only.
 * @consumers `GenUiChoice`, `GenUiResponseBar`, `GenUiPagedPrompt`
 */
export function InlineAttachmentBar(props: InlineAttachmentBarProps): JSX.Element {
  let fileInputRef: HTMLInputElement | undefined;

  const handleFilesSelected = (files: FileList | null): void => {
    if (!files || files.length === 0 || props.disabled) return;
    void readFileListAttachments(files).then((added) => {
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

      <Show when={!props.disabled}>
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
