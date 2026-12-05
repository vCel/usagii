import type { UiActionRejectionCode } from '@usagii/shared';
import { createEffect, createSignal, For, type JSX, Show } from 'solid-js';
import { Badge, Button, Input, Select, Switch } from '../../components/primitives';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import type { GenUiBlockStatus } from '../../lib/genui-store';

export interface GenUiFormField {
  readonly name: string;
  readonly label: string;
  readonly type: 'text' | 'number' | 'select' | 'boolean';
  readonly def?: unknown;
  readonly opts?: readonly string[];
}

export interface GenUiFormProps {
  readonly title: string;
  readonly fields: readonly GenUiFormField[];
  readonly status: GenUiBlockStatus;
  readonly submittedValue?: unknown;
  readonly rejectionCode?: UiActionRejectionCode;
  readonly turnActive: boolean;
  readonly onSubmit: (values: Record<string, unknown>) => Promise<void>;
}

function initialFieldValue(field: GenUiFormField): string | boolean {
  if (field.type === 'boolean') {
    return typeof field.def === 'boolean' ? field.def : false;
  }
  if (field.type === 'number') {
    if (typeof field.def === 'number' && Number.isFinite(field.def)) {
      return String(field.def);
    }
    return '';
  }
  if (field.type === 'select') {
    if (typeof field.def === 'string' && (!field.opts || field.opts.includes(field.def))) {
      return field.def;
    }
    return field.opts?.[0] ?? '';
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

/**
 * Interactive single-use `Form` macro composed from `<Input />`, `<Select />`, `<Switch />`,
 * and `<Button />` inside `<CollapsibleCard />`.
 */
export function GenUiForm(props: GenUiFormProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [drafts, setDrafts] = createSignal<Record<string, string | boolean>>({});
  const [fieldErrors, setFieldErrors] = createSignal<Record<string, string>>({});

  createEffect(() => {
    const settled = extractSubmittedRecord(props.submittedValue);
    const fields = props.fields;
    setDrafts((prev) => {
      const next: Record<string, string | boolean> = {};
      for (const field of fields) {
        if (settled && Object.hasOwn(settled, field.name)) {
          const val = settled[field.name];
          next[field.name] =
            field.type === 'boolean' ? Boolean(val) : val === undefined ? '' : String(val);
        } else {
          next[field.name] = prev[field.name] ?? initialFieldValue(field);
        }
      }
      return next;
    });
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

  const setFieldValue = (name: string, value: string | boolean): void => {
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
      if (field.type === 'boolean') {
        payload[field.name] = Boolean(raw);
      } else if (field.type === 'number') {
        const str = String(raw).trim();
        const num = Number(str);
        if (str.length === 0 || !Number.isFinite(num)) {
          errors[field.name] = t('genui.form.invalidNumber');
        } else {
          payload[field.name] = num;
        }
      } else if (field.type === 'select') {
        const str = String(raw);
        if (field.opts && field.opts.length > 0 && !field.opts.includes(str)) {
          errors[field.name] = t('genui.form.required');
        } else {
          payload[field.name] = str;
        }
      } else {
        payload[field.name] = String(raw);
      }
    }

    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return;
    }

    void props.onSubmit(payload);
  };

  const errorMessage = (): string | undefined => {
    if (props.status !== 'rejected' || !props.rejectionCode) return undefined;
    return t(`genui.error.${props.rejectionCode}`);
  };

  return (
    <div class="ura-genui-surface">
      <Show when={props.title || props.status === 'submitted'}>
        <div class="ura-genui-header">
          <Show when={props.title} fallback={<span />}>
            {(title) => <span class="ura-genui-title">{title()}</span>}
          </Show>
          <Show when={props.status === 'submitted'}>
            <Badge tone="success">{t('genui.submitted')}</Badge>
          </Show>
        </div>
      </Show>
      <form class="flex flex-col gap-3" onSubmit={handleSubmit}>
        <For each={props.fields}>
          {(field) => {
            const val = () => drafts()[field.name] ?? initialFieldValue(field);
            const err = () => fieldErrors()[field.name];
            if (field.type === 'boolean') {
              return (
                <Switch
                  label={field.label}
                  checked={Boolean(val())}
                  disabled={isDisabled()}
                  onChange={(checked) => setFieldValue(field.name, checked)}
                />
              );
            }
            if (field.type === 'select') {
              const options = (field.opts ?? []).map((opt) => ({ value: opt, label: opt }));
              return (
                <Select
                  label={field.label}
                  value={String(val())}
                  options={options}
                  disabled={isDisabled()}
                  error={err()}
                  onChange={(next) => setFieldValue(field.name, next)}
                />
              );
            }
            return (
              <Input
                label={field.label}
                value={String(val())}
                disabled={isDisabled()}
                error={err()}
                placeholder={field.type === 'number' ? '0' : undefined}
                onInput={(next) => setFieldValue(field.name, next)}
              />
            );
          }}
        </For>

        <Show when={errorMessage()}>
          {(msg) => (
            <p role="alert" class="text-caption text-safety-error-fg m-0">
              {msg()}
            </p>
          )}
        </Show>

        <Show when={props.status !== 'submitted'}>
          <div class="flex items-center justify-end">
            <Button
              type="submit"
              variant="primary"
              size="sm"
              loading={isBusy()}
              disabled={isDisabled()}
            >
              {isBusy() ? t('genui.submitting') : t('genui.submit')}
            </Button>
          </div>
        </Show>
      </form>
    </div>
  );
}
