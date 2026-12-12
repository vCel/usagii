import type { JSX } from '@solidjs/web';
import type { CompactionModelSetting, ProviderRecord, SwitchReplayMode } from '@usagii/shared';
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import {
  Badge,
  Button,
  Input,
  SegmentedControl,
  Select,
  type SelectOption,
  usePrimitiveTranslate,
} from '../components/primitives';
import type { ContextSession } from '../lib/context-session';

export interface ContextCachePanelProps {
  readonly session: ContextSession;
  readonly providers?: () => readonly ProviderRecord[];
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function serializeCompactionOption(setting: CompactionModelSetting): string {
  if (setting === 'off' || setting === 'auto') return setting;
  return `${setting.providerId}::${setting.modelId}`;
}

function parseCompactionOption(raw: string): CompactionModelSetting {
  if (raw === 'off' || raw === 'auto') return raw;
  const idx = raw.indexOf('::');
  if (idx <= 0) return 'off';
  return {
    providerId: raw.slice(0, idx),
    modelId: raw.slice(idx + 2),
  };
}

export function ContextCachePanel(props: ContextCachePanelProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [budgetDraft, setBudgetDraft] = createSignal('');
  const [thresholdDraft, setThresholdDraft] = createSignal('');

  createEffect(
    () => undefined,
    () => {
      void props.session.load();
    },
  );

  const settings = () => props.session.settings();
  const stats = () => props.session.stats();

  const compactorOptions = createMemo((): SelectOption[] => {
    const opts: SelectOption[] = [
      { value: 'off', label: t('context.compactor.off') },
      { value: 'auto', label: t('context.compactor.auto') },
    ];
    for (const provider of props.providers?.() ?? []) {
      if (!provider.enabled || provider.apiStyle !== 'openai') continue;
      for (const model of provider.models) {
        opts.push({
          value: `${provider.providerId}::${model.modelId}`,
          label: `${provider.displayName} · ${model.displayName ?? model.modelId}`,
        });
      }
    }
    const current = settings().compactionModel;
    const serialized = serializeCompactionOption(current);
    if (typeof current === 'object' && !opts.some((o) => o.value === serialized)) {
      opts.push({
        value: serialized,
        label: `${current.providerId} · ${current.modelId}`,
      });
    }
    return opts;
  });

  const applyBudget = (): void => {
    const parsed = Number.parseInt(budgetDraft(), 10);
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.max(2_000, Math.min(64_000, parsed));
    setBudgetDraft('');
    void props.session.updateSettings({ switchBudgetTokens: clamped });
  };

  const applyThreshold = (): void => {
    const parsed = Number.parseInt(thresholdDraft(), 10);
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.max(10_000, Math.min(250_000, parsed));
    setThresholdDraft('');
    void props.session.updateSettings({ compactionThresholdTokens: clamped });
  };

  return (
    <div class="flex flex-col gap-5">
      <div class="flex flex-col gap-1">
        <div class="flex items-center justify-between gap-2">
          <h3 class="m-0 text-body font-heading text-fg-primary">{t('context.title')}</h3>
          <Badge tone="info">{t('context.badge.zeroSpike')}</Badge>
        </div>
        <p class="m-0 text-caption text-fg-secondary">{t('context.subtitle')}</p>
      </div>

      <Show when={props.session.errorCode()}>
        {(code) => (
          <div
            role="alert"
            class="px-3 py-2 rounded-control border border-solid border-safety-error-border bg-safety-error-bg text-caption text-safety-error-fg"
          >
            {t('context.error.generic', { code: code() })}
          </div>
        )}
      </Show>

      <section class="p-4 rounded-panel border border-solid border-border-subtle bg-bg-surface flex flex-col gap-3">
        <div class="flex flex-col gap-1">
          <span class="text-body font-heading text-fg-primary">
            {t('context.switchMode.label')}
          </span>
          <span class="text-caption text-fg-muted">{t('context.switchMode.hint')}</span>
        </div>
        <SegmentedControl<SwitchReplayMode>
          ariaLabel={t('context.switchMode.label')}
          value={settings().switchReplayMode}
          options={[
            { value: 'lean', label: t('context.switchMode.lean') },
            { value: 'full', label: t('context.switchMode.full') },
          ]}
          onChange={(mode) => {
            void props.session.updateSettings({ switchReplayMode: mode });
          }}
        />

        <div class="flex items-end gap-2 pt-2">
          <div class="flex-1">
            <Input
              id="context-switch-budget-input"
              label={t('context.switchBudget.label')}
              value={budgetDraft() || String(settings().switchBudgetTokens)}
              onInput={(value) => setBudgetDraft(value)}
              disabled={props.session.busy()}
            />
          </div>
          <Button
            variant="secondary"
            disabled={props.session.busy() || budgetDraft().trim().length === 0}
            onClick={applyBudget}
          >
            {t('context.applyAction')}
          </Button>
        </div>
      </section>

      <section class="p-4 rounded-panel border border-solid border-border-subtle bg-bg-surface flex flex-col gap-3">
        <div class="flex flex-col gap-1">
          <span class="text-body font-heading text-fg-primary">{t('context.compactor.label')}</span>
          <span class="text-caption text-fg-muted">{t('context.compactor.hint')}</span>
        </div>
        <Select
          id="context-compactor-select"
          label={t('context.compactor.modelLabel')}
          value={serializeCompactionOption(settings().compactionModel)}
          options={compactorOptions()}
          disabled={props.session.busy()}
          onChange={(value) => {
            void props.session.updateSettings({
              compactionModel: parseCompactionOption(value),
            });
          }}
        />
        <div class="flex items-end gap-2">
          <div class="flex-1">
            <Input
              id="context-compaction-threshold-input"
              label={t('context.compactor.thresholdLabel')}
              value={thresholdDraft() || String(settings().compactionThresholdTokens)}
              onInput={(value) => setThresholdDraft(value)}
              disabled={props.session.busy()}
            />
          </div>
          <Button
            variant="secondary"
            disabled={props.session.busy() || thresholdDraft().trim().length === 0}
            onClick={applyThreshold}
          >
            {t('context.applyAction')}
          </Button>
        </div>
      </section>

      <section class="p-4 rounded-panel border border-solid border-border-subtle bg-bg-surface flex flex-col gap-3">
        <div class="flex items-center justify-between gap-2">
          <div class="flex flex-col gap-1">
            <span class="text-body font-heading text-fg-primary">{t('context.cache.heading')}</span>
            <span class="text-caption text-fg-muted">
              {t('context.cache.summary', {
                entries: stats().totalEntries,
                saved: formatTokens(stats().totalTokensSaved),
                checkpoints: stats().compactionCheckpoints,
              })}
            </span>
          </div>
          <Button
            variant="secondary"
            disabled={props.session.busy()}
            onClick={() => {
              void props.session.clearCache();
            }}
          >
            {t('context.cache.clearAction')}
          </Button>
        </div>

        <Show
          when={stats().byNamespace.length > 0}
          fallback={<p class="m-0 text-caption text-fg-muted">{t('context.cache.empty')}</p>}
        >
          <div class="flex flex-col gap-2">
            <For each={stats().byNamespace}>
              {(row) => (
                <div class="flex items-center justify-between gap-2 px-3 py-2 rounded-control bg-bg-subtle">
                  <span class="text-caption font-code text-fg-primary">{row.namespace}</span>
                  <span class="text-caption text-fg-muted">
                    {t('context.cache.namespaceRow', {
                      entries: row.entries,
                      saved: formatTokens(row.tokensSaved),
                    })}
                  </span>
                </div>
              )}
            </For>
          </div>
        </Show>
      </section>
    </div>
  );
}
