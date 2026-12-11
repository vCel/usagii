import type { JSX } from '@solidjs/web';
import {
  allowedHarnessesForSubscription,
  type CustomProviderUpsert,
  type EndpointModel,
  type HarnessRosterEntry,
  isDualAuthProvider,
  type ModelModality,
  type ModelRouteRecord,
  matchesProviderSearch,
  OPENROUTER_BASE_URLS,
  POPULAR_PROVIDER_IDS,
  type ProviderApiStyle,
  type ProviderRecord,
  providerBindingsOf,
  unifiedApiPeerId,
  unifiedOAuthPeerId,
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
import { Button, Input, SegmentedControl, Select } from '../components/primitives';
import { Switch } from '../components/primitives/Switch';
import { usePrimitiveTranslate } from '../components/primitives/shared';
import type { SupportedLocale } from '../i18n/types';
import { HarnessLogo } from '../lib/HarnessLogo';
import { getHarnessCliCommands } from '../lib/harness-icon-catalog';
import { getProviderIcon, providerIconTint, providerIconUrl } from '../lib/provider-icon-catalog';
import type { ProviderSession } from '../lib/provider-session';
import { ActionCardGrid, type ActionCardItem, InlineAlert } from '../primitives/controls';
import { PropertyGroup, PropertyRow, StickySaveBar } from '../primitives/form';
import {
  ChevronDown,
  Copy,
  Download,
  Ellipsis,
  Layers,
  Plug,
  RefreshCw,
  Trash2,
} from '../primitives/icon';
import { GlassPopover } from '../primitives/overlay';
import { useIndexHeaderSearch, useIndexSubpage, useLeaveGuard } from '../primitives/tabs';
import {
  AssignedHarnessesGrid,
  EndpointEditor,
  endpointError,
  installedHarnessOptions,
  isEditableProvider,
  ModelListSection,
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
  | { readonly kind: 'custom'; readonly template?: ProviderRecord; readonly from?: 'grid' | 'add' }
  | { readonly kind: 'provider'; readonly id: string; readonly from?: 'grid' | 'add' };

type Translate = ReturnType<typeof usePrimitiveTranslate>;

type CatalogTypeFilter = 'all' | 'api' | 'oauth';

const REMOVED_PROVIDERS_STORAGE_KEY = 'usagii.providers.removed.v1';
const ADDED_PROVIDERS_STORAGE_KEY = 'usagii.providers.added.v1';
const CATALOG_INITIAL_VISIBLE = 8;
const CATALOG_LOAD_BATCH = 4;

function readStoredIdSet(key: string): ReadonlySet<string> {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((entry): entry is string => typeof entry === 'string'));
  } catch {
    return new Set();
  }
}

function writeStoredIdSet(key: string, ids: ReadonlySet<string>): void {
  try {
    globalThis.localStorage?.setItem(key, JSON.stringify([...ids]));
  } catch {
    // Ignore storage quota / SSR errors.
  }
}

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

interface SubscriptionIssue {
  readonly kind: 'not_installed' | 'sign_in' | 'blocked';
  readonly harnessId: string;
  readonly harnessName: string;
  readonly message: string;
}

function isHarnessInstalledEntry(entry: HarnessRosterEntry | undefined): boolean {
  if (!entry) return false;
  if (entry.manifest.certification.blocker === 'binary_not_found') return false;
  return (
    entry.manifest.certification.state === 'available' ||
    Boolean(entry.binaryPath) ||
    Boolean(entry.manifest.certification.verifiedVersion)
  );
}

/**
 * Resolves the blocking issue for a consumer subscription provider, if any.
 * When non-null, the subscription cannot be enabled and displays an error state on its card & detail page.
 */
function subscriptionIssueFor(
  provider: ProviderRecord,
  harnesses: readonly HarnessRosterEntry[],
  t: Translate,
): SubscriptionIssue | null {
  if (provider.accessMode !== 'subscription') return null;
  // Dual-auth providers (e.g. OpenCode Go) can authenticate via API key without requiring the CLI binary.
  if (isDualAuthProvider(provider.providerId)) return null;
  // When no harnesses have been loaded yet (e.g. initial load or minimal test fixtures), don't falsely lock.
  if (harnesses.length === 0) return null;
  const allowed = allowedHarnessesForSubscription(provider.providerId);
  const officialId = allowed[0] ?? providerBindingsOf(provider)[0] ?? provider.useWith;
  if (!officialId) return null;
  const entry = harnesses.find((h) => h.manifest.harnessId === officialId);
  const harnessName = entry?.manifest.displayName ?? officialId;
  if (!isHarnessInstalledEntry(entry)) {
    return {
      kind: 'not_installed',
      harnessId: officialId,
      harnessName,
      message: t('providers.subscription.notInstalledError', { harness: harnessName }),
    };
  }
  const cert = entry?.manifest.certification;
  if (cert?.state === 'available') return null;
  if (cert?.blocker === 'auth_required') {
    return {
      kind: 'sign_in',
      harnessId: officialId,
      harnessName,
      message: t('providers.subscription.signInError', { harness: harnessName }),
    };
  }
  return {
    kind: 'blocked',
    harnessId: officialId,
    harnessName,
    message: t('providers.subscription.blockedError', { harness: harnessName }),
  };
}

