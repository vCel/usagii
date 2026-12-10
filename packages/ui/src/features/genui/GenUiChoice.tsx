import type { JSX } from '@solidjs/web';
import type { UiActionRejectionCode } from '@usagii/shared';
import { createEffect, createSignal, For, Match, Show, Switch } from 'solid-js';
import { Badge, Checkbox } from '../../components/primitives';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import type { GenUiBlockStatus } from '../../lib/genui-store';
import { ChoiceCardGrid } from '../../primitives/controls/ChoiceCardGrid';
import { RadioRowList } from '../../primitives/controls/RadioRowList';
import { EmbeddedSection } from '../../primitives/inline-block/EmbeddedSection';
import { GenUiResponseBar } from './GenUiResponseBar';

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

/**
 * Interactive single-select, multi-select, or card-button `Choice` macro embedded in chat via
 * `<EmbeddedSection />` with `+ Add note` and `Dismiss` support.
 */
export function GenUiChoice(props: GenUiChoiceProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [selected, setSelected] = createSignal<string | null>(null);
  const [multiSelected, setMultiSelected] = createSignal<readonly string[]>([]);

  createEffect(
    () => ({
      settledIds: extractSubmittedChoiceIds(props.submittedValue),
      settledId: extractSubmittedChoiceId(props.submittedValue),
    }),
    ({ settledIds, settledId }) => {
      if (settledIds !== null) {
        setMultiSelected(settledIds);
      }
      if (settledId !== null) {
        setSelected(settledId);
      }
    },
  );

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
    if (props.multiple) {
      const ids = extractSubmittedChoiceIds(props.submittedValue) ?? multiSelected();
      const labels = ids.map((id) => props.options.find((opt) => opt.id === id)?.label ?? id);
      return labels.length > 0 ? t('genui.choice.selected', { label: labels.join(', ') }) : '';
    }
    const id = extractSubmittedChoiceId(props.submittedValue) ?? selected();
    const label = props.options.find((opt) => opt.id === id)?.label ?? id ?? '';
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

  const submitDisabled = (): boolean =>
    props.multiple ? multiSelected().length === 0 : selected() === null;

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
          submitLabel={submitButtonLabel()}
          submitDisabled={submitDisabled()}
          loading={isBusy()}
          settled={props.status === 'submitted' || isDismissed()}
          dismissed={isDismissed()}
          settledSummary={settledSummary()}
          attachedNote={extractNotePayload(props.submittedValue)}
          disabled={isDisabled()}
          onSubmit={(note) => {
            if (props.multiple) {
              const ids = [...multiSelected()];
              if (ids.length > 0) {
                void props.onSubmit({
                  choiceIds: ids,
                  ...(note ? { note } : {}),
                });
              }
              return;
            }
            const id = selected();
            if (id !== null) {
              void props.onSubmit({
                choiceId: id,
                ...(note ? { note } : {}),
              });
            }
          }}
          onDismiss={(note) => {
            void props.onSubmit({
              dismissed: true,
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
          </fieldset>
        </Match>

        <Match when={props.layout === 'cards'}>
          <ChoiceCardGrid
            ariaLabel={props.question}
            value={selected()}
            disabled={isDisabled()}
            items={props.options.map((opt) => ({
              id: opt.id,
              label: opt.label,
              description: opt.desc,
            }))}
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
            options={props.options.map((opt) => ({
              id: opt.id,
              label: opt.label,
              description: opt.desc,
            }))}
            onChange={(id) => {
              if (!isDisabled()) setSelected(id);
            }}
          />
        </Match>
      </Switch>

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
