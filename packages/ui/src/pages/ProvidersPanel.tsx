import type { JSX } from '@solidjs/web';
import {
  type CustomProviderUpsert,
  type EndpointModel,
  type ModelModality,
  type ModelRouteRecord,
  OPENROUTER_BASE_URLS,
  type ProviderApiStyle,
  type ProviderRecord,
  providerBindingsOf,
} from '@usagii/shared';
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  flush,
  onCleanup,
  Show,
  untrack,
} from 'solid-js';
import { Button, Input, Select } from '../components/primitives';
import { Switch } from '../components/primitives/Switch';
import { usePrimitiveTranslate } from '../components/primitives/shared';
import type { SupportedLocale } from '../i18n/types';
import { getHarnessCliCommands } from '../lib/harness-icon-catalog';
import { getProviderIcon, providerIconTint, providerIconUrl } from '../lib/provider-icon-catalog';
import type { ProviderSession } from '../lib/provider-session';
import { ActionCardGrid, type ActionCardItem } from '../primitives/controls';
import type { ChoiceCardBadge } from '../primitives/controls/ChoiceCardGrid';
import { PropertyGroup, PropertyRow, StickySaveBar } from '../primitives/form';
import { Copy, Plug } from '../primitives/icon';
import { useIndexSubpage, useLeaveGuard } from '../primitives/tabs';
import {
  AssignedHarnessesGrid,
  EndpointEditor,
  endpointError,
  installedHarnessOptions,
  isEditableProvider,
  ModelListSection,
  ProviderActions,
  toEndpointModel,
  type UnifiedModelItem,
  validateBaseUrl,
} from './CustomEndpoints';

export interface ProvidersPanelProps {
  readonly session: ProviderSession;
  readonly locale?: SupportedLocale;
  readonly initialProviderId?: string | null;
  readonly onConsumedInitialProvider?: () => void;
  readonly onRunCommand?: (command: string) => void;
  readonly onOpenHarnesses?: () => void;
}

type View =
  | { readonly kind: 'grid' }
  | { readonly kind: 'add' }
  | { readonly kind: 'custom'; readonly template?: ProviderRecord }
  | { readonly kind: 'provider'; readonly id: string };

type Translate = ReturnType<typeof usePrimitiveTranslate>;

const CAPTION = 'm-0 text-caption text-fg-secondary';
const ACTIONS = 'flex flex-wrap items-center gap-2';

/**
 * Provider mark: the vendor's SVG drawn as a CSS mask in its tint, or the generic Plug for records the catalog does
 * not list (custom endpoints). The SVG is never embedded as markup.
 */
export function ProviderLogo(props: {
  readonly record: ProviderRecord;
  readonly compact?: boolean;
}): JSX.Element {
  const entry = () => getProviderIcon(props.record.providerId);
  const logoClass = () =>
    props.compact ? 'ura-provider-logo ura-harness-logo-sm' : 'ura-provider-logo';
  const plugClass = () =>
    props.compact ? 'ura-provider-plug ura-harness-logo-sm' : 'ura-provider-plug';
  return (
    <Show
      when={entry()}
      fallback={
        <span class={plugClass()} aria-hidden="true">
          <Plug class="stroke-icon w-4 h-4" aria-hidden="true" />
        </span>
      }
    >
      {(icon) => (
        <span
          class={logoClass()}
          aria-hidden="true"
          style={{
            '--ura-provider-logo-src': `url("${providerIconUrl(icon())}")`,
            '--ura-provider-logo-tint': providerIconTint(icon()),
          }}
        />
      )}
    </Show>
  );
}

/**
 * Enable state per provider: pending while its save runs (the button/switch is blocked), and a stable failure
 * text. The shown value is always the record's own `enabled`, so a failed save never leaves stale UI.
 */
function createEnableControl(session: ProviderSession, t: Translate) {
  const [pending, setPending] = createSignal<Readonly<Record<string, boolean>>>({});
  const [failed, setFailed] = createSignal<Readonly<Record<string, string>>>({});
  const without = <T,>(map: Readonly<Record<string, T>>, id: string): Record<string, T> =>
    Object.fromEntries(Object.entries(map).filter(([key]) => key !== id));
  return {
    pending: (id: string): boolean => pending()[id] === true,
    failure: (id: string): string | undefined => failed()[id],
    firstFailure: (): string | undefined => Object.values(failed())[0],
    async set(id: string, enabled: boolean): Promise<void> {
      if (pending()[id] === true || session.busy()) return;
      setPending((current) => ({ ...current, [id]: true }));
      setFailed((current) => without(current, id));
      const saved = await session.setProviderEnabled(id, enabled);
      setPending((current) => without(current, id));
      if (!saved) setFailed((current) => ({ ...current, [id]: t('providers.enable.failed') }));
    },
  };
}

