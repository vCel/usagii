import type { JSX } from '@solidjs/web';
import { CHOICE_CUSTOM_ANSWER_ID, type UiActionRejectionCode } from '@usagii/shared';
import { createEffect, createMemo, createSignal, For, Match, Show, Switch } from 'solid-js';
import { Badge, Checkbox, Textarea } from '../../components/primitives';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import type { GenUiBlockStatus } from '../../lib/genui-store';
import { ChoiceCardGrid } from '../../primitives/controls/ChoiceCardGrid';
import {
  appendInlineAttachments,
  createAttachmentReadTracker,
  extractClipboardAttachments,
  InlineAttachmentBar,
  type InlinePromptAttachment,
  inlineDataUrlChars,
  MAX_INLINE_ATTACHMENT_COUNT,
  serializeInlineAttachments,
} from '../../primitives/controls/InlineAttachmentBar';
import { RadioRowList } from '../../primitives/controls/RadioRowList';
import { EmbeddedSection } from '../../primitives/inline-block/EmbeddedSection';
import { GenUiResponseBar } from './GenUiResponseBar';

const CUSTOM_ANSWER_OPTION_ID = CHOICE_CUSTOM_ANSWER_ID;
const CUSTOM_ANSWER_LABEL = 'Other…';

export interface GenUiChoiceOption {
  readonly id: string;
  readonly label: string;
  readonly desc?: string;
}

export interface GenUiChoiceProps {
  readonly question: string;
  readonly options: readonly GenUiChoiceOption[];
  readonly submitLabel?: string;
  readonly multiple?: boolean;
  readonly layout?: 'list' | 'cards';
  readonly allowCustomAnswer?: boolean;
  readonly status: GenUiBlockStatus;
  readonly submittedValue?: unknown;
  readonly rejectionCode?: UiActionRejectionCode;
  readonly turnActive: boolean;
  readonly onSubmit: (value: Record<string, unknown>) => Promise<void>;
  readonly onQuote?: (anchorEl: HTMLButtonElement) => void;
}

function extractSubmittedChoiceId(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const rec = value as Record<string, unknown>;
    const candidate = rec.choiceId ?? rec.id ?? rec.selected;
    if (typeof candidate === 'string') return candidate;
  }
  return null;
}

function extractSubmittedChoiceIds(value: unknown): string[] | null {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const rec = value as Record<string, unknown>;
    if (Array.isArray(rec.choiceIds)) {
      return rec.choiceIds.filter((item): item is string => typeof item === 'string');
    }
  }
  return null;
}

function isDismissedPayload(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    (value as Record<string, unknown>).dismissed === true
  );
}

function extractNotePayload(value: unknown): string | undefined {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const note = (value as Record<string, unknown>).note;
    if (typeof note === 'string' && note.trim().length > 0) return note.trim();
  }
  return undefined;
}

function extractCustomAnswerPayload(value: unknown): string | undefined {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const custom = (value as Record<string, unknown>).customAnswer;
    if (typeof custom === 'string' && custom.trim().length > 0) return custom.trim();
  }
  return undefined;
}

/**
 * Interactive single-select, multi-select, or card-button `Choice` macro embedded in chat via
 * `<EmbeddedSection />` with `+ Add note` and `Dismiss` support.
 */
