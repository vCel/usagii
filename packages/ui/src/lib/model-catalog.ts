import {
  type HarnessModel,
  type HarnessSummary,
  type ModelCapabilityState,
  type ModelRouteRecord,
  openRouterModelSlug,
  type ProviderRecord,
  providerBindingsOf,
  subscriptionProviderForHarness,
} from '@usagii/shared';
import type { ComposerTarget, HarnessPickerPreferences } from './composer-preferences';

export interface CatalogModel extends HarnessModel {
  readonly favorite: boolean;
  /** When present, use ProviderSession.toggleFavorite rather than local favorites. */
  readonly routeId?: string;
  readonly reasoningEffort: ModelCapabilityState;
  /** Set on rows that belong to a custom endpoint; send it with the turn (D7). */
  readonly providerId?: string;
  /** True when this endpoint row cannot be used until a key is set (Settings ? Providers). */
  readonly needsKey?: boolean;
}

export interface HarnessTab extends ComposerTarget {
  readonly id: string;
  readonly name: string;
  readonly available: boolean;
}

export interface ModelCatalogOptions extends ComposerTarget {
  readonly harnesses?: readonly HarnessSummary[];
  readonly models?: readonly ModelRouteRecord[];
  /** Provider records; custom endpoints bound to this target add a group of models. */
  readonly providers?: readonly ProviderRecord[];
  readonly isLocalFavorite?: (modelId: string, target: ComposerTarget) => boolean;
}

export function modelCatalog(options: ModelCatalogOptions): CatalogModel[] {
  const { route, harnessId, harnesses, models, providers, isLocalFavorite } = options;
  const target = { route, harnessId };
  const favorite = (id: string) => isLocalFavorite?.(id, target) ?? false;
  if (route === 'fake') {
    return [
      {
        modelId: 'fake-v1',
        displayName: 'Fake v1',
        provider: 'Local',
        favorite: favorite('fake-v1'),
        default: true,
        reasoningEffort: 'unsupported',
      },
    ];
  }
  if (route === 'acp') {
    const harness = harnesses?.find((entry) => entry.harnessId === harnessId);
    const subProviderId = harnessId ? subscriptionProviderForHarness(harnessId) : null;
    const subProvider =
      subProviderId && providers
        ? providers.find((entry) => entry.providerId === subProviderId)
        : undefined;
    const subscriptionDisabled = subProvider !== undefined && !subProvider.enabled;
    const builtIn = subscriptionDisabled
      ? []
      : (harness?.models ?? []).map(
          (model): CatalogModel => ({
            ...model,
            favorite: favorite(model.modelId),
            reasoningEffort: harness?.supportsEffort ? 'supported' : 'unsupported',
          }),
        );
    return [...builtIn, ...endpointModels(providers, models, harnessId ?? '', favorite)];
  }
  // No direct/no-harness route: models require a real harness.
  return [];
}

/** Rows for endpoints and enabled built-in API/local providers bound to a real harness id. */
function endpointModels(
  providers: readonly ProviderRecord[] | undefined,
  models: readonly ModelRouteRecord[] | undefined,
  useWith: string,
  favorite: (modelId: string) => boolean,
): CatalogModel[] {
  if (!useWith) return [];
  const rows: CatalogModel[] = [];
  const openRouterRoutes = new Map(
    models
      ?.filter((model) => model.providerId === 'openrouter' && !model.retired)
      .map((model) => [model.modelId, model]),
  );
  for (const provider of providers ?? []) {
    const isUsableBuiltin =
      provider.kind === 'builtin' &&
      provider.available &&
      (provider.accessMode === 'api_key' || provider.accessMode === 'local');
    if (
      (provider.kind !== 'custom' && !isUsableBuiltin) ||
      !provider.enabled ||
      !providerBindingsOf(provider).includes(useWith)
    )
      continue;
    const isBuiltinNonRouter = provider.kind === 'builtin' && provider.providerId !== 'openrouter';
    const needsKey = !provider.hasKey && provider.accessMode !== 'local';
    if (
      isBuiltinNonRouter &&
      provider.accessMode === 'api_key' &&
      needsKey &&
      provider.models.length === 0
    ) {
      continue;
    }
    const seenIds = new Set<string>();
    for (const model of provider.models) {
      const route =
        provider.providerId === 'openrouter'
          ? (openRouterRoutes.get(openRouterModelSlug(model.modelId) ?? model.modelId) ??
            openRouterRoutes.get(model.modelId))
          : models?.find(
              (r) =>
                r.providerId === provider.providerId && r.modelId === model.modelId && !r.retired,
            );
      seenIds.add(model.modelId);
      rows.push({
        modelId: model.modelId,
        displayName: model.displayName ?? model.modelId,
        provider: provider.displayName,
        providerId: provider.providerId,
        needsKey,
        favorite: favorite(model.modelId),
        reasoningEffort:
          route?.capabilities.reasoningEffort === 'unsupported' ? 'unsupported' : 'supported',
      });
    }
    if (isBuiltinNonRouter && (provider.hasKey || provider.accessMode === 'local')) {
      for (const route of models ?? []) {
        if (
          route.providerId !== provider.providerId ||
          route.retired ||
          route.hidden ||
          seenIds.has(route.modelId)
        ) {
          continue;
        }
        seenIds.add(route.modelId);
        rows.push({
          modelId: route.modelId,
          displayName: route.displayName,
          provider: provider.displayName,
          providerId: provider.providerId,
          needsKey,
          favorite: route.favorite || favorite(route.modelId),
          routeId: route.routeId,
          reasoningEffort:
            route.capabilities.reasoningEffort === 'unsupported' ? 'unsupported' : 'supported',
        });
      }
    }
  }
  return rows;
}

