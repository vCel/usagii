import type { JSX } from '@solidjs/web';
import type { InlineQuestionOption } from '@usagii/shared';
import { createSignal, For, Show } from 'solid-js';
import { Badge, Input } from '../../../components/primitives';
import { usePrimitiveTranslate } from '../../../components/primitives/shared';
import { PillButton } from '../../../primitives/controls/PillButton';
import { Check, MessageSquare } from '../../../primitives/icon';
import { CollapsibleCard } from '../../../primitives/inline-block/CollapsibleCard';
import type { InlineBlockComponentProps } from '../../../registries/inlineBlockRegistry';

export interface InlineQuestionAnswer {
  readonly optionId?: string;
  readonly text: string;
}

export interface InlineQuestionPayload {
  readonly questionId: string;
  readonly prompt: string;
  readonly options: readonly InlineQuestionOption[];
  readonly allowFreeText?: boolean;
  readonly answeredValue?: string;
  readonly onAnswer?: (questionId: string, answer: InlineQuestionAnswer) => void | Promise<void>;
}

/**
 * @primitive InlineQuestionCard
 * @invariants
 * - Registered under `'inline_question'` in `InlineBlockRegistry` and mounted via `<InlineBlockHost />`.
 * - Composes strictly from `<CollapsibleCard />`, `<PillButton />`, `<Input />`, `<Badge />`, and `<Icon />` with zero raw `<button>`, `<input>`, or hex/px literals.
 * - Rolls the optimistic local answer back when an async `onAnswer` rejects.
 * @consumers `ChatInlineBlocks`, `<Timeline />`, `SubagentOrchestrator` clarification pauses
 */
export function InlineQuestionCard(
  props: InlineBlockComponentProps<InlineQuestionPayload>,
): JSX.Element {
  const t = usePrimitiveTranslate();
  const [freeText, setFreeText] = createSignal('');
  const [localAnswer, setLocalAnswer] = createSignal<string | undefined>(undefined);

  const resolvedAnswer = (): string | undefined => props.payload.answeredValue ?? localAnswer();

  const submitAnswer = (answer: InlineQuestionAnswer): void => {
    const trimmed = answer.text.trim();
    if (!trimmed || resolvedAnswer()) return;
    const previous = localAnswer();
    setLocalAnswer(trimmed);
    const result = props.payload.onAnswer?.(props.payload.questionId, {
      optionId: answer.optionId,
      text: trimmed,
    });
    const maybePromise = result as Promise<void> | undefined;
    if (maybePromise && typeof maybePromise.then === 'function') {
      void Promise.resolve(maybePromise).catch(() => setLocalAnswer(previous));
    }
  };

  return (
    <CollapsibleCard
      id={`question-${props.payload.questionId}`}
      title={t('chat.question.title')}
      icon={
        <MessageSquare class="stroke-icon w-4 h-4 shrink-0 text-accent-fg" aria-hidden="true" />
      }
      statusBadge={
        <Show when={resolvedAnswer()}>
          {(ans) => (
            <Badge tone="success">
              <Check class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
              <span>{t('chat.question.answered', { answer: ans() })}</span>
            </Badge>
          )}
        </Show>
      }
      defaultOpen
    >
      <div data-inline-question={props.payload.questionId} class="flex flex-col gap-3 pt-1">
        <p class="m-0 text-body text-fg-primary">{props.payload.prompt}</p>

        <Show when={props.payload.options.length > 0}>
          <div class="flex flex-wrap items-center gap-2">
            <For each={props.payload.options}>
              {(opt) => (
                <PillButton
                  variant={resolvedAnswer() === opt.label ? 'primary' : 'secondary'}
                  size="sm"
                  disabled={Boolean(resolvedAnswer())}
                  title={opt.description}
                  onClick={() => {
                    submitAnswer({ optionId: opt.id, text: opt.label });
                  }}
                >
                  <span>{opt.label}</span>
                </PillButton>
              )}
            </For>
          </div>
        </Show>

        <Show when={props.payload.allowFreeText !== false && !resolvedAnswer()}>
          <form
            class="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              submitAnswer({ text: freeText() });
            }}
          >
            <div class="flex-1 min-w-0">
              <Input
                label={t('chat.question.placeholder')}
                hideLabel
                value={freeText()}
                onInput={setFreeText}
                placeholder={t('chat.question.placeholder')}
              />
            </div>
            <PillButton
              type="submit"
              variant="primary"
              size="sm"
              disabled={freeText().trim().length === 0}
            >
              <span>{t('chat.question.submit')}</span>
            </PillButton>
          </form>
        </Show>
      </div>
    </CollapsibleCard>
  );
}