export function GenUiChoice(props: GenUiChoiceProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [selected, setSelected] = createSignal<string | null>(null);
  const [multiSelected, setMultiSelected] = createSignal<readonly string[]>([]);
  const [customChecked, setCustomChecked] = createSignal(false);
  const [customAnswer, setCustomAnswer] = createSignal('');
  const [customAttachments, setCustomAttachments] = createSignal<readonly InlinePromptAttachment[]>(
    [],
  );
  const [noteAttachments, setNoteAttachments] = createSignal<readonly InlinePromptAttachment[]>([]);
  const customReads = createAttachmentReadTracker();

  /**
   * The custom answer and the note share one file allowance and one data budget, so the submitted
   * answer never holds more files or more data than the engine accepts.
   */
  const customAttachmentLimit = (): number =>
    Math.max(0, MAX_INLINE_ATTACHMENT_COUNT - noteAttachments().length);
  const noteAttachmentLimit = (): number =>
    Math.max(0, MAX_INLINE_ATTACHMENT_COUNT - customAttachments().length);
  const addCustomAttachments = (added: readonly InlinePromptAttachment[]): void => {
    setCustomAttachments((prev) =>
      appendInlineAttachments(
        prev,
        added,
        customAttachmentLimit(),
        inlineDataUrlChars(noteAttachments()),
      ),
    );
  };

  /** The generated "Other…" row is offered only when no listed option already uses its id. */
  const customAnswerOffered = (): boolean =>
    Boolean(props.allowCustomAnswer) &&
    !props.options.some((opt) => opt.id === CUSTOM_ANSWER_OPTION_ID);

  createEffect(
    () => ({
      settledIds: extractSubmittedChoiceIds(props.submittedValue),
      settledId: extractSubmittedChoiceId(props.submittedValue),
      settledCustom: extractCustomAnswerPayload(props.submittedValue),
    }),
    ({ settledIds, settledId, settledCustom }) => {
      if (settledIds !== null) {
        setMultiSelected(settledIds);
      }
      if (settledId !== null) {
        setSelected(settledId);
      }
      if (settledCustom !== undefined) {
        setCustomAnswer(settledCustom);
        setCustomChecked(true);
      }
    },
  );

  const isCustomActive = (): boolean =>
    customAnswerOffered() &&
    (props.multiple ? customChecked() : selected() === CUSTOM_ANSWER_OPTION_ID);

  const singleOptions = createMemo(() => {
    const base = props.options.map((opt) => ({
      id: opt.id,
      label: opt.label,
      description: opt.desc,
    }));
    if (!customAnswerOffered()) return base;
    return [
      ...base,
      {
        id: CUSTOM_ANSWER_OPTION_ID,
        label: CUSTOM_ANSWER_LABEL,
        description: 'Type a custom answer or paste a screenshot/file',
      },
    ];
  });

  const handleCustomPaste = (event: ClipboardEvent): void => {
    void customReads.track(extractClipboardAttachments(event)).then(addCustomAttachments);
  };

  const isDismissed = (): boolean =>
    props.status === 'submitted' && isDismissedPayload(props.submittedValue);
  const isSettled = (): boolean =>
    props.status === 'submitted' ||
    props.status === 'aborted' ||
    props.rejectionCode === 'stale_action' ||
    props.rejectionCode === 'wrong_turn' ||
    props.rejectionCode === 'not_found';

  const isBusy = (): boolean => props.status === 'submitting';
  const isDisabled = (): boolean =>
    isSettled() || isBusy() || (!props.turnActive && props.status !== 'ready');

  const settledSummary = (): string => {
    if (isDismissed()) {
      return props.turnActive
        ? 'Dismissed — agent notified.'
        : 'Dismissed — recorded for next turn.';
    }
    const custom = extractCustomAnswerPayload(props.submittedValue);
    if (props.multiple) {
      const ids = extractSubmittedChoiceIds(props.submittedValue) ?? multiSelected();
      const labels = ids.map((id) => props.options.find((opt) => opt.id === id)?.label ?? id);
      if (custom) labels.push(custom);
      return labels.length > 0 ? t('genui.choice.selected', { label: labels.join(', ') }) : '';
    }
    if (custom) {
      return t('genui.choice.selected', { label: custom });
    }
    const id = extractSubmittedChoiceId(props.submittedValue) ?? selected();
    const label =
      id === CUSTOM_ANSWER_OPTION_ID && customAnswerOffered()
        ? CUSTOM_ANSWER_LABEL
        : (props.options.find((opt) => opt.id === id)?.label ?? id ?? '');
    return label ? t('genui.choice.selected', { label }) : '';
  };

  const errorMessage = (): string | undefined => {
    if (props.status !== 'rejected' || !props.rejectionCode) return undefined;
    return t(`genui.error.${props.rejectionCode}`);
  };

  const toggleMultiOption = (id: string, checked: boolean): void => {
    if (isDisabled()) return;
    setMultiSelected((prev) => {
      if (checked) {
        return prev.includes(id) ? prev : [...prev, id];
      }
      return prev.filter((item) => item !== id);
    });
  };

  const hasCustomContent = (): boolean =>
    customAnswer().trim().length > 0 || customAttachments().length > 0;

  const submitDisabled = (): boolean => {
    if (props.multiple) {
      return multiSelected().length === 0 && !(isCustomActive() && hasCustomContent());
    }
    if (isCustomActive()) {
      return !hasCustomContent();
    }
    return selected() === null;
  };

  const submitButtonLabel = (): string => {
    if (isBusy()) return t('genui.submitting');
    const base = props.submitLabel ?? t('genui.submit');
    if (props.multiple && multiSelected().length > 0) {
      return `${base} (${multiSelected().length})`;
    }
    return base;
  };

  return (
    <EmbeddedSection
      title={props.question}
      badge={
        <Show
          when={props.status === 'submitted' || isDismissed()}
          fallback={
            <Show when={props.multiple}>
              <Badge tone="neutral">{`${multiSelected().length} selected`}</Badge>
            </Show>
          }
        >
          <Badge tone={isDismissed() ? 'neutral' : 'success'}>
            {isDismissed() ? 'Dismissed' : t('genui.submitted')}
          </Badge>
        </Show>
      }
      onQuote={props.onQuote}
      footer={
        <GenUiResponseBar
          allowAttachments={customAnswerOffered()}
          readingElsewhere={customReads.reading()}
          attachmentLimit={noteAttachmentLimit()}
          attachmentDataUrlCharsElsewhere={inlineDataUrlChars(customAttachments())}
          onAttachmentsChange={setNoteAttachments}
          submitLabel={submitButtonLabel()}
          submitDisabled={submitDisabled()}
          loading={isBusy()}
          settled={props.status === 'submitted' || isDismissed()}
          dismissed={isDismissed()}
          settledSummary={settledSummary()}
          attachedNote={extractNotePayload(props.submittedValue)}
          disabled={isDisabled()}
          onSubmit={(note, noteAttachments) => {
            const custom = isCustomActive() ? customAnswer().trim() : '';
            const mergedAttachments = [
              ...(isCustomActive() ? serializeInlineAttachments(customAttachments()) : []),
              ...(noteAttachments ?? []),
            ];
            const extra = {
              ...(custom ? { customAnswer: custom } : {}),
              ...(mergedAttachments.length > 0 ? { attachments: mergedAttachments } : {}),
              ...(note ? { note } : {}),
            };
            if (props.multiple) {
              const ids = [...multiSelected()];
              if (ids.length > 0 || custom || mergedAttachments.length > 0) {
                void props.onSubmit({
                  choiceIds: ids,
                  ...extra,
                });
              }
              return;
            }
            const id = selected();
            if (id !== null) {
              void props.onSubmit({
                choiceId: id,
                ...extra,
              });
            }
          }}
          onDismiss={(note, noteAttachments) => {
            void props.onSubmit({
              dismissed: true,
              ...(noteAttachments && noteAttachments.length > 0
                ? { attachments: noteAttachments }
                : {}),
              ...(note ? { note } : {}),
            });
          }}
        />
      }
    >
      <Switch>
        <Match when={props.multiple}>
          <fieldset class="ura-genui-multi-list border-0 m-0 p-0" aria-label={props.question}>
            <For each={props.options}>
              {(opt) => (
                <div
                  class="ura-genui-multi-row"
                  data-checked={multiSelected().includes(opt.id) ? 'true' : undefined}
                >
                  <Checkbox
                    label={opt.label}
                    checked={multiSelected().includes(opt.id)}
                    disabled={isDisabled()}
                    onChange={(checked) => toggleMultiOption(opt.id, checked)}
                  />
                  <Show when={opt.desc}>
                    {(desc) => <p class="text-caption text-fg-muted m-0 mt-1">{desc()}</p>}
                  </Show>
                </div>
              )}
            </For>
            <Show when={customAnswerOffered()}>
              <div class="ura-genui-multi-row" data-checked={customChecked() ? 'true' : undefined}>
                <Checkbox
                  label={CUSTOM_ANSWER_LABEL}
                  checked={customChecked()}
                  disabled={isDisabled()}
                  onChange={(checked) => setCustomChecked(checked)}
                />
                <p class="text-caption text-fg-muted m-0 mt-1">
                  Type a custom answer or paste a screenshot/file
                </p>
              </div>
            </Show>
          </fieldset>
        </Match>

        <Match when={props.layout === 'cards'}>
          <ChoiceCardGrid
            ariaLabel={props.question}
            value={selected()}
            disabled={isDisabled()}
            items={singleOptions()}
            onChange={(id) => {
              if (!isDisabled()) setSelected(id);
            }}
          />
        </Match>

        <Match when={true}>
          <RadioRowList
            label={props.question}
            value={selected()}
            disabled={isDisabled()}
            options={singleOptions()}
            onChange={(id) => {
              if (!isDisabled()) setSelected(id);
            }}
          />
        </Match>
      </Switch>

      <Show when={isCustomActive() && !isSettled()}>
        <div class="ura-genui-custom-answer">
          <Textarea
            label="Custom answer"
            hideLabel
            value={customAnswer()}
            disabled={isDisabled()}
            placeholder="Type your answer or paste a screenshot/file…"
            onInput={(value) => setCustomAnswer(value)}
            onPaste={handleCustomPaste}
          />
          <InlineAttachmentBar
            attachments={customAttachments()}
            disabled={isDisabled()}
            maxAttachments={customAttachmentLimit()}
            trackRead={customReads.track}
            onAdd={addCustomAttachments}
            onRemove={(id) => setCustomAttachments((prev) => prev.filter((item) => item.id !== id))}
          />
        </div>
      </Show>

      <Show when={errorMessage()}>
        {(msg) => (
          <p role="alert" class="text-caption text-safety-error-fg m-0">
            {msg()}
          </p>
        )}
      </Show>
    </EmbeddedSection>
  );
}