function uniqueModelCount(
  provider: ProviderRecord,
  allRoutes: readonly ModelRouteRecord[],
  session: ProviderSession,
): number {
  const ids = new Set<string>();
  if (provider.accessMode === 'subscription') {
    const allowed = allowedHarnessesForSubscription(provider.providerId);
    const bindings = new Set(allowed.length > 0 ? allowed : providerBindingsOf(provider));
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
  const [catalogType, setCatalogType] = createSignal<CatalogTypeFilter>('all');
  const [showAllCatalog, setShowAllCatalog] = createSignal(false);
  const [catalogVisibleCount, setCatalogVisibleCount] = createSignal(CATALOG_INITIAL_VISIBLE);
  const [catalogSentinelEl, setCatalogSentinelEl] = createSignal<HTMLDivElement | null>(null);
  const [removedIds, setRemovedIds] = createSignal<ReadonlySet<string>>(
    readStoredIdSet(REMOVED_PROVIDERS_STORAGE_KEY),
  );
  const [addedIds, setAddedIds] = createSignal<ReadonlySet<string>>(
    readStoredIdSet(ADDED_PROVIDERS_STORAGE_KEY),
  );
  const enable = createEnableControl(props.session, t);

  const markAdded = (id: string): void => {
    const apiPeer = unifiedApiPeerId(id);
    const oauthPeer = unifiedOAuthPeerId(id);
    const targets = [id, apiPeer, oauthPeer].filter((x): x is string => Boolean(x));
    const nextAdded = new Set(addedIds());
    let changedAdded = false;
    for (const tId of targets) {
      if (!nextAdded.has(tId)) {
        nextAdded.add(tId);
        changedAdded = true;
      }
    }
    if (changedAdded) {
      setAddedIds(nextAdded);
      writeStoredIdSet(ADDED_PROVIDERS_STORAGE_KEY, nextAdded);
    }
    if (targets.some((tId) => removedIds().has(tId))) {
      const nextRemoved = new Set(removedIds());
      for (const tId of targets) nextRemoved.delete(tId);
      setRemovedIds(nextRemoved);
      writeStoredIdSet(REMOVED_PROVIDERS_STORAGE_KEY, nextRemoved);
    }
  };

  const removeFromList = (id: string): void => {
    const nextRemoved = new Set(removedIds());
    const nextAdded = new Set(addedIds());
    const apiPeer = unifiedApiPeerId(id);
    const oauthPeer = unifiedOAuthPeerId(id);
    const targets = [id, apiPeer, oauthPeer].filter((x): x is string => Boolean(x));
    for (const targetId of targets) {
      nextRemoved.add(targetId);
      nextAdded.delete(targetId);
      const rec = providerById(targetId);
      if (rec?.enabled) void props.session.setProviderEnabled(targetId, false);
    }
    setRemovedIds(nextRemoved);
    setAddedIds(nextAdded);
    writeStoredIdSet(REMOVED_PROVIDERS_STORAGE_KEY, nextRemoved);
    writeStoredIdSet(ADDED_PROVIDERS_STORAGE_KEY, nextAdded);
    setView({ kind: 'grid' });
  };

  const openFromCatalog = (id: string): void => {
    markAdded(id);
    setView({ kind: 'provider', id, from: 'add' });
  };

  const providerById = (id: string): ProviderRecord | undefined =>
    props.session.providers().find((provider) => provider.providerId === id);

  /** Returns the paired OAuth subscription record for a canonical API provider, if present in session. */
  const oauthPeerOf = (provider: ProviderRecord): ProviderRecord | undefined => {
    const peerId = unifiedOAuthPeerId(provider.providerId);
    return peerId ? providerById(peerId) : undefined;
  };

  /** True when a provider card represents a unified vendor supporting both OAuth and API Key. */
  const isUnifiedDual = (provider: ProviderRecord): boolean =>
    isDualAuthProvider(provider.providerId) || oauthPeerOf(provider) !== undefined;

  /**
   * Canonical list of providers for grid & catalog: paired OAuth records (`claude-subscription`,
   * `chatgpt-subscription`, `gemini-subscription`, `grok-subscription`) are folded into their
   * canonical vendor card (`anthropic`, `openai`, `google`, `xai`) when the API record is present.
   */
  const canonicalProviders = createMemo(() => {
    const all = props.session.providers();
    const idSet = new Set(all.map((p) => p.providerId));
    return all.filter((p) => {
      const apiPeer = unifiedApiPeerId(p.providerId);
      return !(apiPeer && idSet.has(apiPeer));
    });
  });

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
  const setHeaderSearch = useIndexHeaderSearch();
  createEffect(view, (current) =>
    untrack(() => {
      const backToGrid = () => setView({ kind: 'grid' });
      const backFrom = (from?: 'grid' | 'add') => () =>
        setView(from === 'add' ? { kind: 'add' } : { kind: 'grid' });
      const parentLabelFor = (from?: 'grid' | 'add'): string | undefined =>
        from === 'add' ? t('providers.custom.add') : undefined;
      if (current.kind === 'add') {
        announceSubpage({ title: t('providers.custom.add'), onBack: backToGrid });
        setHeaderSearch?.({
          label: t('providers.catalog.search'),
          placeholder: t('providers.catalog.search'),
          value: catalogQuery,
          onInput: setCatalogQuery,
        });
      } else if (current.kind === 'custom') {
        announceSubpage({
          title: current.template ? t('providers.detail.duplicate') : t('providers.catalog.custom'),
          parentLabel: parentLabelFor(current.from),
          onBack: backFrom(current.from),
        });
        setHeaderSearch?.(null);
      } else if (current.kind === 'provider') {
        const provider = providerById(current.id);
        const canonical = provider
          ? (providerById(unifiedApiPeerId(provider.providerId) ?? '') ?? provider)
          : undefined;
        announceSubpage(
          canonical
            ? {
                title: canonical.displayName,
                parentLabel: parentLabelFor(current.from),
                description: isUnifiedDual(canonical)
                  ? t('providers.auth.dualAuth')
                  : accessLabel(canonical),
                onBack: backFrom(current.from),
              }
            : null,
        );
        setHeaderSearch?.(null);
      } else {
        announceSubpage(null);
        setHeaderSearch?.({
          label: t('providers.grid.search'),
          placeholder: t('providers.grid.search'),
          value: query,
          onInput: setQuery,
        });
      }
    }),
  );
  onCleanup(() => {
    announceSubpage(null);
    setHeaderSearch?.(null);
  });

  function accessLabel(provider: ProviderRecord): string {
    if (provider.accessMode === 'cloud_iam_unavailable' || !provider.available) {
      return t('providers.auth.outsidePolicy');
    }
    if (isDualAuthProvider(provider.providerId)) {
      return t('providers.auth.dualAuth');
    }
    if (provider.accessMode === 'subscription') {
      return t('providers.auth.subscription', { alias: provider.accountAlias });
    }
    if (provider.accessMode === 'local') {
      return t('providers.auth.local', { alias: provider.accountAlias });
    }
    return t('providers.auth.apiKey', { alias: provider.accountAlias });
  }

  const isInUserList = (provider: ProviderRecord): boolean => {
    if (removedIds().has(provider.providerId)) return false;
    if (provider.kind === 'custom') return true;
    if (addedIds().has(provider.providerId)) return true;
    const peer = oauthPeerOf(provider);
    if (peer && addedIds().has(peer.providerId)) return true;
    return Boolean(provider.enabled || provider.hasKey || peer?.enabled);
  };

  const visibleProviders = createMemo(() => {
    const q = query();
    return canonicalProviders()
      .filter(isInUserList)
      .filter((provider) => matchesProviderSearch(provider, q));
  });

  const emptyText = (total: number): string =>
    props.session.loading()
      ? ''
      : total === 0
        ? t('providers.grid.none')
        : t('providers.grid.empty');

  const isSingleRecordActive = (rec: ProviderRecord): boolean =>
    rec.enabled &&
    rec.available &&
    subscriptionIssueFor(rec, props.session.harnesses(), t) === null;

  const providerFooter =
    (
      provider: ProviderRecord,
      issue: SubscriptionIssue | null,
      options?: { readonly inCatalog?: boolean },
    ): (() => JSX.Element) =>
    () => {
      const oauthPeer = oauthPeerOf(provider);
      const dual = isUnifiedDual(provider);
      const oauthRec = oauthPeer ?? (provider.accessMode === 'subscription' ? provider : undefined);
      const oauthActive = Boolean(oauthRec && isSingleRecordActive(oauthRec));
      const apiActive =
        provider.accessMode === 'api_key'
          ? isSingleRecordActive(provider)
          : isDualAuthProvider(provider.providerId) && provider.enabled && provider.available;
      const showOAuthBadge = dual
        ? Boolean(options?.inCatalog) || oauthActive || (!oauthActive && !apiActive)
        : false;
      const showApiBadge = dual
        ? Boolean(options?.inCatalog) || apiActive || (!oauthActive && !apiActive)
        : false;
      const totalModels = oauthPeer
        ? Math.max(
            uniqueModelCount(provider, props.session.models(), props.session),
            uniqueModelCount(oauthPeer, props.session.models(), props.session),
          )
        : uniqueModelCount(provider, props.session.models(), props.session);
      return (
        <>
          <span class="ura-provider-card-meta">
            <Show when={dual}>
              <Show when={showOAuthBadge}>
                <span class="ura-provider-access">{t('providers.card.subscription')}</span>
              </Show>
              <Show when={showApiBadge}>
                <span class="ura-provider-access">{t('providers.card.api')}</span>
              </Show>
            </Show>
            <Show when={!dual}>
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
            </Show>
            <Show when={provider.kind === 'custom'}>
              <span class="ura-provider-card-status" data-tone="neutral">
                {t('providers.grid.custom')}
              </span>
            </Show>
            <Show when={options?.inCatalog && isInUserList(provider)}>
              <span class="ura-provider-card-status" data-tone="neutral">
                {t('providers.catalog.added')}
              </span>
            </Show>
            <Show when={issue}>
              {(err) => (
                <span
                  role="img"
                  class="ura-provider-error-dot"
                  title={err().message}
                  aria-label={err().message}
                />
              )}
            </Show>
          </span>
          <span class="ura-provider-model-count">
            {t('providers.card.modelsCount', { count: totalModels })}
          </span>
        </>
      );
    };

  const cardSubtitle = (provider: ProviderRecord): string | undefined =>
    provider.accessMode === 'subscription' && !isDualAuthProvider(provider.providerId)
      ? provider.accountAlias
      : (provider.baseUrl ?? undefined);

  const isEffectivelyActive = (provider: ProviderRecord): boolean => {
    const peer = oauthPeerOf(provider);
    if (peer) return isSingleRecordActive(provider) || isSingleRecordActive(peer);
    return isSingleRecordActive(provider);
  };

  // Active and Disabled split on effective enabled state; top-right Switch toggles `enabled` (locked off on single-mode subscription errors).
  const providerItems = (active: boolean): ActionCardItem[] =>
    visibleProviders()
      .filter((provider) => isEffectivelyActive(provider) === active)
      .map((provider) => {
        const peer = oauthPeerOf(provider);
        const issue = peer ? null : subscriptionIssueFor(provider, props.session.harnesses(), t);
        const lockedOff = !provider.available || issue !== null;
        const checked = isEffectivelyActive(provider);
        const isPending =
          enable.pending(provider.providerId) || (peer ? enable.pending(peer.providerId) : false);
        return {
          id: provider.providerId,
          label: provider.displayName,
          description: cardSubtitle(provider),
          error: issue !== null,
          title: issue?.message,
          leading: () => <ProviderLogo record={provider} />,
          trailing: () => (
            <Switch
              ariaLabel={`${t(checked ? 'providers.enable.disable' : 'providers.enable.enable')}: ${provider.displayName}`}
              checked={checked}
              disabled={lockedOff || props.session.busy() || isPending}
              loading={isPending}
              locale={props.locale}
              onChange={(next) => {
                if (lockedOff) return;
                markAdded(provider.providerId);
                void enable.set(provider.providerId, next);
                if (peer) {
                  const peerIssue = subscriptionIssueFor(peer, props.session.harnesses(), t);
                  if (!next || peerIssue === null) void enable.set(peer.providerId, next);
                }
              }}
            />
          ),
          footer: providerFooter(provider, issue),
        };
      });

  const matchesCatalogType = (provider: ProviderRecord, filter: CatalogTypeFilter): boolean => {
    if (filter === 'all') return true;
    if (filter === 'api') {
      return provider.accessMode === 'api_key' || isUnifiedDual(provider);
    }
    return provider.accessMode === 'subscription' || isUnifiedDual(provider);
  };

  // Built-in catalog excludes custom endpoints and local servers (local endpoints live under Custom).
  const catalogBaseProviders = createMemo(() =>
    canonicalProviders().filter(
      (provider) => provider.kind !== 'custom' && provider.accessMode !== 'local',
    ),
  );

  const catalogFilteredProviders = createMemo(() => {
    const q = catalogQuery();
    const filter = catalogType();
    return catalogBaseProviders().filter(
      (provider) => matchesCatalogType(provider, filter) && matchesProviderSearch(provider, q),
    );
  });

  const toCatalogCard = (provider: ProviderRecord): ActionCardItem => ({
    id: provider.providerId,
    label: provider.displayName,
    description: cardSubtitle(provider),
    leading: () => <ProviderLogo record={provider} />,
    footer: providerFooter(provider, null, { inCatalog: true }),
  });

  const popularCatalogItems = createMemo((): ActionCardItem[] => {
    const byId = new Map(catalogFilteredProviders().map((p) => [p.providerId, p]));
    const ordered: ProviderRecord[] = [];
    for (const id of POPULAR_PROVIDER_IDS) {
      const hit = byId.get(id);
      if (hit) ordered.push(hit);
    }
    return ordered.map(toCatalogCard);
  });

  const isCatalogFiltering = () => catalogQuery().trim().length > 0 || catalogType() !== 'all';
  const catalogAllExpanded = () => showAllCatalog() || isCatalogFiltering();

  const visibleAllCatalogItems = createMemo((): ActionCardItem[] => {
    const all = catalogFilteredProviders();
    const limit = isCatalogFiltering() ? all.length : catalogVisibleCount();
    return all.slice(0, limit).map(toCatalogCard);
  });

  const catalogHasMore = () =>
    catalogAllExpanded() &&
    !isCatalogFiltering() &&
    catalogVisibleCount() < catalogFilteredProviders().length;

  // Reset lazy-load batch size when entering the Add Provider page or changing filters.
  createEffect(
    () => ({
      inAdd: view().kind === 'add',
      q: catalogQuery(),
      filter: catalogType(),
    }),
    ({ inAdd }) => {
      if (!inAdd) {
        setShowAllCatalog(false);
        setCatalogQuery('');
        setCatalogType('all');
      }
      setCatalogVisibleCount(CATALOG_INITIAL_VISIBLE);
    },
  );

  // Lazy-load more rows in "All Providers" as the sentinel enters the viewport.
  createEffect(
    () => ({
      el: catalogSentinelEl(),
      hasMore: catalogHasMore(),
      total: catalogFilteredProviders().length,
    }),
    ({ el, hasMore, total }) => {
      if (!el || !hasMore || typeof IntersectionObserver === 'undefined') return;
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            setCatalogVisibleCount((prev) => Math.min(prev + CATALOG_LOAD_BATCH, total));
          }
        },
        { rootMargin: '120px' },
      );
      observer.observe(el);
      return () => observer.disconnect();
    },
  );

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
        <Show when={!setHeaderSearch}>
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
          </div>
        </Show>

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
              leadingAction={{
                label: t('providers.custom.add'),
                description: t('providers.add.description'),
                ariaLabel: t('providers.custom.add'),
                onClick: () => setView({ kind: 'add' }),
              }}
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
        <Show when={!setHeaderSearch}>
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
          </div>
        </Show>

        <div class="ura-subpage-bar">
          <p class={CAPTION}>{t('providers.catalog.customDescription')}</p>
          <SegmentedControl<CatalogTypeFilter>
            ariaLabel={t('providers.grid.filter')}
            compact
            variant="accent"
            value={catalogType()}
            locale={props.locale}
            options={[
              { value: 'all', label: t('providers.catalog.filterAll') },
              { value: 'api', label: t('providers.catalog.filterApi') },
              { value: 'oauth', label: t('providers.catalog.filterSubscription') },
            ]}
            onChange={setCatalogType}
          />
        </div>

        <Show when={!isCatalogFiltering() || popularCatalogItems().length > 0}>
          <PropertyGroup label={t('providers.catalog.popular')} bare>
            <ActionCardGrid
              ariaLabel={t('providers.catalog.popular')}
              items={popularCatalogItems()}
              density="tall"
              leadingAction={
                isCatalogFiltering()
                  ? undefined
                  : {
                      label: t('providers.catalog.custom'),
                      description: t('providers.catalog.customDescription'),
                      ariaLabel: t('providers.catalog.custom'),
                      onClick: () => setView({ kind: 'custom', from: 'add' }),
                    }
              }
              onOpen={openFromCatalog}
            />
          </PropertyGroup>
        </Show>

        <div class="ura-providers-disabled">
          <PropertyGroup label={t('providers.catalog.allProviders')} bare>
            <Show
              when={catalogAllExpanded()}
              fallback={
                <div class="ura-catalog-all-wrap">
                  <button
                    type="button"
                    class="ura-catalog-show-all"
                    onClick={() => setShowAllCatalog(true)}
                  >
                    <Layers class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
                    <span class="ura-catalog-show-all-title">{t('providers.catalog.showAll')}</span>
                    <span class="ura-catalog-show-all-count">
                      {catalogFilteredProviders().length}
                    </span>
                    <ChevronDown
                      class="stroke-icon w-3.5 h-3.5 ura-catalog-show-all-chevron"
                      aria-hidden="true"
                    />
                  </button>
                </div>
              }
            >
              <ActionCardGrid
                ariaLabel={t('providers.catalog.allProviders')}
                items={visibleAllCatalogItems()}
                density="tall"
                onOpen={openFromCatalog}
                empty={<p class={CAPTION}>{t('providers.catalog.empty')}</p>}
              />
              <Show when={catalogHasMore()}>
                <div
                  ref={(el) => {
                    setCatalogSentinelEl(el);
                  }}
                  class="ura-catalog-skeleton-grid"
                  aria-hidden="true"
                >
                  <For each={[0, 1, 2, 3]}>
                    {() => (
                      <div class="ura-catalog-skeleton-card">
                        <div class="ura-catalog-skeleton-line" />
                        <div class="ura-catalog-skeleton-line is-short" />
                      </div>
                    )}
                  </For>
                </div>
              </Show>
            </Show>
          </PropertyGroup>
        </div>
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
          if (current.kind !== 'provider' || !providerById(current.id)) return undefined;
          const apiPeer = unifiedApiPeerId(current.id);
          return apiPeer && providerById(apiPeer) ? apiPeer : current.id;
        })()}
        keyed
      >
        {(canonicalId) => (
          <ProviderDetail
            {...props}
            providerId={(() => {
              const current = view();
              return current.kind === 'provider' ? current.id : canonicalId;
            })()}
            accessLabel={accessLabel}
            enable={enable}
            onSwitchPeer={(nextId) => {
              const current = view();
              setView({
                kind: 'provider',
                id: nextId,
                from: current.kind === 'provider' ? current.from : undefined,
              });
            }}
            onDuplicate={(source) => setView({ kind: 'custom', template: source })}
            onRemoveFromList={removeFromList}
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
    readonly onSwitchPeer: (nextProviderId: string) => void;
    readonly onDuplicate: (source: ProviderRecord) => void;
    readonly onRemoveFromList: (providerId: string) => void;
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
  const [menuOpen, setMenuOpen] = createSignal(false);
  const [menuAnchor, setMenuAnchor] = createSignal<HTMLElement | undefined>(undefined);
  const [testError, setTestError] = createSignal<string>();

  // Reset staged drafts when switching between paired auth peers (OAuth ↔ API Key) while keeping
  // ProviderDetail & SegmentedControl mounted so the sliding indicator animates smoothly.
  let lastSyncedPeerId = initialRecord?.providerId;
  createEffect(
    () => props.providerId,
    (nextId) => {
      if (nextId === lastSyncedPeerId) return;
      lastSyncedPeerId = nextId;
      const rec = untrack(provider);
      if (rec) {
        setNameDraft(rec.displayName);
        setUrlDraft(rec.baseUrl);
        setStyleDraft(effectiveStyleOf(rec));
        setBindingsDraft([...providerBindingsOf(rec)]);
      }
      setKeyDraft('');
      setReplacingKey(false);
      setRemoveKeyPending(false);
      setAddedModels([]);
      setRemovedModelIds([]);
      setHiddenOverrides({});
      setSaveError(undefined);
      setTestError(undefined);
    },
  );

  const busy = () =>
    props.session.busy() ||
    props.session.testingProviderId() !== null ||
    saving() ||
    props.enable.pending(props.providerId);

  const kindLabel = (record: ProviderRecord): string =>
    t(record.kind === 'custom' ? 'providers.detail.typeCustom' : 'providers.detail.typeBuiltin');

  const isDualAuth = () => {
    const rec = provider();
    return rec ? isDualAuthProvider(rec.providerId) : false;
  };
  const [dualTab, setDualTab] = createSignal<'oauth' | 'api'>('oauth');
  const showingOAuthView = () =>
    isDualAuth() ? dualTab() === 'oauth' : provider()?.accessMode === 'subscription';

  const oauthPeerRecord = createMemo(() => {
    const rec = provider();
    if (!rec) return undefined;
    if (rec.accessMode === 'subscription') return rec;
    const peerId = unifiedOAuthPeerId(rec.providerId);
    return peerId ? props.session.providers().find((p) => p.providerId === peerId) : undefined;
  });

  const apiPeerRecord = createMemo(() => {
    const rec = provider();
    if (!rec) return undefined;
    if (rec.accessMode !== 'subscription') return rec;
    const peerId = unifiedApiPeerId(rec.providerId);
    return peerId ? props.session.providers().find((p) => p.providerId === peerId) : undefined;
  });

  const hasAuthPair = () => Boolean(oauthPeerRecord() && apiPeerRecord()) || isDualAuth();
  const canonicalDisplayRecord = () => apiPeerRecord() ?? provider();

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
      if (!isDualAuthProvider(rec.providerId)) return [...byId.values()];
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

  const subIssue = createMemo(() => {
    const rec = provider();
    return rec ? subscriptionIssueFor(rec, props.session.harnesses(), t) : null;
  });

  const canTestConnection = (rec: ProviderRecord): boolean =>
    isEditableProvider(rec) ||
    isDualAuthProvider(rec.providerId) ||
    (rec.available && (rec.accessMode === 'api_key' || rec.accessMode === 'local'));

  const testResult = () => props.session.testResults()[props.providerId];

  const runConnectionTest = async (): Promise<void> => {
    setTestError(undefined);
    const tested = await props.session.testProvider(props.providerId);
    if (!tested) setTestError(endpointError(t, props.session.errorCode()));
  };

  const runDeleteCustom = async (): Promise<void> => {
    setMenuOpen(false);
    setSaveError(undefined);
    await props.session.deleteEndpoint(props.providerId);
    if (props.session.endpoints().some((item) => item.providerId === props.providerId)) {
      setSaveError(endpointError(t, props.session.errorCode()));
    }
  };

  return (
    <Show when={provider()}>
      {(record) => {
        const lockedOff = () => !record().available || subIssue() !== null;
        const headerRecord = () => canonicalDisplayRecord() ?? record();
        const isRecordActive = (rec: ProviderRecord | undefined): boolean =>
          Boolean(
            rec?.enabled &&
              rec.available &&
              subscriptionIssueFor(rec, props.session.harnesses(), t) === null,
          );
        const oauthTabState = (): 'on' | 'error' | 'off' => {
          const rec = oauthPeerRecord();
          if (!rec) return 'off';
          if (isRecordActive(rec)) return 'on';
          if (rec.enabled && subscriptionIssueFor(rec, props.session.harnesses(), t) !== null) {
            return 'error';
          }
          return 'off';
        };
        const apiTabState = (): 'on' | 'off' => {
          if (isDualAuth()) return record().enabled && record().available ? 'on' : 'off';
          const rec = apiPeerRecord();
          return isRecordActive(rec) ? 'on' : 'off';
        };
        const authModeTabs = () => {
          const tabs: Array<{
            readonly id: 'oauth' | 'api' | 'local' | 'iam';
            readonly label: string;
            readonly state: 'on' | 'error' | 'off';
            readonly selected: boolean;
            readonly onSelect: () => void;
          }> = [];
          const oauthRec = oauthPeerRecord();
          const apiRec = apiPeerRecord();
          if (oauthRec) {
            tabs.push({
              id: 'oauth',
              label: t('providers.authMode.oauth'),
              state: oauthTabState(),
              selected: showingOAuthView(),
              onSelect: () => {
                if (isDualAuth()) setDualTab('oauth');
                else if (oauthRec.providerId !== props.providerId) {
                  props.onSwitchPeer(oauthRec.providerId);
                }
              },
            });
          }
          if (isDualAuth() || (apiRec && apiRec.accessMode === 'api_key')) {
            tabs.push({
              id: 'api',
              label: t('providers.authMode.apiKey'),
              state: apiTabState(),
              selected: !showingOAuthView(),
              onSelect: () => {
                if (isDualAuth()) setDualTab('api');
                else if (apiRec && apiRec.providerId !== props.providerId) {
                  props.onSwitchPeer(apiRec.providerId);
                }
              },
            });
          }
          if (!oauthRec && record().accessMode === 'local') {
            tabs.push({
              id: 'local',
              label: t('providers.grid.local'),
              state: isRecordActive(record()) ? 'on' : 'off',
              selected: true,
              onSelect: noop,
            });
          }
          if (!oauthRec && record().accessMode === 'cloud_iam_unavailable') {
            tabs.push({
              id: 'iam',
              label: t('providers.card.iam'),
              state: 'off',
              selected: true,
              onSelect: noop,
            });
          }
          return tabs;
        };
        const authSummaryText = (): string => {
          if (showingOAuthView()) return t('providers.authMode.oauthSummary');
          if (record().accessMode === 'local') return t('providers.authMode.localSummary');
          if (record().accessMode === 'cloud_iam_unavailable') {
            return t('providers.authMode.iamSummary');
          }
          return t('providers.authMode.apiSummary');
        };
        const connectionTitle = (): string =>
          showingOAuthView()
            ? t('providers.detail.oauthConnection')
            : hasAuthPair()
              ? t('providers.detail.apiConnection')
              : t('providers.detail.connection');
        return (
          <article
            class="ura-provider-form-body flex flex-col"
            aria-label={headerRecord().displayName}
          >
            <div class="ura-provider-identity">
              <PropertyRow
                leading={<ProviderLogo record={headerRecord()} />}
                label={headerRecord().displayName}
                description={`${kindLabel(headerRecord())} · ${hasAuthPair() ? t('providers.auth.dualAuth') : props.accessLabel(record())}`}
              >
                <div class={ACTIONS}>
                  <Button
                    ref={(el) => {
                      setMenuAnchor(el);
                    }}
                    variant="ghost"
                    size="sm"
                    iconOnly
                    ariaLabel={t('providers.detail.moreActions')}
                    title={t('providers.detail.moreActions')}
                    ariaHasPopup="menu"
                    ariaExpanded={menuOpen()}
                    disabled={busy()}
                    locale={props.locale}
                    onClick={() => setMenuOpen((prev) => !prev)}
                  >
                    <Ellipsis class="stroke-icon w-4 h-4" aria-hidden="true" />
                  </Button>
                  <GlassPopover
                    open={menuOpen()}
                    onClose={() => setMenuOpen(false)}
                    anchorEl={menuAnchor}
                    align="end"
                    placement="down"
                    originBloom
                    shadow
                    role="menu"
                    ariaLabel={t('providers.detail.moreActions')}
                  >
                    <div class="ura-provider-overflow-menu">
                      <Show when={!showingOAuthView()}>
                        <button
                          type="button"
                          role="menuitem"
                          class="ura-provider-overflow-item"
                          onClick={() => {
                            setMenuOpen(false);
                            props.onDuplicate(record());
                          }}
                        >
                          <Copy class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
                          <span>{t('providers.detail.duplicate')}</span>
                        </button>
                        <hr class="ura-provider-overflow-sep border-0" />
                      </Show>
                      <Show
                        when={record().kind === 'custom'}
                        fallback={
                          <button
                            type="button"
                            role="menuitem"
                            class="ura-provider-overflow-item ura-provider-overflow-danger"
                            onClick={() => {
                              setMenuOpen(false);
                              props.onRemoveFromList(record().providerId);
                            }}
                          >
                            <Trash2 class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
                            <span>{t('providers.detail.removeFromList')}</span>
                          </button>
                        }
                      >
                        <button
                          type="button"
                          role="menuitem"
                          class="ura-provider-overflow-item ura-provider-overflow-danger"
                          onClick={() => void runDeleteCustom()}
                        >
                          <Trash2 class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
                          <span>{t('providers.endpoint.delete')}</span>
                        </button>
                      </Show>
                    </div>
                  </GlassPopover>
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

            <div class="ura-auth-mode-bar">
              <SegmentedControl<'oauth' | 'api' | 'local' | 'iam'>
                ariaLabel={t('providers.authMode.label')}
                compact
                value={authModeTabs().find((tab) => tab.selected)?.id ?? 'api'}
                locale={props.locale}
                options={authModeTabs().map((tab) => ({
                  value: tab.id,
                  label: (
                    <span class="ura-auth-mode-option">
                      <span class="ura-auth-mode-dot" data-state={tab.state} aria-hidden="true" />
                      <span>{tab.label}</span>
                    </span>
                  ),
                }))}
                onChange={(next) => {
                  authModeTabs()
                    .find((tab) => tab.id === next)
                    ?.onSelect();
                }}
              />
              <p class="ura-auth-mode-summary">{authSummaryText()}</p>
            </div>

            <PropertyGroup
              label={connectionTitle()}
              inset
              actions={
                <Switch
                  label={t('providers.enable.label')}
                  ariaLabel={`${t('providers.enable.label')}: ${record().displayName}`}
                  checked={record().enabled && !lockedOff()}
                  disabled={busy() || lockedOff()}
                  loading={props.enable.pending(props.providerId)}
                  locale={props.locale}
                  onChange={(next) => {
                    if (lockedOff()) return;
                    void props.enable.set(props.providerId, next);
                  }}
                />
              }
            >
              <Show when={showingOAuthView()}>
                {(() => {
                  const officialIds = () => allowedHarnessesForSubscription(record().providerId);
                  const boundHarnessId = (): string =>
                    officialIds()[0] ?? providerBindingsOf(record())[0] ?? record().useWith;
                  const boundHarness = () =>
                    props.session
                      .harnesses()
                      .find((h) => h.manifest.harnessId === boundHarnessId());
                  const cli = () => getHarnessCliCommands(boundHarnessId());
                  const isInstalled = (): boolean => isHarnessInstalledEntry(boundHarness());
                  const versionText = (): string => {
                    const h = boundHarness();
                    if (!h || !isInstalled()) return t('harnesses.state.notInstalled');
                    const cmd = h.binaryPath ?? h.manifest.executableCandidates.win32[0] ?? '';
                    const ver = h.manifest.certification.verifiedVersion;
                    return ver ? `${cmd} · v${ver}` : cmd;
                  };
                  return (
                    <div class="flex flex-col gap-3">
                      <Show when={subIssue()}>
                        {(issue) => (
                          <InlineAlert
                            tone="error"
                            message={t('providers.subscription.resolveError', {
                              reason: issue().message,
                              provider: record().displayName,
                            })}
                          />
                        )}
                      </Show>
                      <div class="ura-sub-cli-card">
                        <div class="ura-sub-cli-left">
                          <HarnessLogo harnessId={boundHarnessId()} />
                          <div class="ura-sub-cli-meta">
                            <span class="ura-sub-cli-name">
                              {boundHarness()?.manifest.displayName ?? boundHarnessId()}
                            </span>
                            <span class="ura-sub-cli-path">{versionText()}</span>
                          </div>
                        </div>
                        <div class={ACTIONS}>
                          <Show when={isInstalled() && cli().connect && props.onRunCommand}>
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
                          <Show when={!isInstalled() && cli().install && props.onRunCommand}>
                            <Button
                              variant="primary"
                              size="sm"
                              disabled={busy()}
                              onClick={() => {
                                const cmd = cli().install;
                                if (cmd) props.onRunCommand?.(cmd);
                              }}
                            >
                              <Download class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
                              <span>{t('harnesses.action.install')}</span>
                            </Button>
                          </Show>
                          <Button
                            variant="ghost"
                            size="sm"
                            iconOnly
                            ariaLabel={t('harnesses.action.probe')}
                            title={t('harnesses.action.probe')}
                            disabled={busy()}
                            onClick={() => void props.session.probeHarnesses()}
                          >
                            <RefreshCw class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
                          </Button>
                        </div>
                      </div>
                      <p class={CAPTION}>{t('providers.detail.oauthNote')}</p>
                    </div>
                  );
                })()}
              </Show>
              <Show when={!showingOAuthView()}>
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

                <PropertyRow layout="stacked" label={t('providers.endpoint.apiKey')}>
                  <Show
                    when={
                      record().accessMode === 'api_key' ||
                      isEditableProvider(record()) ||
                      isDualAuth()
                    }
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
                    <Show when={record().hasKey && !replacingKey() && !removeKeyPending()}>
                      <div class="ura-key-saved-bar">
                        <span class="ura-key-saved-mask">
                          <span class="ura-status-dot" data-tone="success" aria-hidden="true" />
                          <span>••••••••••••</span>
                        </span>
                        <div class={ACTIONS}>
                          <Button
                            variant="ghost"
                            size="xs"
                            disabled={busy()}
                            onClick={() => {
                              setKeyDraft('');
                              setReplacingKey(true);
                            }}
                          >
                            {t('providers.endpoint.replaceKey')}
                          </Button>
                          <Button
                            variant="ghost"
                            size="xs"
                            class="ura-key-remove-btn"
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
                      </div>
                    </Show>
                    <Show when={!record().hasKey || replacingKey() || removeKeyPending()}>
                      <div class="ura-key-input-row">
                        <div class="flex-1 min-w-0">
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
                        </div>
                        <Show when={record().hasKey && replacingKey()}>
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={busy()}
                            onClick={() => {
                              setKeyDraft('');
                              setReplacingKey(false);
                            }}
                          >
                            {t('providers.endpoint.cancel')}
                          </Button>
                        </Show>
                      </div>
                    </Show>
                  </Show>
                </PropertyRow>

                <div class="ura-provider-endpoint-grid">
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
                        const kept = bindingsDraft().filter((id) =>
                          nextOpts.some((o) => o.id === id),
                        );
                        if (kept.length === 0 && nextOpts[0]) setBindingsDraft([nextOpts[0].id]);
                        else setBindingsDraft(kept);
                      }}
                    />
                  </PropertyRow>
                </div>

                <Show when={canTestConnection(record())}>
                  <div class="ura-conn-test-bar">
                    <div class="ura-conn-test-status" role="status">
                      <span
                        class="ura-status-dot"
                        data-tone={
                          testError()
                            ? 'error'
                            : testResult()
                              ? testResult()?.ok
                                ? 'success'
                                : 'error'
                              : 'neutral'
                        }
                        aria-hidden="true"
                      />
                      <span
                        class="ura-conn-test-text"
                        data-tone={
                          testError()
                            ? 'error'
                            : testResult()
                              ? testResult()?.ok
                                ? 'success'
                                : 'error'
                              : 'neutral'
                        }
                      >
                        {props.session.testingProviderId() === props.providerId
                          ? t('providers.endpoint.testing')
                          : testError()
                            ? testError()
                            : testResult()
                              ? testResult()?.ok
                                ? testResult()?.latencyMs === null
                                  ? t('providers.endpoint.ok')
                                  : t('providers.endpoint.okLatency', {
                                      latency: testResult()?.latencyMs ?? 0,
                                    })
                                : endpointError(t, testResult()?.errorCode)
                              : t('providers.detail.testHint')}
                      </span>
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={busy()}
                      onClick={() => void runConnectionTest()}
                    >
                      {t(
                        props.session.testingProviderId() === props.providerId
                          ? 'providers.endpoint.testing'
                          : 'providers.detail.testConnection',
                      )}
                    </Button>
                  </div>
                </Show>
              </Show>
            </PropertyGroup>

            <PropertyGroup
              label={
                showingOAuthView()
                  ? t('providers.subscription.officialHarness')
                  : t('providers.endpoint.assignedHarnesses')
              }
              inset
            >
              <AssignedHarnessesGrid
                {...props}
                providerId={record().providerId}
                style={styleDraft()}
                selected={bindingsDraft()}
                forSubscription={showingOAuthView()}
                disabled={busy()}
                onChange={setBindingsDraft}
              />
            </PropertyGroup>

            <ModelListSection
              locale={props.locale}
              items={mergedModels()}
              busy={busy()}
              readOnly={showingOAuthView()}
              canFetch={record().available && !showingOAuthView()}
              fetchLabelKey="providers.detail.autoFill"
              fetchDiffText={fetchDiffText()}
              onFetch={() => void props.session.fetchModels(props.providerId)}
              onToggleEnabled={(item, next) =>
                setHiddenOverrides((prev) => ({ ...prev, [item.modelId]: !next }))
              }
              onAddModel={(entry) => {
                setRemovedModelIds((prev) => prev.filter((id) => id !== entry.modelId));
                setAddedModels((prev) => [
                  ...prev.filter((m) => m.modelId !== entry.modelId),
                  entry,
                ]);
              }}
              onUpdateModel={(entry) => {
                setRemovedModelIds((prev) => prev.filter((id) => id !== entry.modelId));
                setAddedModels((prev) => [
                  ...prev.filter((m) => m.modelId !== entry.modelId),
                  entry,
                ]);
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
        );
      }}
    </Show>
  );
}
