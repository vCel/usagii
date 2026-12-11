import type { JSX } from '@solidjs/web';
import type { UiActionRejectionCode } from '@usagii/shared';
import { createSignal, For, Match, Show, Switch } from 'solid-js';
import { Badge, Button, Checkbox, Textarea } from '../../components/primitives';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import type { GenUiBlockStatus } from '../../lib/genui-store';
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
import { ProgressBar } from '../../primitives/display/ProgressBar';
import { EmbeddedSection } from '../../primitives/inline-block/EmbeddedSection';
import type { GenUiChoiceOption } from './GenUiChoice';

export interface GenUiPagedPromptPage {
  readonly id: string;
  readonly question: string;
  readonly kind: 'choice' | 'multi-choice' | 'text';
  readonly opts?: readonly GenUiChoiceOption[];
  readonly placeholder?: string;
}

export interface GenUiPagedPromptProps {
  readonly title: string;
  readonly pages: readonly GenUiPagedPromptPage[];
  readonly status: GenUiBlockStatus;
  readonly submittedValue?: unknown;
  readonly rejectionCode?: UiActionRejectionCode;
  readonly turnActive: boolean;
  readonly onSubmit: (value: Record<string, unknown>) => Promise<void>;
  readonly onQuote?: (anchorEl: HTMLButtonElement) => void;
}

/**
 * Multi-step embedded input wizard (`PagedPrompt`) for grill sessions and structured interviews:
 * renders one question per page with a `<ProgressBar />`, `Back` / `Next` / `Submit all` controls,
 * `Dismiss`, and a compact settled summary of all answers.
 */
