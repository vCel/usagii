import type { JSX } from '@solidjs/web';
import { resolveUsageMeterItems } from '@usagii/shared';
import { createEffect, createMemo, createSignal, Show } from 'solid-js';
import { Badge, Switch } from '../components/primitives';
import { PrimitiveErrorNote, PrimitiveStatusNote } from '../components/primitives/shared';
import { translate } from '../i18n/catalog';
import type { SupportedLocale } from '../i18n/types';
import type {
  UsageRailSaveResult,
  UsageRailSettingsError,
  UsageRailSettingsStore,
} from '../lib/usage-rail-settings';
import { PropertyGroup, PropertyRow } from '../primitives/form';
import { ReorderList } from '../primitives/reorder';
import type { UsageMeterRegistration } from '../registries';

export interface UsageSettingsPanelProps {
  readonly store: UsageRailSettingsStore;
  /** Registered usage sources (from `usageMeterRegistry.list()`); empty until a real source exists. */
  readonly sources: () => readonly UsageMeterRegistration[];
  /** Local context-cache telemetry (`contextSession.stats().totalTokensSaved`); not provider quota. */
  readonly tokensSaved: () => number;
  readonly locale: SupportedLocale;
}

type ErrorKey =
  | 'settings.usage.error.writeFailed'
  | 'settings.usage.error.notReady'
  | 'settings.usage.error.invalid';

const SAVE_RESULT_ERROR: Record<Exclude<UsageRailSaveResult, 'saved'>, ErrorKey> = {
  not_ready: 'settings.usage.error.notReady',
  invalid: 'settings.usage.error.invalid',
};

const STORE_ERROR: Record<UsageRailSettingsError, ErrorKey> = {
  write_failed: 'settings.usage.error.writeFailed',
  sync_failed: 'settings.usage.error.notReady',
};

/**
 * Settings › Usage panel.
 * - "Activity rail meters": every registered usage source, in the user's order, with a visibility
 *   `<Switch />` and `<ReorderList />` reordering (drag, ↑/↓ keys, move buttons). A source without data is
 *   listed with "No data yet" and never shows invented values. With no sources, an empty-state note.
 * - "Local cache savings": local context-cache telemetry, kept apart from provider quota.
 * - Controls stay disabled until saved preferences are loaded; failures show an inline error note.
 * - Setting ids: `usage.meters`, `usage.meter.<id>`, `usage.cacheSavings`.
 */
export function UsageSettingsPanel(props: UsageSettingsPanelProps): JSX.Element {
  const t = (
    key: Parameters<typeof translate>[1],
    params?: Parameters<typeof translate>[2],
  ): string => translate(props.locale, key, params);

  const hydrated = (): boolean => props.store.hydrated();
  // Stable registration objects (not fresh wrappers) so reordering moves rows instead of remounting them.
  const items = createMemo(() =>
    resolveUsageMeterItems(props.sources(), props.store.settings()).map((entry) => entry.item),
  );
  const isHidden = (id: string): boolean => props.store.settings().hidden.includes(id);

  const [actionError, setActionError] = createSignal<ErrorKey | null>(null);
  const track = (result: UsageRailSaveResult): void => {
    setActionError(result === 'saved' ? null : SAVE_RESULT_ERROR[result]);
  };
  const errorKey = (): ErrorKey | null => {
    const local = actionError();
    if (local) return local;
    const storeError = props.store.lastError();
    return storeError ? STORE_ERROR[storeError] : null;
  };

  createEffect(
    () => undefined,
    () => {
      if (!hydrated()) void props.store.syncFromEngine();
    },
  );

  const tokensSaved = (): string =>
    new Intl.NumberFormat(props.locale).format(Math.max(0, Math.round(props.tokensSaved())));

  const kindLabel = (source: UsageMeterRegistration): string =>
    source.sourceKind === 'credit'
      ? t('settings.usage.meters.kind.credit')
      : t('settings.usage.meters.kind.quota');

  return (
    <div class="flex flex-col gap-5" data-usage-settings="true">
      <Show when={!hydrated() || errorKey()}>
        <div class="flex flex-col gap-2">
          <Show when={!hydrated()}>
            <PrimitiveStatusNote loading text={t('settings.usage.loading')} />
          </Show>
          <Show when={errorKey()}>{(key) => <PrimitiveErrorNote message={t(key())} />}</Show>
        </div>
      </Show>

      <PropertyGroup label={t('settings.usage.meters.heading')}>
        <PropertyRow
          settingId="usage.meters"
          layout="stacked"
          label={t('settings.usage.meters.label')}
          description={t('settings.usage.meters.description')}
        >
          <Show
            when={items().length > 0}
            fallback={
              <div class="flex flex-col gap-1" data-usage-meters-empty="true">
                <p class="m-0 text-caption text-fg-secondary">{t('settings.usage.meters.empty')}</p>
                <p class="m-0 text-caption text-fg-muted">{t('settings.usage.meters.emptyHint')}</p>
              </div>
            }
          >
            <ReorderList<UsageMeterRegistration>
              items={items()}
              getId={(source) => source.id}
              disabled={!hydrated()}
              ariaLabel={t('settings.usage.meters.listLabel')}
              dragHandleLabel={(source) => t('settings.usage.meters.drag', { meter: source.label })}
              moveUpLabel={(source) => t('settings.usage.meters.moveUp', { meter: source.label })}
              moveDownLabel={(source) =>
                t('settings.usage.meters.moveDown', { meter: source.label })
              }
              onReorder={(nextIds) => track(props.store.setOrder(nextIds))}
              renderItem={(source) => (
                <div class="flex flex-col min-w-0" data-setting-id={`usage.meter.${source.id}`}>
                  <span class="text-body text-fg-primary truncate">{source.label}</span>
                  <span class="flex flex-wrap items-center gap-2">
                    <Badge tone="neutral">{kindLabel(source)}</Badge>
                    <Show when={source.meter() === null}>
                      <span class="text-caption text-fg-muted">
                        {t('settings.usage.meters.noData')}
                      </span>
                    </Show>
                  </span>
                </div>
              )}
              trailing={(source) => (
                <Switch
                  id={`usage-meter-visible-${source.id}`}
                  ariaLabel={t('settings.usage.meters.show', { meter: source.label })}
                  checked={!isHidden(source.id)}
                  disabled={!hydrated()}
                  locale={props.locale}
                  onChange={(checked) => track(props.store.setHidden(source.id, !checked))}
                />
              )}
            />
          </Show>
        </PropertyRow>
      </PropertyGroup>

      <PropertyGroup label={t('settings.usage.cache.heading')}>
        <PropertyRow
          settingId="usage.cacheSavings"
          label={t('settings.usage.cache.label')}
          description={t('settings.usage.cache.description')}
        >
          <span class="text-body font-code text-status-success-fg" data-usage-tokens-saved="true">
            {t('shell.usage.cacheSavedTokens', { count: tokensSaved() })}
          </span>
        </PropertyRow>
      </PropertyGroup>
    </div>
  );
}
