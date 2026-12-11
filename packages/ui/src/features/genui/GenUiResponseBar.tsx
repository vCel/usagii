import type { JSX } from '@solidjs/web';
import { createSignal, Show } from 'solid-js';
import { Button, Textarea } from '../../components/primitives';
import {
  appendInlineAttachments,
  createAttachmentReadTracker,
  extractClipboardAttachments,
  InlineAttachmentBar,
  type InlinePromptAttachment,
  serializeInlineAttachments,
} from '../../primitives/controls/InlineAttachmentBar';
import { Plus } from '../../primitives/icon';

/** Props for {@link GenUiResponseBar}. */
export interface GenUiResponseBarProps {
  readonly submitLabel: string;
  readonly submitDisabled?: boolean;
  readonly submitType?: 'button' | 'submit';
  readonly loading?: boolean;
  readonly settled?: boolean;
  readonly dismissed?: boolean;
  readonly settledSummary?: string;
  readonly attachedNote?: string;
  readonly disabled?: boolean;
  readonly notePlaceholder?: string;
  /**
   * Shows the file/image attachment strip in the note drawer and passes the files to `onSubmit` /
   * `onDismiss`. Off by default: only callers that forward the files to the engine opt in.
   */
  readonly allowAttachments?: boolean;
  /** Most note attachments allowed, when the caller shares the file allowance with other inputs. */
  readonly attachmentLimit?: number;
  /**
   * True while files for the same answer are still being read elsewhere on the card; Submit and
   * Dismiss wait for them, as they do for the note's own files.
   */
  readonly readingElsewhere?: boolean;
  /** Data URL characters the same answer already carries outside the note, for the shared budget. */
  readonly attachmentDataUrlCharsElsewhere?: number;
  /** Reports the note attachments held, so a caller can share one file allowance and budget. */
  readonly onAttachmentsChange?: (attachments: readonly InlinePromptAttachment[]) => void;
  readonly onSubmit?: (
    note: string | undefined,
    attachments?: readonly Record<string, unknown>[],
  ) => void;
  readonly onDismiss?: (
    note: string | undefined,
    attachments?: readonly Record<string, unknown>[],
  ) => void;
  readonly onNoteChange?: (note: string) => void;
}

/**
 * Shared response action bar for interactive user-input GenUI components (`Choice`, `Form`,
 * `SecretInput`, `PagedPrompt`): provides `+ Add note`, `Dismiss`, primary `Submit`, and the
 * calm settled receipt (preserving any attached note).
 */
export function GenUiResponseBar(props: GenUiResponseBarProps): JSX.Element {
  const [noteOpen, setNoteOpen] = createSignal(false);
  const [noteDraft, setNoteDraft] = createSignal('');
  const [noteAttachments, setNoteAttachments] = createSignal<readonly InlinePromptAttachment[]>([]);
  const noteReads = createAttachmentReadTracker();
  /** Files still loading would be left out of the answer, so the actions wait for them. */
  const waitingForFiles = (): boolean => noteReads.reading() || Boolean(props.readingElsewhere);

  const trimmedNote = (): string | undefined => {
    const t = noteDraft().trim();
    return t.length > 0 ? t : undefined;
  };

  const serializedAttachments = (): readonly Record<string, unknown>[] | undefined => {
    if (!props.allowAttachments) return undefined;
    const list = noteAttachments();
    return list.length > 0 ? serializeInlineAttachments(list) : undefined;
  };

  const updateNoteAttachments = (
    next: (prev: readonly InlinePromptAttachment[]) => readonly InlinePromptAttachment[],
  ): void => {
    const list = next(noteAttachments());
    setNoteAttachments(list);
    props.onAttachmentsChange?.(list);
  };

  const addNoteAttachments = (added: readonly InlinePromptAttachment[]): void => {
    updateNoteAttachments((prev) =>
      appendInlineAttachments(
        prev,
        added,
        props.attachmentLimit,
        props.attachmentDataUrlCharsElsewhere,
      ),
    );
  };

  const handlePaste = (event: ClipboardEvent): void => {
    if (!props.allowAttachments) return;
    void noteReads.track(extractClipboardAttachments(event)).then(addNoteAttachments);
  };

  const visibleAttachedNote = (): string | undefined =>
    props.attachedNote ?? (props.settled ? trimmedNote() : undefined);

  return (
    <div class="ura-genui-response-stack">
      <Show when={!props.settled && noteOpen()}>
        <div class="ura-genui-note-drawer">
          <Textarea
            label="Additional note"
            hideLabel
            value={noteDraft()}
            disabled={props.disabled}
            placeholder={
              props.notePlaceholder ??
              'Add extra context or caveats for the agent before continuing…'
            }
            onInput={(value) => {
              setNoteDraft(value);
              props.onNoteChange?.(value);
            }}
            onPaste={handlePaste}
          />
          <Show when={props.allowAttachments}>
            <InlineAttachmentBar
              attachments={noteAttachments()}
              disabled={props.disabled}
              maxAttachments={props.attachmentLimit}
              trackRead={noteReads.track}
              onAdd={addNoteAttachments}
              onRemove={(id) =>
                updateNoteAttachments((prev) => prev.filter((item) => item.id !== id))
              }
            />
          </Show>
        </div>
      </Show>

      <Show when={props.settled && visibleAttachedNote()}>
        {(note) => (
          <div class="ura-genui-attached-note">
            <span class="ura-genui-attached-note-label">Note:</span>
            <span>{note()}</span>
          </div>
        )}
      </Show>

      <div class="ura-genui-response-footer">
        <Show
          when={!props.settled}
          fallback={
            <Show when={props.settledSummary}>
              {(summary) => <span class="ura-genui-settled-summary">{summary()}</span>}
            </Show>
          }
        >
          <Button
            size="xs"
            variant="ghost"
            disabled={props.disabled}
            onClick={() => setNoteOpen((prev) => !prev)}
          >
            <Plus class="w-3 h-3 stroke-icon" aria-hidden="true" />
            <span>{noteOpen() ? 'Hide note' : 'Add note'}</span>
          </Button>

          <div class="ura-genui-response-actions">
            <Show when={props.onDismiss}>
              {(onDismiss) => (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={props.disabled || waitingForFiles()}
                  onClick={() => onDismiss()(trimmedNote(), serializedAttachments())}
                >
                  Dismiss
                </Button>
              )}
            </Show>
            <Button
              type={props.submitType ?? 'button'}
              variant="primary"
              size="sm"
              loading={props.loading}
              disabled={props.disabled || props.submitDisabled || waitingForFiles()}
              title={waitingForFiles() ? 'Waiting for attached files to finish loading' : undefined}
              onClick={
                props.submitType === 'submit'
                  ? undefined
                  : () => props.onSubmit?.(trimmedNote(), serializedAttachments())
              }
            >
              {props.submitLabel}
            </Button>
          </div>
        </Show>
      </div>
    </div>
  );
}
