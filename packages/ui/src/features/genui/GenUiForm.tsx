import type { JSX } from '@solidjs/web';
import type { UiActionRejectionCode } from '@usagii/shared';
import { createEffect, createSignal, For, Match, Show, Switch } from 'solid-js';
import {
  Badge,
  Checkbox,
  Input,
  Select,
  Textarea,
  Switch as ToggleSwitch,
} from '../../components/primitives';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import type { GenUiBlockStatus } from '../../lib/genui-store';
import { ColorPicker } from '../../primitives/controls/ColorPicker';
import { DatePicker } from '../../primitives/controls/DatePicker';
import { NumberStepper } from '../../primitives/controls/NumberStepper';
import { RangeSlider } from '../../primitives/controls/RangeSlider';
import { SegmentedControl } from '../../primitives/controls/SegmentedControl';
import { EmbeddedSection } from '../../primitives/inline-block/EmbeddedSection';
import { GenUiResponseBar } from './GenUiResponseBar';

export type GenUiFormFieldType =
  | 'text'
  | 'textarea'
  | 'number'
  | 'stepper'
  | 'range'
  | 'select'
  | 'segmented'
  | 'boolean'
  | 'checkbox'
  | 'date'
  | 'color';

export interface GenUiFormField {
  readonly name: string;
  readonly label: string;
  readonly type: GenUiFormFieldType;
  readonly def?: unknown;
  readonly opts?: readonly string[];
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly unit?: string;
  readonly placeholder?: string;
}

export interface GenUiFormProps {
  readonly title: string;
  readonly fields: readonly GenUiFormField[];
  readonly status: GenUiBlockStatus;
  readonly submittedValue?: unknown;
  readonly rejectionCode?: UiActionRejectionCode;
  readonly turnActive: boolean;
  /** Use a values envelope even without a note, for callers that add routing metadata. */
  readonly wrapValues?: boolean;
  readonly onSubmit: (values: Record<string, unknown>) => Promise<void>;
  readonly onQuote?: (anchorEl: HTMLButtonElement) => void;
}

function initialFieldValue(field: GenUiFormField): string | boolean | number {
  if (field.type === 'boolean' || field.type === 'checkbox') {
    return typeof field.def === 'boolean' ? field.def : false;
  }
  if (field.type === 'stepper' || field.type === 'range') {
    if (typeof field.def === 'number' && Number.isFinite(field.def)) return field.def;
    return field.min ?? 0;
  }
  if (field.type === 'number') {
    if (typeof field.def === 'number' && Number.isFinite(field.def)) {
      return String(field.def);
    }
    return '';
  }
  if (field.type === 'select' || field.type === 'segmented') {
    if (typeof field.def === 'string' && (!field.opts || field.opts.includes(field.def))) {
      return field.def;
    }
    return field.opts?.[0] ?? '';
  }
  if (field.type === 'color') {
    return typeof field.def === 'string' && field.def.startsWith('#') ? field.def : '';
  }
  return typeof field.def === 'string' ? field.def : '';
}

function extractSubmittedRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const rec = value as Record<string, unknown>;
  if (typeof rec.values === 'object' && rec.values !== null && !Array.isArray(rec.values)) {
    return rec.values as Record<string, unknown>;
  }
  return rec;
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
 * Interactive single-use `Form` macro embedded via `<EmbeddedSection />`, supporting every Usagii
 * input primitive (`Input`, `Textarea`, `NumberStepper`, `RangeSlider`, `Select`, `SegmentedControl`,
 * `Switch`, `Checkbox`, `DatePicker`, `ColorPicker`) plus `+ Add note` and `Dismiss`.
 */
