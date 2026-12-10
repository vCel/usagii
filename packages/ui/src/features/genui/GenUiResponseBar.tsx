import type { JSX } from '@solidjs/web';
import { createSignal, Show } from 'solid-js';
import { Button, Textarea } from '../../components/primitives';
import {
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

  const trimmedNote = (): string | undefined => {
    const t = noteDraft().trim();
    return t.length > 0 ? t : undefined;
  };

  const serializedAttachments = (): readonly Record<string, unknown>[] | undefined => {
    const list = noteAttachments();
    return list.length > 0 ? serializeInlineAttachments(list) : undefined;
  };

  const handlePaste = (event: ClipboardEvent): void => {
    void extractClipboardAttachments(event).then((added) => {
      if (added.length > 0) {
        setNoteAttachments((prev) => [...prev, ...added]);
      }
    });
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
          <InlineAttachmentBar
            attachments={noteAttachments()}
            disabled={props.disabled}
            onAdd={(added) => setNoteAttachments((prev) => [...prev, ...added])}
            onRemove={(id) => setNoteAttachments((prev) => prev.filter((item) => item.id !== id))}
          />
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
                  disabled={props.disabled}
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
              disabled={props.disabled || props.submitDisabled}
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
