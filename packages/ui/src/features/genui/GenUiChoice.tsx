import type { UiActionRejectionCode } from '@usagii/shared';
import { createEffect, createSignal, type JSX, Show } from 'solid-js';
import { Badge, Button } from '../../components/primitives';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import type { GenUiBlockStatus } from '../../lib/genui-store';
import { RadioRowList } from '../../primitives/controls/RadioRowList';

export interface GenUiChoiceOption {
  readonly id: string;
  readonly label: string;
  readonly desc?: string;
}

export interface GenUiChoiceProps {
  readonly question: string;
  readonly options: readonly GenUiChoiceOption[];
  readonly submitLabel?: string;
  readonly status: GenUiBlockStatus;
  readonly submittedValue?: unknown;
  readonly rejectionCode?: UiActionRejectionCode;
  readonly turnActive: boolean;
  readonly onSubmit: (value: { readonly choiceId: string }) => Promise<void>;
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

/**
 * Interactive single-use `Choice` macro rendered with `<RadioRowList />` inside `<CollapsibleCard />`.
 */
export function GenUiChoice(props: GenUiChoiceProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [selected, setSelected] = createSignal<string | null>(null);

  createEffect(() => {
    const settledId = extractSubmittedChoiceId(props.submittedValue);
    if (settledId !== null) {
      setSelected(settledId);
    }
  });

  const isSettled = (): boolean =>
    props.status === 'submitted' ||
    props.status === 'aborted' ||
    props.rejectionCode === 'stale_action' ||
    props.rejectionCode === 'wrong_turn' ||
    props.rejectionCode === 'not_found';

  const isBusy = (): boolean => props.status === 'submitting';
  const isDisabled = (): boolean =>
    isSettled() || isBusy() || (!props.turnActive && props.status !== 'ready');

  const settledLabel = (): string => {
    const id = extractSubmittedChoiceId(props.submittedValue) ?? selected();
    return props.options.find((opt) => opt.id === id)?.label ?? id ?? '';
  };

  const errorMessage = (): string | undefined => {
    if (props.status !== 'rejected' || !props.rejectionCode) return undefined;
    return t(`genui.error.${props.rejectionCode}`);
  };

  return (
    <div class="ura-genui-surface">
      <div class="flex flex-col gap-3">
        <div class="ura-genui-header">
          <p class="ura-genui-title m-0">{props.question}</p>
          <Show when={props.status === 'submitted'}>
            <Badge tone="success">{t('genui.submitted')}</Badge>
          </Show>
        </div>

        <RadioRowList
          label={props.question}
          value={selected()}
          disabled={isDisabled()}
          options={props.options.map((opt) => ({
            id: opt.id,
            label: opt.label,
            description: opt.desc,
          }))}
          onChange={(id) => {
            if (!isDisabled()) setSelected(id);
          }}
        />

        <Show when={errorMessage()}>
          {(msg) => (
            <p role="alert" class="text-caption text-safety-error-fg m-0">
              {msg()}
            </p>
          )}
        </Show>

        <div class="flex items-center justify-between gap-2">
          <Show
            when={props.status === 'submitted'}
            fallback={
              <Button
                variant="primary"
                size="sm"
                loading={isBusy()}
                disabled={isDisabled() || selected() === null}
                onClick={() => {
                  const id = selected();
                  if (id !== null) {
                    void props.onSubmit({ choiceId: id });
                  }
                }}
              >
                {isBusy() ? t('genui.submitting') : (props.submitLabel ?? t('genui.submit'))}
              </Button>
            }
          >
            <span class="text-caption font-code text-fg-secondary">
              {t('genui.choice.selected', { label: settledLabel() })}
            </span>
          </Show>
        </div>
      </div>
    </div>
  );
}