export function GenUiForm(props: GenUiFormProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [drafts, setDrafts] = createSignal<Record<string, string | boolean | number>>({});
  const [fieldErrors, setFieldErrors] = createSignal<Record<string, string>>({});
  let pendingNote: string | undefined;

  createEffect(
    () => ({ settled: extractSubmittedRecord(props.submittedValue), fields: props.fields }),
    ({ settled, fields }) => {
      setDrafts((prev) => {
        const next: Record<string, string | boolean | number> = {};
        for (const field of fields) {
          if (settled && Object.hasOwn(settled, field.name)) {
            const val = settled[field.name];
            if (field.type === 'boolean' || field.type === 'checkbox') {
              next[field.name] = Boolean(val);
            } else if (field.type === 'stepper' || field.type === 'range') {
              next[field.name] =
                typeof val === 'number' && Number.isFinite(val) ? val : (field.min ?? 0);
            } else {
              next[field.name] = val === undefined ? '' : String(val);
            }
          } else {
            next[field.name] = prev[field.name] ?? initialFieldValue(field);
          }
        }
        return next;
      });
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

  const setFieldValue = (name: string, value: string | boolean | number): void => {
    setDrafts((prev) => ({ ...prev, [name]: value }));
    setFieldErrors((prev) => {
      if (!prev[name]) return prev;
      const copy = { ...prev };
      delete copy[name];
      return copy;
    });
  };

  const handleSubmit = (event: SubmitEvent): void => {
    event.preventDefault();
    if (isDisabled()) return;

    const current = drafts();
    const errors: Record<string, string> = {};
    const payload: Record<string, unknown> = {};

    for (const field of props.fields) {
      const raw = current[field.name] ?? initialFieldValue(field);
      if (field.type === 'boolean' || field.type === 'checkbox') {
        payload[field.name] = Boolean(raw);
      } else if (field.type === 'stepper' || field.type === 'range') {
        const num = Number(raw);
        payload[field.name] = Number.isFinite(num) ? num : (field.min ?? 0);
      } else if (field.type === 'number') {
        const str = String(raw).trim();
        const num = Number(str);
        if (str.length === 0 || !Number.isFinite(num)) {
          errors[field.name] = t('genui.form.invalidNumber');
        } else {
          payload[field.name] = num;
        }
      } else {
        payload[field.name] = String(raw);
      }
    }

    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return;
    }

    setFieldErrors({});
    const note = pendingNote?.trim();
    void props.onSubmit(
      note || props.wrapValues ? { values: payload, ...(note ? { note } : {}) } : payload,
    );
  };

  const errorMessage = (): string | undefined => {
    if (props.status !== 'rejected' || !props.rejectionCode) return undefined;
    return t(`genui.error.${props.rejectionCode}`);
  };

  return (
    <EmbeddedSection
      title={props.title}
      badge={
        <Show when={props.status === 'submitted' || isDismissed()}>
          <Badge tone={isDismissed() ? 'neutral' : 'success'}>
            {isDismissed() ? 'Dismissed' : t('genui.submitted')}
          </Badge>
        </Show>
      }
      onQuote={props.onQuote}
    >
      <form class="flex flex-col gap-3" onSubmit={handleSubmit}>
        <div class="ura-genui-form-fields">
          <For each={props.fields}>
            {(field) => (
              <Switch>
                <Match when={field.type === 'boolean'}>
                  <ToggleSwitch
                    label={field.label}
                    checked={Boolean(drafts()[field.name])}
                    disabled={isDisabled()}
                    onChange={(checked) => setFieldValue(field.name, checked)}
                  />
                </Match>

                <Match when={field.type === 'checkbox'}>
                  <Checkbox
                    label={field.label}
                    checked={Boolean(drafts()[field.name])}
                    disabled={isDisabled()}
                    onChange={(checked) => setFieldValue(field.name, checked)}
                  />
                </Match>

                <Match when={field.type === 'select'}>
                  <Select
                    label={field.label}
                    value={String(drafts()[field.name] ?? '')}
                    disabled={isDisabled()}
                    options={(field.opts ?? []).map((opt) => ({ value: opt, label: opt }))}
                    onChange={(val) => setFieldValue(field.name, val)}
                  />
                </Match>

                <Match when={field.type === 'segmented'}>
                  <div class="ura-genui-field-group">
                    <span class="ura-genui-field-label">{field.label}</span>
                    <SegmentedControl
                      ariaLabel={field.label}
                      value={String(drafts()[field.name] ?? field.opts?.[0] ?? '')}
                      disabled={isDisabled()}
                      options={(field.opts ?? []).map((opt) => ({ value: opt, label: opt }))}
                      onChange={(val) => setFieldValue(field.name, val)}
                    />
                  </div>
                </Match>

                <Match when={field.type === 'stepper'}>
                  <div class="ura-genui-field-group">
                    <span class="ura-genui-field-label">{field.label}</span>
                    <NumberStepper
                      ariaLabel={field.label}
                      value={Number(drafts()[field.name] ?? field.min ?? 0)}
                      min={field.min ?? 0}
                      max={field.max ?? 1000}
                      step={field.step ?? 1}
                      unit={field.unit}
                      disabled={isDisabled()}
                      onChange={(val) => setFieldValue(field.name, val)}
                    />
                  </div>
                </Match>

                <Match when={field.type === 'range'}>
                  <RangeSlider
                    ariaLabel={field.label}
                    label={field.label}
                    value={Number(drafts()[field.name] ?? field.min ?? 0)}
                    valueText={
                      field.unit
                        ? `${Number(drafts()[field.name] ?? field.min ?? 0)}${field.unit}`
                        : String(Number(drafts()[field.name] ?? field.min ?? 0))
                    }
                    min={field.min ?? 0}
                    max={field.max ?? 100}
                    step={field.step ?? 1}
                    disabled={isDisabled()}
                    onChange={(val) => setFieldValue(field.name, val)}
                  />
                </Match>

                <Match when={field.type === 'date'}>
                  <div class="ura-genui-field-group">
                    <span class="ura-genui-field-label">{field.label}</span>
                    <DatePicker
                      ariaLabel={field.label}
                      value={String(drafts()[field.name] ?? '')}
                      placeholder={field.placeholder}
                      disabled={isDisabled()}
                      onChange={(iso) => setFieldValue(field.name, iso)}
                    />
                  </div>
                </Match>

                <Match when={field.type === 'color'}>
                  <div class="ura-genui-field-group">
                    <span class="ura-genui-field-label">{field.label}</span>
                    <ColorPicker
                      ariaLabel={field.label}
                      value={String(drafts()[field.name] ?? '')}
                      disabled={isDisabled()}
                      onChange={(hex) => setFieldValue(field.name, hex)}
                    />
                  </div>
                </Match>

                <Match when={field.type === 'textarea'}>
                  <Textarea
                    label={field.label}
                    value={String(drafts()[field.name] ?? '')}
                    placeholder={field.placeholder}
                    disabled={isDisabled()}
                    onInput={(val) => setFieldValue(field.name, val)}
                  />
                </Match>

                <Match when={true}>
                  <Input
                    label={field.label}
                    value={String(drafts()[field.name] ?? '')}
                    placeholder={field.placeholder}
                    disabled={isDisabled()}
                    error={fieldErrors()[field.name]}
                    onInput={(val) => setFieldValue(field.name, val)}
                  />
                </Match>
              </Switch>
            )}
          </For>
        </div>

        <Show when={errorMessage()}>
          {(msg) => (
            <p role="alert" class="text-caption text-safety-error-fg m-0">
              {msg()}
            </p>
          )}
        </Show>

        <GenUiResponseBar
          submitType="submit"
          submitLabel={isBusy() ? t('genui.submitting') : t('genui.submit')}
          loading={isBusy()}
          settled={props.status === 'submitted' || isDismissed()}
          dismissed={isDismissed()}
          settledSummary={isDismissed() ? 'Dismissed — agent notified.' : t('genui.submitted')}
          attachedNote={extractNotePayload(props.submittedValue)}
          disabled={isDisabled()}
          onNoteChange={(val) => {
            pendingNote = val;
          }}
          onDismiss={(note) => {
            void props.onSubmit({
              dismissed: true,
              ...(note ? { note } : {}),
            });
          }}
        />
      </form>
    </EmbeddedSection>
  );
}
