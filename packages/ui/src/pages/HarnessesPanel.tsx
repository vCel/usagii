import type { JSX } from '@solidjs/web';
import {
  type CustomAcpHarness,
  type HarnessRosterEntry,
  type ProviderRecord,
  providerBindingsOf,
} from '@usagii/shared';
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  onCleanup,
  Show,
} from 'solid-js';
import { Button, Input } from '../components/primitives';
import { Switch } from '../components/primitives/Switch';
import { usePrimitiveTranslate } from '../components/primitives/shared';
import type { SupportedLocale } from '../i18n/types';
import type { ChatSession } from '../lib/chat-session';
import { HarnessLogo } from '../lib/HarnessLogo';
import { getHarnessCliCommands } from '../lib/harness-icon-catalog';
import { harnessTabs, orderHarnessTabs } from '../lib/model-catalog';
import type { ProviderSession } from '../lib/provider-session';
import { PropertyGroup } from '../primitives/form';
import { ChevronDown, Download, GripVertical, RefreshCw } from '../primitives/icon';
import { Collapse, createFlipList, motionAnimate } from '../primitives/motion';
import { useIndexHeaderSearch } from '../primitives/tabs';
import { ProviderLogo } from './ProvidersPanel';

export interface HarnessesPanelProps {
  readonly session: ProviderSession;
  readonly chat: ChatSession;
  readonly locale?: SupportedLocale;
  readonly onOpenProvider?: (providerId: string) => void;
  readonly onRunCommand?: (command: string) => void;
  readonly onAddCustomHarness?: (harness: CustomAcpHarness) => Promise<void>;
}

interface UnifiedHarnessRow {
  readonly id: string;
  readonly pickerId: string;
  readonly displayName: string;
  readonly installed: boolean;
  readonly command: string;
  readonly args: string;
  readonly version: string;
  readonly authKind: 'official' | 'endpoint';
  readonly statusKind: 'ready' | 'sign_in' | 'not_installed' | 'blocked';
  readonly bindingId: string;
}

const HARNESS_INITIAL_VISIBLE = 10;
const HARNESS_LOAD_BATCH = 5;

function isEntryInstalled(entry: HarnessRosterEntry): boolean {
  if (entry.manifest.certification.blocker === 'binary_not_found') return false;
  return (
    entry.manifest.certification.state === 'available' ||
    Boolean(entry.binaryPath) ||
    Boolean(entry.manifest.certification.verifiedVersion)
  );
}

function statusKindFor(entry: HarnessRosterEntry): UnifiedHarnessRow['statusKind'] {
  if (entry.manifest.certification.state === 'available') return 'ready';
  const blocker = entry.manifest.certification.blocker;
  if (blocker === 'auth_required') return 'sign_in';
  if (blocker === 'binary_not_found' || !isEntryInstalled(entry)) return 'not_installed';
  return 'blocked';
}

/**
 * Harnesses settings: split into Installed (with drag-handle FLIP reordering and picker switches)
 * and Not Installed (muted rows with Install button next to a disabled switch), plus compact
 * recessed metadata details on expand.
 */