function uniqueModelCount(
  provider: ProviderRecord,
  allRoutes: readonly ModelRouteRecord[],
  session: ProviderSession,
): number {
  const ids = new Set<string>();
  if (provider.accessMode === 'subscription') {
    const bindings = new Set(providerBindingsOf(provider));
    for (const h of session.harnesses()) {
      if (!bindings.has(h.manifest.harnessId)) continue;
      for (const m of h.manifest.models ?? []) ids.add(m.modelId);
    }
  }
  for (const m of provider.models) ids.add(m.modelId);
  for (const r of allRoutes) {
    if (r.providerId === provider.providerId && !r.retired) ids.add(r.modelId);
  }
  return ids.size;
}

/**
 * Providers settings: an Active grid and a Disabled grid of real provider records, each opening a detail
 * sub-page ("Providers / <name>"). Clicking a card opens its configuration; the top-right Enable/Disable
 * button changes only the record's `enabled`.
 */
export function ProvidersPanel(props: ProvidersPanelProps): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);
  const [view, setView] = createSignal<View>({ kind: 'grid' });
  const [query, setQuery] = createSignal('');
  const [catalogQuery, setCatalogQuery] = createSignal('');
  const enable = createEnableControl(props.session, t);

  const providerById = (id: string): ProviderRecord | undefined =>
    props.session.providers().find((provider) => provider.providerId === id);

  // Honor a cross-section jump (e.g. clicking a provider pill inside Harnesses).
  createEffect(
    () => {
      const targetId = props.initialProviderId;
      // A fresh object re-applies whenever the providers list changes while a target is pending.
      return targetId && providerById(targetId)
        ? { targetId, onConsumed: props.onConsumedInitialProvider }
        : null;
    },
    (target) => {
      if (!target) return;
      setView({ kind: 'provider', id: target.targetId });
      target.onConsumed?.();
    },
  );

  // A deleted provider has no page to stay on.
  createEffect(
    () => {
      const current = view();
      return current.kind === 'provider' && providerById(current.id) === undefined;
    },
    (deleted) => {
      if (deleted) setView({ kind: 'grid' });
    },
  );

  const announceSubpage = useIndexSubpage();
  createEffect(view, (current) =>
    untrack(() => {
      const back = () => setView({ kind: 'grid' });
      if (current.kind === 'add') {
        announceSubpage({ title: t('providers.custom.add'), onBack: back });
      } else if (current.kind === 'custom') {
        announceSubpage({
          title: current.template ? t('providers.detail.duplicate') : t('providers.catalog.custom'),
          onBack: back,
        });
      } else if (current.kind === 'provider') {
        const provider = providerById(current.id);
        announceSubpage(
          provider
            ? { title: provider.displayName, description: accessLabel(provider), onBack: back }
            : null,
        );
      } else {
        announceSubpage(null);
      }
    }),
  );
  onCleanup(() => announceSubpage(null));

  function accessLabel(provider: ProviderRecord): string {
    if (provider.accessMode === 'cloud_iam_unavailable' || !provider.available) {
      return t('providers.auth.outsidePolicy');
    }
    if (provider.accessMode === 'subscription') {
      return t('providers.auth.subscription', { alias: provider.accountAlias });
    }
    if (provider.accessMode === 'local') {
      return t('providers.auth.local', { alias: provider.accountAlias });
    }
    return t('providers.auth.apiKey', { alias: provider.accountAlias });
  }

  const providerChips = (provider: ProviderRecord): ChoiceCardBadge[] => {
    const chips: ChoiceCardBadge[] = [];
    if (!provider.available || provider.accessMode === 'cloud_iam_unavailable') {
      chips.push({ label: t('providers.grid.unavailable') });
    }
    if (provider.hasKey) {
      chips.push({ label: t('providers.endpoint.keySaved'), tone: 'success' });
    }
    if (provider.kind === 'custom') chips.push({ label: t('providers.grid.custom') });
    return chips;
  };

  const visibleProviders = createMemo(() => {
    const text = query().trim().toLowerCase();
    return props.session
      .providers()
      .filter((provider) => text.length === 0 || provider.displayName.toLowerCase().includes(text));
  });

  const emptyText = (total: number): string =>
    props.session.loading()
      ? ''
      : total === 0
        ? t('providers.grid.none')
        : t('providers.grid.empty');

  const providerFooter =
    (provider: ProviderRecord): (() => JSX.Element) =>
    () => (
      <>
        <span class="ura-provider-card-meta">
          <span class="ura-provider-access">
            {t(
              provider.accessMode === 'local'
                ? 'providers.grid.local'
                : provider.accessMode === 'subscription'
                  ? 'providers.card.subscription'
                  : provider.accessMode === 'cloud_iam_unavailable'
                    ? 'providers.card.iam'
                    : 'providers.card.api',
            )}
          </span>
          <For each={providerChips(provider)}>
            {(chip) => (
              <span class="ura-provider-card-status" data-tone={chip.tone ?? 'neutral'}>
                {chip.label}
              </span>
            )}
          </For>
        </span>
        <span class="ura-provider-model-count">
          {t('providers.card.modelsCount', {
            count: uniqueModelCount(provider, props.session.models(), props.session),
          })}
        </span>
      </>
    );

  const cardSubtitle = (provider: ProviderRecord): string | undefined =>
    provider.accessMode === 'subscription'
      ? provider.accountAlias
      : (provider.baseUrl ?? undefined);

  // Active and Disabled split on the record's `enabled` only; the Enable / Disable button is a sibling of the open target.
  const providerItems = (enabled: boolean): ActionCardItem[] =>
    visibleProviders()
      .filter((provider) => provider.enabled === enabled)
      .map((provider) => ({
        id: provider.providerId,
        label: provider.displayName,
        description: cardSubtitle(provider),
        leading: () => <ProviderLogo record={provider} />,
        trailing: () => (
          <Button
            variant="secondary"
            size="xs"
            class={
              provider.enabled
                ? 'ura-provider-toggle-btn'
                : 'ura-provider-toggle-btn ura-provider-toggle-enable'
            }
            ariaLabel={`${t(provider.enabled ? 'providers.enable.disable' : 'providers.enable.enable')}: ${provider.displayName}`}
            disabled={props.session.busy() || enable.pending(provider.providerId)}
            locale={props.locale}
            onClick={() => void enable.set(provider.providerId, !provider.enabled)}
          >
            {t(provider.enabled ? 'providers.enable.disable' : 'providers.enable.enable')}
          </Button>
        ),
        footer: providerFooter(provider),
      }));

  // Built-in catalog uses the same tall uniform card anatomy as the main Providers grid.
  const catalogItems = (): ActionCardItem[] => {
    const text = catalogQuery().trim().toLowerCase();
    return props.session
      .providers()
      .filter((provider) => provider.kind !== 'custom')
      .filter(
        (provider) =>
          text.length === 0 ||
          provider.displayName.toLowerCase().includes(text) ||
          provider.providerId.toLowerCase().includes(text),
      )
      .map(
        (provider): ActionCardItem => ({
          id: provider.providerId,
          label: provider.displayName,
          description: cardSubtitle(provider),
          leading: () => <ProviderLogo record={provider} />,
          footer: providerFooter(provider),
        }),
      );
  };

  const activeItems = () => providerItems(true);
  const disabledItems = () => providerItems(false);

  return (
    <section aria-label={t('providers.title')} class="flex flex-col text-fg-primary font-ui">
      <Show when={!enable.firstFailure() ? props.session.errorCode() : null}>
        {(code) => (
          <p role="alert" class="ura-provider-enable-error">
            {t('providers.error.generic', { code: code() })}
          </p>
        )}
      </Show>

      <Show when={view().kind === 'grid'}>
        <div class="ura-providers-toolbar">
          <div class="ura-providers-search">
            <Input
              label={t('providers.grid.search')}
              hideLabel
              placeholder={t('providers.grid.search')}
              value={query()}
              locale={props.locale}
              onInput={setQuery}
            />
          </div>
          <Button
            variant="primary"
            ariaLabel={t('providers.custom.add')}
            onClick={() => setView({ kind: 'add' })}
          >
            {t('providers.add.button')}
          </Button>
        </div>

        <Show when={enable.firstFailure()}>
          {(message) => (
            <p role="alert" class="ura-provider-enable-error">
              {message()}
            </p>
          )}
        </Show>

        <PropertyGroup label={t('providers.grid.active')} bare>
          <div data-setting-id="providers.roster">
            <ActionCardGrid
              ariaLabel={t('providers.grid.heading')}
              items={activeItems()}
              density="tall"
              onOpen={(id) => setView({ kind: 'provider', id })}
              empty={<p class={CAPTION}>{emptyText(props.session.providers().length)}</p>}
            />
          </div>
        </PropertyGroup>

        <Show when={disabledItems().length > 0}>
          <div class="ura-providers-disabled">
            <PropertyGroup label={t('providers.grid.disabled')} bare>
              <ActionCardGrid
                ariaLabel={t('providers.grid.disabled')}
                items={disabledItems()}
                density="tall"
                onOpen={(id) => setView({ kind: 'provider', id })}
              />
            </PropertyGroup>
          </div>
        </Show>
      </Show>

      <Show when={view().kind === 'add'}>
        <div class="ura-providers-toolbar">
          <div class="ura-providers-search">
            <Input
              label={t('providers.catalog.search')}
              hideLabel
              placeholder={t('providers.catalog.search')}
              value={catalogQuery()}
              locale={props.locale}
              onInput={setCatalogQuery}
            />
          </div>
          <Button variant="secondary" onClick={() => setView({ kind: 'custom' })}>
            {t('providers.catalog.custom')}
          </Button>
        </div>

        <PropertyGroup label={t('providers.catalog.heading')} bare>
          <ActionCardGrid
            ariaLabel={t('providers.catalog.heading')}
            items={catalogItems()}
            density="tall"
            onOpen={(id) => setView({ kind: 'provider', id })}
            empty={<p class={CAPTION}>{t('providers.catalog.empty')}</p>}
          />
        </PropertyGroup>
      </Show>

      <Show when={view().kind === 'custom'}>
        {(() => {
          const current = view();
          const template = current.kind === 'custom' ? current.template : undefined;
          const templateRoutes = template
            ? props.session
                .models()
                .filter((route) => route.providerId === template.providerId && !route.retired)
            : undefined;
          return (
            <EndpointEditor
              {...props}
              template={template}
              templateRoutes={templateRoutes}
              onSaved={(saved) => setView({ kind: 'provider', id: saved.providerId })}
              onClose={() => setView({ kind: 'grid' })}
            />
          );
        })()}
      </Show>

      <Show
        when={(() => {
          const current = view();
          return current.kind === 'provider' && providerById(current.id) ? current.id : undefined;
        })()}
        keyed
      >
        {(providerId) => (
          <ProviderDetail
            {...props}
            providerId={providerId}
            accessLabel={accessLabel}
            enable={enable}
            onDuplicate={(source) => setView({ kind: 'custom', template: source })}
          />
        )}
      </Show>
    </section>
  );
}