export function GenUiPagedPrompt(props: GenUiPagedPromptProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [stepIndex, setStepIndex] = createSignal(0);
  const [answers, setAnswers] = createSignal<Record<string, string | readonly string[]>>({});
  const [pageAttachments, setPageAttachments] = createSignal<
    Record<string, readonly InlinePromptAttachment[]>
  >({});

  const pageReads = createAttachmentReadTracker();

  const addPageAttachments = (pageId: string, added: readonly InlinePromptAttachment[]): void => {
    if (added.length === 0) return;
    setPageAttachments((prev) => {
      // Every page's files travel in one answer, so they share one data budget.
      let elsewhere = 0;
      for (const [pid, items] of Object.entries(prev)) {
        if (pid !== pageId) elsewhere += inlineDataUrlChars(items);
      }
      return {
        ...prev,
        [pageId]: appendInlineAttachments(
          prev[pageId] ?? [],
          added,
          MAX_INLINE_ATTACHMENT_COUNT,
          elsewhere,
        ),
      };
    });
  };

  const removePageAttachment = (pageId: string, attachmentId: string): void => {
    setPageAttachments((prev) => ({
      ...prev,
      [pageId]: (prev[pageId] ?? []).filter((item) => item.id !== attachmentId),
    }));
  };

  const totalPages = (): number => Math.max(1, props.pages.length);
  const currentPage = (): GenUiPagedPromptPage | undefined => props.pages[stepIndex()];
  const isLastPage = (): boolean => stepIndex() >= totalPages() - 1;

  const isDismissed = (): boolean =>
    props.status === 'submitted' &&
    typeof props.submittedValue === 'object' &&
    props.submittedValue !== null &&
    (props.submittedValue as Record<string, unknown>).dismissed === true;
  const isSubmitted = (): boolean => props.status === 'submitted' && !isDismissed();
  const isSettled = (): boolean =>
    props.status === 'submitted' ||
    props.status === 'aborted' ||
    props.rejectionCode === 'stale_action' ||
    props.rejectionCode === 'wrong_turn' ||
    props.rejectionCode === 'not_found';
  const isBusy = (): boolean => props.status === 'submitting';
  const isDisabled = (): boolean =>
    isSettled() || isBusy() || (!props.turnActive && props.status !== 'ready');

  const progressPct = (): number =>
    isSettled() ? 100 : Math.round(((stepIndex() + 1) / totalPages()) * 100);

  const setAnswer = (pageId: string, value: string | readonly string[]): void => {
    setAnswers((prev) => ({ ...prev, [pageId]: value }));
  };

  const toggleMulti = (pageId: string, optionId: string, checked: boolean): void => {
    const existing = answers()[pageId];
    const list = Array.isArray(existing) ? existing : [];
    const next = checked
      ? list.includes(optionId)
        ? list
        : [...list, optionId]
      : list.filter((item) => item !== optionId);
    setAnswer(pageId, next);
  };

  const handleNextOrSubmit = (): void => {
    if (isDisabled()) return;
    if (!isLastPage()) {
      setStepIndex((i) => Math.min(totalPages() - 1, i + 1));
      return;
    }
    // A file still loading would be left out of the answer.
    if (pageReads.reading()) return;
    const serializedAttachments: Record<string, readonly Record<string, unknown>[]> = {};
    for (const [pid, items] of Object.entries(pageAttachments())) {
      if (items.length > 0) {
        serializedAttachments[pid] = serializeInlineAttachments(items);
      }
    }
    const payload = {
      answers: { ...answers() },
      ...(Object.keys(serializedAttachments).length > 0
        ? { attachments: serializedAttachments }
        : {}),
    };
    void props.onSubmit(payload);
  };

  const handleDismiss = (): void => {
    if (isDisabled() || pageReads.reading()) return;
    void props.onSubmit({ dismissed: true });
  };

  const formatAnswerSummary = (page: GenUiPagedPromptPage): string => {
    const raw = answers()[page.id];
    if (Array.isArray(raw)) {
      const labels = raw.map((id) => page.opts?.find((o) => o.id === id)?.label ?? id);
      return labels.length > 0 ? labels.join(', ') : '—';
    }
    if (typeof raw === 'string' && raw.trim().length > 0) {
      return page.opts?.find((o) => o.id === raw)?.label ?? raw.trim();
    }
    return '—';
  };

  return (
    <EmbeddedSection
      title={props.title}
      badge={
        <Badge tone={isDismissed() ? 'neutral' : isSubmitted() ? 'success' : 'info'}>
          {isDismissed()
            ? 'Dismissed'
            : isSubmitted()
              ? `Completed (${totalPages()}/${totalPages()})`
              : `Question ${stepIndex() + 1} of ${totalPages()}`}
        </Badge>
      }
      onQuote={props.onQuote}
    >
      <ProgressBar
        value={progressPct()}
        tone={isSubmitted() ? 'success' : 'accent'}
        ariaLabel={props.title}
      />

      <Show
        when={!isSettled()}
        fallback={
          <div class="ura-genui-paged-summary">
            <Show
              when={!isDismissed()}
              fallback={
                <p class="text-caption text-fg-muted m-0">
                  Dismissed — agent notified to proceed with defaults.
                </p>
              }
            >
              <For each={props.pages}>
                {(page, idx) => (
                  <div class="text-caption text-fg-secondary">
                    <span class="font-heading text-fg-primary">{idx() + 1}. </span>
                    <span>{formatAnswerSummary(page)}</span>
                  </div>
                )}
              </For>
            </Show>
          </div>
        }
      >
        <Show when={currentPage()} keyed>
          {(page) => (
            <div class="flex flex-col gap-2.5">
              <p class="text-body text-fg-secondary m-0">{page.question}</p>

              <Switch>
                <Match when={page.kind === 'choice'}>
                  <RadioRowList
                    label={page.question}
                    value={
                      typeof answers()[page.id] === 'string' ? (answers()[page.id] as string) : null
                    }
                    disabled={isDisabled()}
                    options={(page.opts ?? []).map((opt) => ({
                      id: opt.id,
                      label: opt.label,
                      description: opt.desc,
                    }))}
                    onChange={(id) => setAnswer(page.id, id)}
                  />
                </Match>

                <Match when={page.kind === 'multi-choice'}>
                  <fieldset
                    class="ura-genui-multi-list border-0 m-0 p-0"
                    aria-label={page.question}
                  >
                    <For each={page.opts ?? []}>
                      {(opt) => {
                        const checked = () => {
                          const val = answers()[page.id];
                          return Array.isArray(val) && val.includes(opt.id);
                        };
                        return (
                          <div
                            class="ura-genui-multi-row"
                            data-checked={checked() ? 'true' : undefined}
                          >
                            <Checkbox
                              label={opt.label}
                              checked={checked()}
                              disabled={isDisabled()}
                              onChange={(next) => toggleMulti(page.id, opt.id, next)}
                            />
                          </div>
                        );
                      }}
                    </For>
                  </fieldset>
                </Match>

                <Match when={true}>
                  <div class="ura-genui-custom-answer">
                    <Textarea
                      label={page.question}
                      hideLabel
                      value={
                        typeof answers()[page.id] === 'string' ? (answers()[page.id] as string) : ''
                      }
                      placeholder={page.placeholder ?? 'Enter your response or paste a file…'}
                      disabled={isDisabled()}
                      onInput={(val) => setAnswer(page.id, val)}
                      onPaste={(event) => {
                        void pageReads
                          .track(extractClipboardAttachments(event))
                          .then((added) => addPageAttachments(page.id, added));
                      }}
                    />
                    <InlineAttachmentBar
                      attachments={pageAttachments()[page.id] ?? []}
                      trackRead={pageReads.track}
                      disabled={isDisabled()}
                      onAdd={(added) => addPageAttachments(page.id, added)}
                      onRemove={(id) => removePageAttachment(page.id, id)}
                    />
                  </div>
                </Match>
              </Switch>
            </div>
          )}
        </Show>
      </Show>

      <Show when={!isSettled()}>
        <div class="ura-genui-response-footer">
          <Button
            size="sm"
            variant="ghost"
            disabled={isDisabled() || stepIndex() === 0}
            onClick={() => setStepIndex((i) => Math.max(0, i - 1))}
          >
            Back
          </Button>
          <div class="ura-genui-response-actions">
            <Button
              size="sm"
              variant="ghost"
              disabled={isDisabled() || pageReads.reading()}
              onClick={handleDismiss}
            >
              Dismiss
            </Button>
            <Button
              size="sm"
              variant="primary"
              loading={isBusy()}
              disabled={isDisabled() || (isLastPage() && pageReads.reading())}
              onClick={handleNextOrSubmit}
            >
              {isBusy()
                ? t('genui.submitting')
                : isLastPage()
                  ? `Submit all (${totalPages()}/${totalPages()})`
                  : 'Next'}
            </Button>
          </div>
        </div>
      </Show>
    </EmbeddedSection>
  );
}