export function HarnessesPanel(props: HarnessesPanelProps): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);
  const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set());
  const [query, setQuery] = createSignal('');
  const [notInstalledVisible, setNotInstalledVisible] = createSignal(HARNESS_INITIAL_VISIBLE);
  const [notInstalledSentinelEl, setNotInstalledSentinelEl] = createSignal<HTMLDivElement | null>(
    null,
  );
  const setHeaderSearch = useIndexHeaderSearch();
  createEffect(
    () => ({ label: t('providers.cli.search') }),
    ({ label }) => {
      setHeaderSearch?.({
        label,
        placeholder: label,
        value: query,
        onInput: setQuery,
      });
    },
  );
  onCleanup(() => setHeaderSearch?.(null));
  const [draggingId, setDraggingId] = createSignal<string | null>(null);
  const [dragOffsetY, setDragOffsetY] = createSignal(0);
  const flipListRef = createFlipList({ spring: 'soft', exitGhosts: false });
  let installedListEl: HTMLOListElement | undefined;
  let dragLastY = 0;
  let cleanupDragListeners: (() => void) | null = null;

  const endWindowDrag = (animateSettle = false): void => {
    const activeId = draggingId();
    const lastDy = dragOffsetY();
    cleanupDragListeners?.();
    cleanupDragListeners = null;
    setDraggingId(null);
    setDragOffsetY(0);
    if (animateSettle && activeId && installedListEl && Math.abs(lastDy) > 1) {
      const settledEl = installedListEl.querySelector<HTMLElement>(
        `[data-harness-row-id="${activeId}"]`,
      );
      if (settledEl) {
        motionAnimate(
          settledEl,
          { transform: [`translateY(${Math.round(lastDy)}px)`, 'translateY(0px)'] },
          { spring: 'snappy' },
        );
      }
    }
  };

  onCleanup(() => {
    cleanupDragListeners?.();
    cleanupDragListeners = null;
  });

  const startWindowDrag = (rowId: string, pickerId: string, startY: number): void => {
    endWindowDrag();
    dragLastY = startY;
    setDraggingId(rowId);
    setDragOffsetY(0);

    const onMove = (event: PointerEvent): void => {
      if (draggingId() !== rowId || !installedListEl) return;
      setDragOffsetY(event.clientY - dragLastY);
      const listTop = installedListEl.getBoundingClientRect().top;
      const pointerInListY = event.clientY - listTop;
      const items = Array.from(
        installedListEl.querySelectorAll<HTMLElement>(':scope > .ura-harness-item'),
      );
      const ids = installedRowIds();
      const srcIdx = ids.indexOf(rowId);
      if (srcIdx < 0) return;

      for (const itemEl of items) {
        const targetId = itemEl.dataset.harnessRowId;
        if (!targetId || targetId === rowId) continue;
        const dstIdx = ids.indexOf(targetId);
        if (dstIdx < 0) continue;
        const midY = itemEl.offsetTop + itemEl.offsetHeight / 2;
        if (
          (srcIdx < dstIdx && pointerInListY > midY) ||
          (srcIdx > dstIdx && pointerInListY < midY)
        ) {
          const srcEl = installedListEl.querySelector<HTMLElement>(
            `[data-harness-row-id="${rowId}"]`,
          );
          const beforeTop = srcEl?.offsetTop;
          reorderTo(pickerId, targetId);
          const afterTop = installedListEl.querySelector<HTMLElement>(
            `[data-harness-row-id="${rowId}"]`,
          )?.offsetTop;
          if (beforeTop !== undefined && afterTop !== undefined) {
            dragLastY += afterTop - beforeTop;
            setDragOffsetY(event.clientY - dragLastY);
          }
          break;
        }
      }
    };

    const onUp = (): void => {
      endWindowDrag(true);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('blur', onUp);
    cleanupDragListeners = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('blur', onUp);
    };
  };

  const pickerState = () => props.chat.harnessPicker();

  const unifiedRows = createMemo((): readonly UnifiedHarnessRow[] => {
    const rosterById = new Map(
      props.session.harnesses().map((entry) => [entry.manifest.harnessId, entry]),
    );
    const known = new Map(
      props.session.harnesses().map(({ manifest }) => [
        manifest.harnessId,
        {
          harnessId: manifest.harnessId,
          displayName: manifest.displayName,
          availability: manifest.certification.state,
        },
      ]),
    );
    for (const h of props.chat.harnesses()) known.set(h.harnessId, h);

    const tabs = harnessTabs([...known.values()]);
    const ordered = orderHarnessTabs(tabs, pickerState().order);

    const rows: UnifiedHarnessRow[] = [];
    const included = new Set<string>();

    const toRow = (id: string, entry: HarnessRosterEntry): UnifiedHarnessRow => ({
      id,
      pickerId: id,
      displayName: entry.manifest.displayName,
      installed: isEntryInstalled(entry),
      command: entry.binaryPath ?? entry.manifest.executableCandidates.win32[0] ?? '—',
      args: entry.manifest.acpArgs.join(' ') || '—',
      version: entry.manifest.certification.verifiedVersion ?? '—',
      authKind:
        entry.manifest.customEndpoint && !entry.manifest.models?.length ? 'endpoint' : 'official',
      statusKind: statusKindFor(entry),
      bindingId: id,
    });

    for (const tab of ordered) {
      if (tab.id === 'fake') continue;
      const entry = rosterById.get(tab.id);
      if (entry) {
        included.add(tab.id);
        rows.push(toRow(tab.id, entry));
      }
    }

    for (const entry of props.session.harnesses()) {
      const id = entry.manifest.harnessId;
      if (included.has(id)) continue;
      rows.push(toRow(id, entry));
    }

    return rows;
  });

  const visibleRows = createMemo(() => {
    const text = query().trim().toLowerCase();
    if (!text) return unifiedRows();
    return unifiedRows().filter(
      (row) => row.displayName.toLowerCase().includes(text) || row.id.toLowerCase().includes(text),
    );
  });

  const rowMap = createMemo(() => new Map(visibleRows().map((row) => [row.id, row])));
  const installedRowIds = createMemo(() =>
    visibleRows()
      .filter((row) => row.installed)
      .map((row) => row.id),
  );
  const notInstalledRowIds = createMemo(() =>
    visibleRows()
      .filter((row) => !row.installed)
      .map((row) => row.id),
  );

  const setRowOpen = (id: string, open: boolean): void => {
    setExpanded((current) => {
      const next = new Set(current);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const assignedProviders = (bindingId: string): readonly ProviderRecord[] =>
    props.session
      .providers()
      .filter((provider) => provider.enabled && providerBindingsOf(provider).includes(bindingId));

  const probe = async (): Promise<void> => {
    await props.session.probeHarnesses();
    await props.chat.refreshHarnesses();
  };

  function updateVisibility(pickerId: string, shown: boolean): void {
    const current = pickerState();
    const hidden = new Set(current.hidden);
    if (shown) hidden.delete(pickerId);
    else hidden.add(pickerId);
    props.chat.setHarnessPicker({ ...current, hidden: [...hidden] });
  }

  function reorderTo(sourceId: string, targetId: string): void {
    if (sourceId === targetId) return;
    const order = [...installedRowIds(), ...notInstalledRowIds()];
    const fromIdx = order.indexOf(sourceId);
    const toIdx = order.indexOf(targetId);
    if (fromIdx < 0 || toIdx < 0) return;
    const [moved] = order.splice(fromIdx, 1);
    if (!moved) return;
    order.splice(toIdx, 0, moved);
    const current = pickerState();
    const extras = current.order.filter((saved) => !order.includes(saved));
    props.chat.setHarnessPicker({ ...current, order: [...order, ...extras] });
  }

  function moveBy(pickerId: string, direction: -1 | 1): void {
    const order = installedRowIds();
    const index = order.indexOf(pickerId);
    const target = order[index + direction];
    if (index < 0 || target === undefined) return;
    reorderTo(pickerId, target);
  }

  const renderHarnessItem = (rowId: string, draggable: boolean): JSX.Element => {
    const row = () => rowMap().get(rowId) as UnifiedHarnessRow;
    const open = (): boolean => expanded().has(rowId);
    const panelId = createUniqueId();
    const shown = () => row().installed && !pickerState().hidden.includes(row().pickerId);
    const cli = () => getHarnessCliCommands(rowId);
    const providers = () => assignedProviders(row().bindingId);
    const canDrag = () => draggable && !query().trim();
    const isDragging = () => draggingId() === rowId;

    return (
      <li
        class="ura-harness-item"
        data-flip-item={draggable && !isDragging() ? '' : undefined}
        data-harness-row-id={rowId}
        data-installed={row().installed ? 'true' : 'false'}
        data-dragging={isDragging() ? 'true' : undefined}
        style={isDragging() ? { transform: `translateY(${dragOffsetY()}px)` } : undefined}
      >
        <div class="ura-harness-card" data-installed={row().installed ? 'true' : 'false'}>
          <div class="ura-harness-row-head">
            <Show when={canDrag()}>
              <button
                type="button"
                class="ura-harness-drag-handle"
                aria-label={t('harnesses.action.reorder', {
                  harness: row().displayName,
                })}
                title={t('harnesses.action.reorder', {
                  harness: row().displayName,
                })}
                onPointerDown={(event) => {
                  if (!canDrag() || event.button !== 0) return;
                  event.preventDefault();
                  startWindowDrag(rowId, row().pickerId, event.clientY);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowUp') {
                    event.preventDefault();
                    moveBy(row().pickerId, -1);
                  } else if (event.key === 'ArrowDown') {
                    event.preventDefault();
                    moveBy(row().pickerId, 1);
                  }
                }}
              >
                <GripVertical class="stroke-icon w-4 h-4" aria-hidden="true" />
              </button>
            </Show>

            <button
              type="button"
              aria-expanded={open() ? 'true' : 'false'}
              aria-controls={panelId}
              onClick={() => setRowOpen(rowId, !open())}
              class="ura-harness-row-trigger"
            >
              <HarnessLogo harnessId={rowId} />
              <span class="ura-harness-row-name">{row().displayName}</span>
              <Show when={row().installed && row().statusKind === 'sign_in'}>
                <span class="ura-harness-status-pill" data-status="sign_in">
                  {t('harnesses.state.signIn')}
                </span>
              </Show>
              <Show when={row().installed && row().statusKind === 'blocked'}>
                <span class="ura-harness-status-pill" data-status="blocked">
                  {t('harnesses.roster.stateBlocked')}
                </span>
              </Show>
              <ChevronDown
                class="ura-harness-chevron stroke-icon w-3 h-3"
                data-open={open() ? 'true' : undefined}
                aria-hidden="true"
              />
            </button>

            <div class="ura-harness-row-controls">
              <Show
                when={
                  row().installed &&
                  row().statusKind === 'sign_in' &&
                  cli().connect &&
                  props.onRunCommand
                }
              >
                <Button
                  variant="primary"
                  size="xs"
                  onClick={() => {
                    const cmd = cli().connect;
                    if (cmd) props.onRunCommand?.(cmd);
                  }}
                >
                  {t('harnesses.action.connect')}
                </Button>
              </Show>
              <Show when={!row().installed && cli().install && props.onRunCommand}>
                <Button
                  variant="secondary"
                  size="xs"
                  onClick={() => {
                    const cmd = cli().install;
                    if (cmd) props.onRunCommand?.(cmd);
                  }}
                >
                  <Download class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
                  <span>{t('harnesses.action.install')}</span>
                </Button>
              </Show>
              <Switch
                ariaLabel={t('providers.harnessPicker.show', {
                  harness: row().displayName,
                })}
                checked={shown()}
                disabled={!row().installed}
                locale={props.locale}
                onChange={(next) => {
                  if (!row().installed) return;
                  updateVisibility(row().pickerId, next);
                }}
              />
            </div>
          </div>

          <Collapse id={panelId} open={open()} lazy class="ura-divider-t">
            <div class="ura-harness-detail">
              <div class="ura-harness-meta-well">
                <div class="ura-harness-kv">
                  <span class="ura-harness-kv-label">{t('harnesses.field.command')}</span>
                  <span class="ura-harness-kv-val" title={row().command}>
                    {row().command}
                  </span>
                </div>
                <div class="ura-harness-kv">
                  <span class="ura-harness-kv-label">{t('harnesses.field.args')}</span>
                  <span class="ura-harness-kv-val" title={row().args}>
                    {row().args}
                  </span>
                </div>
                <div class="ura-harness-kv">
                  <span class="ura-harness-kv-label">{t('harnesses.field.version')}</span>
                  <span
                    class="ura-harness-kv-val"
                    data-muted={row().version === '—' ? 'true' : undefined}
                  >
                    {row().version}
                  </span>
                </div>
                <div class="ura-harness-kv">
                  <span class="ura-harness-kv-label">{t('harnesses.field.auth')}</span>
                  <span class="ura-harness-kv-val">
                    {t(
                      row().authKind === 'endpoint'
                        ? 'harnesses.field.authEndpoint'
                        : 'harnesses.field.authOfficial',
                    )}
                  </span>
                </div>
              </div>

              <div class="ura-harness-detail-bar">
                <div class="ura-harness-providers-list">
                  <span class="ura-harness-providers-label">
                    {t('harnesses.roster.providers')}:
                  </span>
                  <Show
                    when={providers().length > 0}
                    fallback={
                      <span class="text-caption text-fg-muted">
                        {t('harnesses.roster.noProviders')}
                      </span>
                    }
                  >
                    <For each={providers()}>
                      {(provider) => (
                        <button
                          type="button"
                          class="ura-harness-provider-pill"
                          onClick={() => props.onOpenProvider?.(provider.providerId)}
                        >
                          <ProviderLogo record={provider} compact />
                          <span>{provider.displayName}</span>
                        </button>
                      )}
                    </For>
                  </Show>
                </div>

                <div class="ura-harness-detail-actions">
                  <Show when={row().installed && cli().connect && props.onRunCommand}>
                    <Button
                      variant="secondary"
                      size="xs"
                      onClick={() => {
                        const cmd = cli().connect;
                        if (cmd) props.onRunCommand?.(cmd);
                      }}
                    >
                      {t('harnesses.action.connect')}
                    </Button>
                  </Show>
                  <Button
                    variant="ghost"
                    size="xs"
                    iconOnly
                    ariaLabel={t('harnesses.action.probe')}
                    title={t('harnesses.action.probe')}
                    disabled={props.session.busy()}
                    onClick={() => void probe()}
                  >
                    <RefreshCw class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
                  </Button>
                </div>
              </div>
            </div>
          </Collapse>
        </div>
      </li>
    );
  };

  const visibleNotInstalledRowIds = createMemo(() => {
    const all = notInstalledRowIds();
    return query().trim().length > 0 ? all : all.slice(0, notInstalledVisible());
  });

  const notInstalledHasMore = () =>
    query().trim().length === 0 && notInstalledVisible() < notInstalledRowIds().length;

  createEffect(
    () => query(),
    () => {
      setNotInstalledVisible(HARNESS_INITIAL_VISIBLE);
    },
  );

  createEffect(
    () => ({
      el: notInstalledSentinelEl(),
      hasMore: notInstalledHasMore(),
      total: notInstalledRowIds().length,
    }),
    ({ el, hasMore, total }) => {
      if (!el || !hasMore || typeof IntersectionObserver === 'undefined') return;
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            setNotInstalledVisible((prev) => Math.min(prev + HARNESS_LOAD_BATCH, total));
          }
        },
        { rootMargin: '120px' },
      );
      observer.observe(el);
      return () => observer.disconnect();
    },
  );

  return (
    <section
      aria-label={t('providers.cli.heading')}
      class="flex flex-col text-fg-primary font-ui"
      data-setting-id="harnesses.roster"
    >
      <Show when={!setHeaderSearch}>
        <div class="ura-harnesses-toolbar" data-setting-id="harnesses.header">
          <div class="ura-providers-search">
            <Input
              label={t('providers.cli.search')}
              hideLabel
              placeholder={t('providers.cli.search')}
              value={query()}
              locale={props.locale}
              onInput={setQuery}
            />
          </div>
        </div>
      </Show>

      <Show
        when={unifiedRows().length > 0}
        fallback={
          <p class="m-0 text-caption text-fg-secondary">
            {props.session.loading() ? '' : t('providers.grid.none')}
          </p>
        }
      >
        <Show
          when={visibleRows().length > 0}
          fallback={<p class="m-0 text-caption text-fg-secondary">{t('providers.grid.empty')}</p>}
        >
          <Show when={installedRowIds().length > 0}>
            <PropertyGroup label={t('harnesses.section.installed')} bare>
              <ol
                ref={(el) => {
                  installedListEl = el;
                  flipListRef(el);
                }}
                aria-label={t('harnesses.section.installed')}
                class="ura-harness-list"
                data-setting-id="harnesses.picker"
              >
                <For each={installedRowIds()}>{(rowId) => renderHarnessItem(rowId, true)}</For>
              </ol>
            </PropertyGroup>
          </Show>

          <Show when={notInstalledRowIds().length > 0}>
            <div class="ura-harnesses-not-installed">
              <PropertyGroup label={t('harnesses.section.notInstalled')} bare>
                <ol
                  aria-label={t('harnesses.section.notInstalled')}
                  class="ura-harness-list"
                  data-setting-id={installedRowIds().length === 0 ? 'harnesses.picker' : undefined}
                >
                  <For each={visibleNotInstalledRowIds()}>
                    {(rowId) => renderHarnessItem(rowId, false)}
                  </For>
                </ol>
                <Show when={notInstalledHasMore()}>
                  <div
                    ref={(el) => {
                      setNotInstalledSentinelEl(el);
                    }}
                    class="ura-model-lazy-sentinel"
                    aria-hidden="true"
                  >
                    <For each={[0, 1]}>
                      {() => (
                        <div class="ura-model-skeleton">
                          <div class="ura-model-skeleton-col">
                            <div class="ura-model-skeleton-bar" style={{ width: '140px' }} />
                            <div class="ura-model-skeleton-bar is-sub" style={{ width: '96px' }} />
                          </div>
                          <div class="ura-model-skeleton-right">
                            <div class="ura-model-skeleton-bar is-pill" style={{ width: '64px' }} />
                            <div class="ura-model-skeleton-bar is-pill" style={{ width: '36px' }} />
                          </div>
                        </div>
                      )}
                    </For>
                  </div>
                </Show>
              </PropertyGroup>
            </div>
          </Show>
        </Show>
      </Show>
    </section>
  );
}