/**
 * "Providers / <name>": identity + Duplicate + Enabled switch, inset Connection & Authentication,
 * 3-column multi-select Assigned Harnesses (works on built-in & custom), unified Models list with
 * Auto-Fill / + Add Model / Switch / Trash delete, and floating StickySaveBar + 3-button leave guard.
 */
function ProviderDetail(
  props: ProvidersPanelProps & {
    readonly providerId: string;
    readonly accessLabel: (provider: ProviderRecord) => string;
    readonly enable: ReturnType<typeof createEnableControl>;
    readonly onDuplicate: (source: ProviderRecord) => void;
  },
): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);
  const provider = () =>
    props.session.providers().find((entry) => entry.providerId === props.providerId);
  const routes = createMemo((): readonly ModelRouteRecord[] =>
    props.session
      .models()
      .filter((route) => route.providerId === props.providerId && !route.retired),
  );

  const initialRecord = provider();
  const isCustom = () => provider()?.kind === 'custom';
  const isOpenRouter = () => provider()?.providerId === 'openrouter';
  const effectiveStyleOf = (record: ProviderRecord): ProviderApiStyle =>
    record.compatibility === 'anthropic' || record.apiStyle === 'anthropic'
      ? 'anthropic'
      : 'openai';

  const [nameDraft, setNameDraft] = createSignal(initialRecord?.displayName ?? '');
  const [urlDraft, setUrlDraft] = createSignal(initialRecord?.baseUrl ?? '');
  const [styleDraft, setStyleDraft] = createSignal<ProviderApiStyle>(
    initialRecord ? effectiveStyleOf(initialRecord) : 'openai',
  );
  const [bindingsDraft, setBindingsDraft] = createSignal<readonly string[]>(
    initialRecord ? [...providerBindingsOf(initialRecord)] : [],
  );
  const [keyDraft, setKeyDraft] = createSignal('');
  const [replacingKey, setReplacingKey] = createSignal(false);
  const [removeKeyPending, setRemoveKeyPending] = createSignal(false);
  const [addedModels, setAddedModels] = createSignal<readonly EndpointModel[]>([]);
  const [removedModelIds, setRemovedModelIds] = createSignal<readonly string[]>([]);
  const [hiddenOverrides, setHiddenOverrides] = createSignal<Readonly<Record<string, boolean>>>({});
  const [saving, setSaving] = createSignal(false);
  const [saveError, setSaveError] = createSignal<string>();

  const busy = () =>
    props.session.busy() ||
    props.session.testingProviderId() !== null ||
    saving() ||
    props.enable.pending(props.providerId);

  const kindLabel = (record: ProviderRecord): string =>
    t(record.kind === 'custom' ? 'providers.detail.typeCustom' : 'providers.detail.typeBuiltin');

  const isSubscription = () => provider()?.accessMode === 'subscription';

  const mergedModels = createMemo((): readonly UnifiedModelItem[] => {
    const rec = provider();
    if (!rec) return [];
    const removed = new Set(removedModelIds());
    const overrides = hiddenOverrides();
    const byId = new Map<string, UnifiedModelItem>();

    if (rec.accessMode === 'subscription') {
      const assigned = new Set(bindingsDraft());
      for (const h of props.session.harnesses()) {
        if (!assigned.has(h.manifest.harnessId)) continue;
        for (const m of h.manifest.models ?? []) {
          if (byId.has(m.modelId)) continue;
          byId.set(m.modelId, {
            modelId: m.modelId,
            displayName: m.displayName,
            contextWindow: null,
            inputModalities: ['text'],
            outputModalities: ['text'],
            toolCalls: true,
            enabled: true,
          });
        }
      }
      return [...byId.values()];
    }

    for (const route of routes()) {
      if (removed.has(route.modelId)) continue;
      const hidden = Object.hasOwn(overrides, route.modelId)
        ? (overrides[route.modelId] ?? route.hidden)
        : route.hidden;
      const inputModalities: ModelModality[] = route.capabilities.inputModalities
        ? [...route.capabilities.inputModalities]
        : route.capabilities.images === 'supported'
          ? ['text', 'image']
          : ['text'];
      byId.set(route.modelId, {
        modelId: route.modelId,
        displayName: route.displayName,
        contextWindow: route.contextWindow,
        maxOutputTokens: route.capabilities.maxOutputTokens ?? null,
        reasoningLevels:
          route.capabilities.reasoningLevels ??
          (route.capabilities.reasoningEffort === 'supported' ? ['low', 'medium', 'high'] : []),
        inputModalities,
        outputModalities: route.capabilities.outputModalities ?? ['text'],
        imageGeneration: route.capabilities.imageGeneration ?? false,
        toolCalls: route.capabilities.tools === 'supported',
        enabled: !hidden,
        routeId: route.routeId,
      });
    }
    for (const model of rec.models) {
      if (removed.has(model.modelId)) continue;
      const prior = byId.get(model.modelId);
      const hidden = Object.hasOwn(overrides, model.modelId)
        ? Boolean(overrides[model.modelId])
        : prior
          ? !prior.enabled
          : false;
      byId.set(model.modelId, {
        modelId: model.modelId,
        displayName: model.displayName ?? prior?.displayName ?? model.modelId,
        contextWindow:
          model.contextWindow !== undefined ? model.contextWindow : (prior?.contextWindow ?? null),
        maxOutputTokens:
          model.maxOutputTokens !== undefined
            ? model.maxOutputTokens
            : (prior?.maxOutputTokens ?? null),
        reasoningLevels: model.reasoningLevels ?? prior?.reasoningLevels,
        inputModalities: model.inputModalities ?? prior?.inputModalities,
        outputModalities: model.outputModalities ?? prior?.outputModalities,
        imageGeneration: model.imageGeneration ?? prior?.imageGeneration,
        toolCalls: model.toolCalls ?? prior?.toolCalls,
        enabled: !hidden,
        routeId: prior?.routeId,
      });
    }
    for (const model of addedModels()) {
      if (removed.has(model.modelId)) continue;
      const prior = byId.get(model.modelId);
      const hidden = Object.hasOwn(overrides, model.modelId)
        ? Boolean(overrides[model.modelId])
        : prior
          ? !prior.enabled
          : false;
      byId.set(model.modelId, {
        modelId: model.modelId,
        displayName: model.displayName ?? model.modelId,
        contextWindow: model.contextWindow ?? null,
        maxOutputTokens: model.maxOutputTokens ?? null,
        reasoningLevels: model.reasoningLevels,
        inputModalities: model.inputModalities,
        outputModalities: model.outputModalities,
        imageGeneration: model.imageGeneration,
        toolCalls: model.toolCalls,
        enabled: !hidden,
        routeId: prior?.routeId,
      });
    }
    return [...byId.values()];
  });

  const isDirty = createMemo((): boolean => {
    const rec = provider();
    if (!rec) return false;
    const savedBindings = [...providerBindingsOf(rec)].sort().join(',');
    const draftBindings = [...bindingsDraft()].sort().join(',');
    const nameChanged = isCustom() && nameDraft() !== rec.displayName;
    const urlChanged = isCustom() && urlDraft() !== rec.baseUrl;
    const styleChanged = isEditableProvider(rec) && styleDraft() !== rec.apiStyle;
    const keyChanged = keyDraft().trim().length > 0 || removeKeyPending();
    const bindingsChanged = draftBindings !== savedBindings;
    const modelsChanged =
      addedModels().length > 0 ||
      removedModelIds().length > 0 ||
      Object.keys(hiddenOverrides()).length > 0;
    return (
      nameChanged || urlChanged || styleChanged || keyChanged || bindingsChanged || modelsChanged
    );
  });

  function discardAll(): void {
    const rec = provider();
    if (!rec) return;
    setNameDraft(rec.displayName);
    setUrlDraft(rec.baseUrl);
    setStyleDraft(effectiveStyleOf(rec));
    setBindingsDraft([...providerBindingsOf(rec)]);
    setKeyDraft('');
    setReplacingKey(false);
    setRemoveKeyPending(false);
    setAddedModels([]);
    setRemovedModelIds([]);
    setHiddenOverrides({});
    setSaveError(undefined);
  }

  async function saveAll(): Promise<boolean> {
    const rec = provider();
    if (!rec || busy()) return false;
    setSaveError(undefined);

    if (isCustom()) {
      if (!nameDraft().trim() || nameDraft().trim().length > 80) {
        setSaveError(t('providers.endpoint.invalidName'));
        return false;
      }
      const urlErr = validateBaseUrl(urlDraft().trim());
      if (urlErr) {
        setSaveError(endpointError(t, urlErr));
        return false;
      }
      if (mergedModels().length === 0) {
        setSaveError(t('providers.endpoint.invalidModel'));
        return false;
      }
    }

    setSaving(true);
    try {
      const savedBindings = [...providerBindingsOf(rec)].sort().join(',');
      const draftBindings = [...bindingsDraft()].sort().join(',');
      const bindingsChanged = draftBindings !== savedBindings;

      // 1. Custom endpoint or OpenRouter structural updates via upsertProvider
      const needsUpsert =
        (isCustom() &&
          (nameDraft().trim() !== rec.displayName ||
            urlDraft().trim() !== rec.baseUrl ||
            styleDraft() !== rec.apiStyle ||
            bindingsChanged ||
            addedModels().length > 0 ||
            removedModelIds().length > 0)) ||
        (isOpenRouter() && (styleDraft() !== rec.apiStyle || bindingsChanged));

      if (needsUpsert) {
        const nextStyle = styleDraft();
        const nextUrl = isOpenRouter() ? OPENROUTER_BASE_URLS[nextStyle] : urlDraft().trim();
        const activeOpts = installedHarnessOptions(props, t, nextStyle);
        const validBindings = bindingsDraft().filter((id) => activeOpts.some((o) => o.id === id));
        const finalBindings =
          validBindings.length > 0 ? validBindings : activeOpts[0] ? [activeOpts[0].id] : [];
        const primaryUseWith = finalBindings[0];
        if (!primaryUseWith) {
          setSaveError(t('providers.binding.noHarnesses'));
          return false;
        }
        const nextModels: EndpointModel[] = mergedModels().map(toEndpointModel);
        const upsertInput: CustomProviderUpsert = {
          providerId: rec.providerId as CustomProviderUpsert['providerId'],
          displayName: isCustom() ? nameDraft().trim() : rec.displayName,
          apiStyle: nextStyle,
          useWith: primaryUseWith,
          useWiths: [...finalBindings],
          baseUrl: nextUrl,
          models: nextModels,
          enabled: rec.enabled,
        };
        const saved = await props.session.saveEndpoint(upsertInput);
        if (!saved) {
          setSaveError(endpointError(t, props.session.errorCode()));
          return false;
        }
      } else if (bindingsChanged) {
        if (bindingsDraft().length === 0) {
          setSaveError(t('providers.binding.noHarnesses'));
          return false;
        }
        // Built-in provider multi-harness assignment
        const saved = await props.session.setProviderBindings(rec.providerId, bindingsDraft());
        if (!saved) {
          setSaveError(endpointError(t, props.session.errorCode()));
          return false;
        }
      }

      // 2. Model additions & capability updates (also ensures provider_model route exists for built-ins & custom)
      for (const added of addedModels()) {
        if (removedModelIds().includes(added.modelId)) continue;
        const ok = await props.session.addProviderModel({
          providerId: rec.providerId,
          modelId: added.modelId,
          displayName: added.displayName,
          contextWindow: added.contextWindow,
          maxOutputTokens: added.maxOutputTokens,
          reasoningLevels: added.reasoningLevels,
          inputModalities: added.inputModalities,
          outputModalities: added.outputModalities,
          imageGeneration: added.imageGeneration,
          toolCalls: added.toolCalls,
        });
        if (!ok) {
          setSaveError(endpointError(t, props.session.errorCode()));
          return false;
        }
      }

      // 3. Permanent model removals (built-in API, built-in local, and custom)
      for (const modelId of removedModelIds()) {
        const ok = await props.session.removeProviderModel(rec.providerId, modelId);
        if (!ok) {
          setSaveError(endpointError(t, props.session.errorCode()));
          return false;
        }
      }

      // 4. Staged model enabled/hidden switches
      const overrides = hiddenOverrides();
      const latestRoutes = props.session
        .models()
        .filter((r) => r.providerId === rec.providerId && !r.retired);
      for (const [modelId, hidden] of Object.entries(overrides)) {
        if (removedModelIds().includes(modelId)) continue;
        const route = latestRoutes.find((r) => r.modelId === modelId);
        if (route && route.hidden !== hidden) {
          const ok = await props.session.setModelHidden(route.routeId, hidden);
          if (!ok) {
            setSaveError(endpointError(t, props.session.errorCode()));
            return false;
          }
        }
      }

      // 5. Staged API key save / removal (never logged or returned)
      if (removeKeyPending()) {
        const removed = await props.session.removeKey(rec.providerId);
        const code = props.session.errorCode();
        if (code || !removed) {
          setSaveError(endpointError(t, code ?? 'key_remove_failed'));
          return false;
        }
      } else if (keyDraft().trim().length > 0) {
        const stored = await props.session.setKey(rec.providerId, keyDraft());
        const code = props.session.errorCode();
        if (code || !stored) {
          setSaveError(endpointError(t, code ?? 'key_save_failed'));
          return false;
        }
      }

      // Clear staged drafts and sync with the latest saved record on full success
      const latest = provider();
      if (latest) {
        setNameDraft(latest.displayName);
        setUrlDraft(latest.baseUrl);
        setStyleDraft(effectiveStyleOf(latest));
        setBindingsDraft([...providerBindingsOf(latest)]);
      }
      setKeyDraft('');
      setReplacingKey(false);
      setRemoveKeyPending(false);
      setAddedModels([]);
      setRemovedModelIds([]);
      setHiddenOverrides({});
      setSaveError(undefined);
      return true;
    } finally {
      flush(() => setSaving(false));
    }
  }

  useLeaveGuard(
    () => isDirty(),
    saveAll,
    () => saving(),
  );

  const fetchDiffText = createMemo(() => {
    const diff = props.session.lastDiff();
    if (!diff || diff.providerId !== props.providerId) return null;
    return t('providers.fetch.diff', {
      provider: diff.providerId,
      added: diff.added.length,
      changed: diff.changed.length,
      retired: diff.retired.length,
    });
  });

  const noop = (): void => {};

  return (
    <Show when={provider()}>
      {(record) => (
        <article class="ura-provider-form-body flex flex-col" aria-label={record().displayName}>
          <div class="ura-provider-identity">
            <PropertyRow
              leading={<ProviderLogo record={record()} />}
              label={record().displayName}
              description={`${kindLabel(record())} · ${props.accessLabel(record())}`}
            >
              <div class={ACTIONS}>
                <Show when={!isSubscription()}>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busy()}
                    locale={props.locale}
                    onClick={() => props.onDuplicate(record())}
                  >
                    <Copy class="stroke-icon w-3 h-3" aria-hidden="true" />
                    {t('providers.detail.duplicate')}
                  </Button>
                </Show>
                <Switch
                  label={t('providers.enable.label')}
                  ariaLabel={`${t('providers.enable.label')}: ${record().displayName}`}
                  checked={record().enabled}
                  disabled={busy()}
                  loading={props.enable.pending(props.providerId)}
                  locale={props.locale}
                  onChange={(next) => void props.enable.set(props.providerId, next)}
                />
              </div>
            </PropertyRow>
            <Show when={props.enable.failure(props.providerId)}>
              {(message) => (
                <p role="alert" class="ura-provider-enable-error ura-provider-detail-error">
                  {message()}
                </p>
              )}
            </Show>
          </div>

          <PropertyGroup label={t('providers.detail.connection')} inset>
            <Show
              when={!isSubscription()}
              fallback={(() => {
                const boundHarnessId = (): string =>
                  providerBindingsOf(record())[0] ?? record().useWith;
                const boundHarness = () =>
                  props.session.harnesses().find((h) => h.manifest.harnessId === boundHarnessId());
                const cli = () => getHarnessCliCommands(boundHarnessId());
                const isNotInstalled = (): boolean =>
                  boundHarness()?.manifest.certification.blocker === 'binary_not_found';
                const statusText = (): string => {
                  const cert = boundHarness()?.manifest.certification;
                  if (!cert) return '';
                  if (cert.state === 'available') return t('harnesses.state.ready');
                  if (cert.blocker === 'auth_required') return t('harnesses.state.signIn');
                  if (cert.blocker === 'binary_not_found') return t('harnesses.state.notInstalled');
                  return t('harnesses.roster.stateBlocked');
                };
                return (
                  <div class="flex flex-col gap-3">
                    <p class={CAPTION}>{t('providers.detail.subscriptionNote')}</p>
                    <div class={ACTIONS}>
                      <Show when={statusText().length > 0}>
                        <span
                          class="ura-harness-status-pill"
                          data-status={
                            boundHarness()?.manifest.certification.state === 'available'
                              ? 'ready'
                              : boundHarness()?.manifest.certification.blocker === 'auth_required'
                                ? 'sign_in'
                                : isNotInstalled()
                                  ? 'not_installed'
                                  : 'blocked'
                          }
                        >
                          {statusText()}
                        </span>
                      </Show>
                      <Show when={!isNotInstalled() && cli().connect && props.onRunCommand}>
                        <Button
                          variant="primary"
                          size="sm"
                          disabled={busy()}
                          onClick={() => {
                            const cmd = cli().connect;
                            if (cmd) props.onRunCommand?.(cmd);
                          }}
                        >
                          {t('harnesses.action.connect')}
                        </Button>
                      </Show>
                      <Show when={isNotInstalled() && cli().install && props.onRunCommand}>
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={busy()}
                          onClick={() => {
                            const cmd = cli().install;
                            if (cmd) props.onRunCommand?.(cmd);
                          }}
                        >
                          {t('harnesses.action.install')}
                        </Button>
                      </Show>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={busy()}
                        onClick={() => void props.session.probeHarnesses()}
                      >
                        {t('harnesses.action.probe')}
                      </Button>
                    </div>
                  </div>
                );
              })()}
            >
              <Show when={isCustom()}>
                <PropertyRow layout="stacked" label={t('providers.endpoint.name')}>
                  <Input
                    label={t('providers.endpoint.name')}
                    hideLabel
                    value={nameDraft()}
                    disabled={busy()}
                    onInput={setNameDraft}
                  />
                </PropertyRow>
              </Show>

              <PropertyRow
                layout="stacked"
                label={
                  <span class="flex flex-wrap items-center justify-between gap-2">
                    <span>{t('providers.endpoint.apiKey')}</span>
                    <Show when={record().accessMode === 'api_key' || isEditableProvider(record())}>
                      <span
                        class={
                          record().hasKey && !removeKeyPending()
                            ? 'text-status-success-fg'
                            : 'text-fg-muted'
                        }
                      >
                        {t(
                          record().hasKey && !removeKeyPending()
                            ? 'providers.endpoint.keySaved'
                            : 'providers.endpoint.noKey',
                        )}
                      </span>
                    </Show>
                  </span>
                }
              >
                <Show
                  when={record().accessMode === 'api_key' || isEditableProvider(record())}
                  fallback={
                    <p class={CAPTION}>
                      {t(
                        record().accessMode === 'local'
                          ? 'providers.detail.localNoKey'
                          : 'providers.detail.iamNote',
                      )}
                    </p>
                  }
                >
                  <Show when={record().hasKey && !removeKeyPending()}>
                    <div class={ACTIONS}>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={busy()}
                        onClick={() => {
                          setKeyDraft('');
                          setReplacingKey((prev) => !prev);
                        }}
                      >
                        {t(
                          replacingKey()
                            ? 'providers.endpoint.cancel'
                            : 'providers.endpoint.replaceKey',
                        )}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy()}
                        onClick={() => {
                          setKeyDraft('');
                          setReplacingKey(false);
                          setRemoveKeyPending(true);
                        }}
                      >
                        {t('providers.endpoint.removeKey')}
                      </Button>
                    </div>
                  </Show>
                  <Show when={!record().hasKey || replacingKey() || removeKeyPending()}>
                    <Input
                      label={t('providers.endpoint.apiKey')}
                      hideLabel
                      type="password"
                      autocomplete="off"
                      spellcheck={false}
                      value={keyDraft()}
                      disabled={busy()}
                      placeholder={
                        record().hasKey && !removeKeyPending()
                          ? t('providers.endpoint.keepSavedKey')
                          : undefined
                      }
                      onInput={(val) => {
                        setRemoveKeyPending(false);
                        setKeyDraft(val);
                      }}
                    />
                  </Show>
                </Show>
              </PropertyRow>

              <PropertyRow layout="stacked" label={t('providers.detail.baseUrl')}>
                <Input
                  label={t('providers.detail.baseUrl')}
                  hideLabel
                  type="url"
                  value={isCustom() ? urlDraft() : record().baseUrl}
                  readOnly={!isCustom()}
                  disabled={isCustom() ? busy() : false}
                  onInput={isCustom() ? setUrlDraft : noop}
                />
              </PropertyRow>

              <PropertyRow layout="stacked" label={t('providers.detail.apiStyle')}>
                <Select<ProviderApiStyle>
                  label={t('providers.detail.apiStyle')}
                  hideLabel
                  locale={props.locale}
                  value={styleDraft()}
                  disabled={!isEditableProvider(record()) || busy()}
                  options={[
                    { value: 'openai', label: t('providers.endpoint.openai') },
                    { value: 'anthropic', label: t('providers.endpoint.anthropic') },
                  ]}
                  onChange={(next) => {
                    setStyleDraft(next);
                    const nextOpts = installedHarnessOptions(props, t, next);
                    const kept = bindingsDraft().filter((id) => nextOpts.some((o) => o.id === id));
                    if (kept.length === 0 && nextOpts[0]) setBindingsDraft([nextOpts[0].id]);
                    else setBindingsDraft(kept);
                  }}
                />
              </PropertyRow>
            </Show>
          </PropertyGroup>

          <PropertyGroup label={t('providers.endpoint.assignedHarnesses')} inset>
            <AssignedHarnessesGrid
              {...props}
              style={styleDraft()}
              selected={bindingsDraft()}
              forSubscription={isSubscription()}
              disabled={busy()}
              onChange={setBindingsDraft}
            />
          </PropertyGroup>

          <ModelListSection
            locale={props.locale}
            items={mergedModels()}
            busy={busy()}
            readOnly={isSubscription()}
            canFetch={record().available && !isSubscription()}
            fetchLabelKey="providers.detail.autoFill"
            fetchDiffText={fetchDiffText()}
            onFetch={() => void props.session.fetchModels(props.providerId)}
            onToggleEnabled={(item, next) =>
              setHiddenOverrides((prev) => ({ ...prev, [item.modelId]: !next }))
            }
            onAddModel={(entry) => {
              setRemovedModelIds((prev) => prev.filter((id) => id !== entry.modelId));
              setAddedModels((prev) => [...prev.filter((m) => m.modelId !== entry.modelId), entry]);
            }}
            onUpdateModel={(entry) => {
              setRemovedModelIds((prev) => prev.filter((id) => id !== entry.modelId));
              setAddedModels((prev) => [...prev.filter((m) => m.modelId !== entry.modelId), entry]);
            }}
            onRemoveModel={(modelId) => {
              setAddedModels((prev) => prev.filter((m) => m.modelId !== modelId));
              setRemovedModelIds((prev) => (prev.includes(modelId) ? prev : [...prev, modelId]));
            }}
          />

          <Show when={saveError()}>
            <p role="alert" class="mt-4 mb-0 text-caption text-safety-error-fg">
              {saveError()}
            </p>
          </Show>

          <ProviderActions {...props} record={record()} busy={busy()} />

          <StickySaveBar
            visible={isDirty()}
            label={t('settings.unsaved.barLabel')}
            discardLabel={t('settings.unsaved.discard')}
            saveLabel={t('settings.unsaved.saveChanges')}
            busy={busy()}
            locale={props.locale}
            onDiscard={discardAll}
            onSave={() => void saveAll()}
          />
        </article>
      )}
    </Show>
  );
}