export interface MissingKey {
  readonly providerId: string;
  /** Provider display name for the inline note. */
  readonly label: string;
}

/**
 * The provider whose key is missing for the current composer selection, or null when the turn can
 * be sent (D6). The composer shows a small note linking to Settings ? Providers when non-null.
 */
export function missingKey(input: {
  readonly route: ComposerTarget['route'];
  readonly providerId?: string | null;
  readonly providers?: readonly ProviderRecord[];
}): MissingKey | null {
  if (input.route !== 'acp' || !input.providerId) return null;
  const provider = (input.providers ?? []).find((p) => p.providerId === input.providerId);
  if (!provider) return null;
  if (provider.hasKey || provider.accessMode === 'local') return null;
  return { providerId: provider.providerId, label: provider.displayName };
}

/**
 * Picker catalog for one tab: the tab's models, plus a leading "harness default" row when the tab
 * declares no default of its own (a route/harness without a catalog still runs on its default).
 * Shared by the composer and Settings › Subagents so both pickers list exactly the same models.
 */
export function catalogWithHarnessDefault(input: {
  readonly tab: HarnessTab;
  readonly harnesses: readonly Pick<HarnessSummary, 'harnessId' | 'supportsEffort'>[];
  readonly models: readonly ModelRouteRecord[];
  readonly providers: readonly ProviderRecord[];
  readonly defaultModelId: string;
  readonly defaultLabel: string;
  readonly isLocalFavorite?: (modelId: string, target: ComposerTarget) => boolean;
}): CatalogModel[] {
  const { tab } = input;
  const catalog = modelCatalog({
    route: tab.route,
    harnessId: tab.harnessId ?? null,
    harnesses: input.harnesses as readonly HarnessSummary[],
    models: input.models,
    providers: input.providers,
    ...(input.isLocalFavorite ? { isLocalFavorite: input.isLocalFavorite } : {}),
  });
  if (
    catalog.some(
      (model) => !model.providerId || (model.providerId === 'openrouter' && model.default),
    )
  ) {
    return catalog;
  }
  return [
    {
      modelId: input.defaultModelId,
      displayName: input.defaultLabel,
      provider: tab.name,
      favorite: false,
      default: true,
      reasoningEffort: input.harnesses.some((h) => h.harnessId === tab.id && h.supportsEffort)
        ? 'supported'
        : 'unsupported',
    },
    ...catalog,
  ];
}

export function harnessTabs(
  harnesses: readonly Pick<HarnessSummary, 'harnessId' | 'displayName' | 'availability'>[],
): HarnessTab[] {
  return [
    { id: 'fake', name: 'Fake', route: 'fake', available: true },
    ...harnesses.map(
      (harness): HarnessTab => ({
        id: harness.harnessId,
        name: harness.displayName,
        route: 'acp',
        harnessId: harness.harnessId,
        available: harness.availability === 'available',
      }),
    ),
  ];
}

export function orderHarnessTabs(
  tabs: readonly HarnessTab[],
  order: readonly string[],
): HarnessTab[] {
  const position = new Map(order.map((id, index) => [id, index]));
  return [...tabs].sort(
    (a, b) => (position.get(a.id) ?? order.length) - (position.get(b.id) ?? order.length),
  );
}

export function visibleHarnessTabs(
  tabs: readonly HarnessTab[],
  preferences: HarnessPickerPreferences,
  inUse: string,
): HarnessTab[] {
  const hidden = new Set(preferences.hidden);
  const known =
    tabs.some((tab) => tab.id === inUse) || !inUse
      ? tabs
      : [
          ...tabs,
          { id: inUse, name: inUse, route: 'acp' as const, harnessId: inUse, available: false },
        ];
  return orderHarnessTabs(known, preferences.order).filter(
    (tab) => tab.id === inUse || (tab.available && !hidden.has(tab.id)),
  );
}
