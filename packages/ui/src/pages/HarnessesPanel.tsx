import type { JSX } from '@solidjs/web';
import {
  type CustomAcpHarness,
  customAcpHarnessSchema,
  type HarnessRosterEntry,
  type ProviderRecord,
  providerBindingsOf,
} from '@usagii/shared';
import { createMemo, createSignal, createUniqueId, For, onCleanup, Show } from 'solid-js';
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
import { ChevronDown, GripVertical, RefreshCw } from '../primitives/icon';
import { Collapse, createFlipList, motionAnimate } from '../primitives/motion';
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
  readonly adapterLabel: string;
  readonly description: string;
  readonly command: string;
  readonly args: string;
  readonly version: string;
  readonly statusKind: 'ready' | 'sign_in' | 'not_installed' | 'blocked';
  readonly bindingId: string;
}

function adapterLabelFor(entry: HarnessRosterEntry): string {
  switch (entry.adapterMode) {
    case 'acp':
      return entry.manifest.acpArgs.includes('--stdio') ? 'ACP stdio' : 'Native ACP';
    case 'rpc':
      return 'RPC';
    case 'structured_cli':
      return 'Official CLI';
    default:
      return 'PTY';
  }
}

function statusKindFor(entry: HarnessRosterEntry): UnifiedHarnessRow['statusKind'] {
  if (entry.manifest.certification.state === 'available') return 'ready';
  const blocker = entry.manifest.certification.blocker;
  if (blocker === 'auth_required') return 'sign_in';
  if (blocker === 'binary_not_found') return 'not_installed';
  return 'blocked';
}

/**
 * Unified Harnesses settings: single list of official CLI and custom ACP harnesses with drag-handle
 * FLIP reordering, picker visibility switches, pure-color logos, terminal-launched Connect/Install
 * commands, and smoothly animated compact expanded panels.
 */
export function HarnessesPanel(props: HarnessesPanelProps): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);
  const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set());
  const [query, setQuery] = createSignal('');
  const [addingCustom, setAddingCustom] = createSignal(false);
  const [customId, setCustomId] = createSignal('');
  const [customName, setCustomName] = createSignal('');
  const [customCmd, setCustomCmd] = createSignal('');
  const [customArgs, setCustomArgs] = createSignal('--stdio');
  const [customError, setCustomError] = createSignal<string>();
  const [customBusy, setCustomBusy] = createSignal(false);
  const [draggingId, setDraggingId] = createSignal<string | null>(null);
  const [dragOffsetY, setDragOffsetY] = createSignal(0);
  const flipListRef = createFlipList({ spring: 'soft', exitGhosts: false });
  let listEl: HTMLOListElement | undefined;
  let dragLastY = 0;
  let cleanupDragListeners: (() => void) | null = null;

  const endWindowDrag = (animateSettle = false): void => {
    const activeId = draggingId();
    const lastDy = dragOffsetY();
    cleanupDragListeners?.();
    cleanupDragListeners = null;
    setDraggingId(null);
    setDragOffsetY(0);
    if (animateSettle && activeId && listEl && Math.abs(lastDy) > 1) {
      const settledEl = listEl.querySelector<HTMLElement>(`[data-harness-row-id="${activeId}"]`);
      if (settledEl) {
        motionAnimate(
          settledEl,
          { transform: [`translateY(${Math.round(lastDy)}px)`, 'translateY(0px)'] },
          { spring: 'snappy' },
        );
      }
    }
  };
  // On disposal only detach the window listeners; the drag signals die with the component.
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
      if (draggingId() !== rowId || !listEl) return;
      setDragOffsetY(event.clientY - dragLastY);
      const listTop = listEl.getBoundingClientRect().top;
      const pointerInListY = event.clientY - listTop;
      const items = Array.from(listEl.querySelectorAll<HTMLElement>(':scope > .ura-harness-item'));
      const ids = visibleRowIds();
      const srcIdx = ids.indexOf(rowId);
      if (srcIdx < 0) return;

      for (const itemEl of items) {
        const targetId = itemEl.dataset.harnessRowId;
        if (!targetId || targetId === rowId) continue;
        const dstIdx = ids.indexOf(targetId);
        if (dstIdx < 0) continue;
        // Use transform-free layout geometry so mid-FLIP neighbors never cause swap oscillation.
        const midY = itemEl.offsetTop + itemEl.offsetHeight / 2;
        if (
          (srcIdx < dstIdx && pointerInListY > midY) ||
          (srcIdx > dstIdx && pointerInListY < midY)
        ) {
          const srcEl = listEl.querySelector<HTMLElement>(`[data-harness-row-id="${rowId}"]`);
          const beforeTop = srcEl?.offsetTop;
          reorderTo(pickerId, targetId);
          const afterTop = listEl.querySelector<HTMLElement>(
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

    for (const tab of ordered) {
      if (tab.id === 'fake') continue;
      const entry = rosterById.get(tab.id);
      if (entry) {
        included.add(tab.id);
        rows.push({
          id: tab.id,
          pickerId: tab.id,
          displayName: entry.manifest.displayName,
          adapterLabel: adapterLabelFor(entry),
          description: entry.subscriptionLabel,
          command: entry.binaryPath ?? entry.manifest.executableCandidates.win32[0] ?? '—',
          args: entry.manifest.acpArgs.join(' ') || '—',
          version: entry.manifest.certification.verifiedVersion ?? '—',
          statusKind: statusKindFor(entry),
          bindingId: tab.id,
        });
      }
    }

    for (const entry of props.session.harnesses()) {
      const id = entry.manifest.harnessId;
      if (included.has(id)) continue;
      rows.push({
        id,
        pickerId: id,
        displayName: entry.manifest.displayName,
        adapterLabel: adapterLabelFor(entry),
        description: entry.subscriptionLabel,
        command: entry.binaryPath ?? entry.manifest.executableCandidates.win32[0] ?? '—',
        args: entry.manifest.acpArgs.join(' ') || '—',
        version: entry.manifest.certification.verifiedVersion ?? '—',
        statusKind: statusKindFor(entry),
        bindingId: id,
      });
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

  const visibleRowMap = createMemo(() => new Map(visibleRows().map((row) => [row.id, row])));
  const visibleRowIds = createMemo(() => visibleRows().map((row) => row.id));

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
    const order = unifiedRows().map((r) => r.pickerId);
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
    const order = unifiedRows().map((r) => r.pickerId);
    const index = order.indexOf(pickerId);
    const target = order[index + direction];
    if (index < 0 || target === undefined) return;
    reorderTo(pickerId, target);
  }

  async function submitCustomHarness(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (!props.onAddCustomHarness || customBusy()) return;
    const rawSlug = customId()
      .trim()
      .toLowerCase()
      .replace(/^custom:/, '')
      .replace(/[^a-z0-9-]+/g, '-');
    const args = customArgs()
      .trim()
      .split(/\s+/)
      .filter((part) => part.length > 0);
    const parsed = customAcpHarnessSchema.safeParse({
      harnessId: `custom:${rawSlug}`,
      displayName: customName().trim(),
      command: customCmd().trim(),
      args,
      envAllowlist: [],
    });
    if (!parsed.success) {
      setCustomError(parsed.error.issues[0]?.message ?? t('providers.endpoint.failed'));
      return;
    }
    setCustomError(undefined);
    setCustomBusy(true);
    try {
      await props.onAddCustomHarness(parsed.data);
      setCustomId('');
      setCustomName('');
      setCustomCmd('');
      setCustomArgs('--stdio');
      setAddingCustom(false);
    } catch {
      setCustomError(t('providers.endpoint.failed'));
    } finally {
      setCustomBusy(false);
    }
  }

  const statusLabel = (kind: UnifiedHarnessRow['statusKind']): string => {
    switch (kind) {
      case 'ready':
        return t('harnesses.state.ready');
      case 'sign_in':
        return t('harnesses.state.signIn');
      case 'not_installed':
        return t('harnesses.state.notInstalled');
      default:
        return t('harnesses.roster.stateBlocked');
    }
  };

  return (
    <section
      aria-label={t('providers.cli.heading')}
      class="flex flex-col text-fg-primary font-ui"
      data-setting-id="harnesses.roster"
    >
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
        <span class="contents" data-setting-id="harnesses.reprobe">
          <Button
            variant="secondary"
            size="sm"
            disabled={props.session.busy()}
            onClick={() => void probe()}
          >
            <RefreshCw class="stroke-icon w-3 h-3" aria-hidden="true" />
            {t('harnesses.action.scan')}
          </Button>
        </span>
        <Show when={props.onAddCustomHarness}>
          <Button
            variant={addingCustom() ? 'secondary' : 'primary'}
            size="sm"
            disabled={customBusy()}
            onClick={() => {
              setCustomError(undefined);
              setAddingCustom((prev) => !prev);
            }}
          >
            {addingCustom() ? t('providers.endpoint.cancel') : t('harnesses.action.addCustom')}
          </Button>
        </Show>
      </div>

      <Collapse open={addingCustom()}>
        <div class="mb-4">
          <PropertyGroup label={t('harnesses.custom.title')} inset>
            <form class="flex flex-col gap-3" onSubmit={(e) => void submitCustomHarness(e)}>
              <div class="ura-harness-custom-grid">
                <Input
                  label={t('harnesses.custom.id')}
                  placeholder="my-agent"
                  value={customId()}
                  disabled={customBusy()}
                  onInput={setCustomId}
                />
                <Input
                  label={t('harnesses.custom.name')}
                  placeholder="My ACP Agent"
                  value={customName()}
                  disabled={customBusy()}
                  onInput={setCustomName}
                />
                <Input
                  label={t('harnesses.custom.command')}
                  placeholder="my-agent-acp"
                  value={customCmd()}
                  disabled={customBusy()}
                  onInput={setCustomCmd}
                />
                <Input
                  label={t('harnesses.custom.args')}
                  placeholder="--stdio"
                  value={customArgs()}
                  disabled={customBusy()}
                  onInput={setCustomArgs}
                />
              </div>
              <div class="flex items-center justify-between gap-2">
                <Show when={customError()} fallback={<span />}>
                  {(err) => (
                    <p role="alert" class="m-0 text-caption text-safety-error-fg">
                      {err()}
                    </p>
                  )}
                </Show>
                <Button type="submit" variant="primary" size="sm" disabled={customBusy()}>
                  {t('providers.endpoint.save')}
                </Button>
              </div>
            </form>
          </PropertyGroup>
        </div>
      </Collapse>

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
          <ol
            ref={(el) => {
              listEl = el;
              flipListRef(el);
            }}
            aria-label={t('providers.cli.heading')}
            class="ura-harness-list"
            data-setting-id="harnesses.picker"
          >
            <For each={visibleRowIds()}>
              {(rowId) => {
                const row = () => visibleRowMap().get(rowId) as UnifiedHarnessRow;
                const open = (): boolean => expanded().has(rowId);
                const panelId = createUniqueId();
                const shown = () => !pickerState().hidden.includes(row().pickerId);
                const cli = () => getHarnessCliCommands(rowId);
                const providers = () => assignedProviders(row().bindingId);
                const canDrag = () => !query().trim();
                const isDragging = () => draggingId() === rowId;

                return (
                  <li
                    class="ura-harness-item"
                    data-flip-item={isDragging() ? undefined : ''}
                    data-harness-row-id={rowId}
                    data-dragging={isDragging() ? 'true' : undefined}
                    style={
                      isDragging() ? { transform: `translateY(${dragOffsetY()}px)` } : undefined
                    }
                  >
                    <div class="ura-harness-card">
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
                          <span class="ura-harness-pill">{row().adapterLabel}</span>
                          <span class="ura-harness-status-pill" data-status={row().statusKind}>
                            {statusLabel(row().statusKind)}
                          </span>
                          <ChevronDown
                            class="ura-harness-chevron stroke-icon w-3 h-3"
                            data-open={open() ? 'true' : undefined}
                            aria-hidden="true"
                          />
                        </button>

                        <div class="ura-harness-row-controls">
                          <Show
                            when={
                              row().statusKind === 'sign_in' && cli().connect && props.onRunCommand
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
                          <Show
                            when={
                              row().statusKind === 'not_installed' &&
                              cli().install &&
                              props.onRunCommand
                            }
                          >
                            <Button
                              variant="secondary"
                              size="xs"
                              onClick={() => {
                                const cmd = cli().install;
                                if (cmd) props.onRunCommand?.(cmd);
                              }}
                            >
                              {t('harnesses.action.install')}
                            </Button>
                          </Show>
                          <Switch
                            ariaLabel={t('providers.harnessPicker.show', {
                              harness: row().displayName,
                            })}
                            checked={shown()}
                            locale={props.locale}
                            onChange={(next) => updateVisibility(row().pickerId, next)}
                          />
                        </div>
                      </div>

                      <Collapse id={panelId} open={open()} class="ura-divider-t">
                        <div class="ura-harness-detail">
                          <p class="ura-harness-detail-desc">{row().description}</p>
                          <div class="ura-harness-detail-fields">
                            <div class="ura-harness-field">
                              <span class="ura-harness-field-label">
                                {t('harnesses.field.command')}
                              </span>
                              <span class="ura-harness-field-value">{row().command}</span>
                            </div>
                            <div class="ura-harness-field">
                              <span class="ura-harness-field-label">
                                {t('harnesses.field.args')}
                              </span>
                              <span class="ura-harness-field-value">{row().args}</span>
                            </div>
                            <div class="ura-harness-field">
                              <span class="ura-harness-field-label">
                                {t('harnesses.field.version')}
                              </span>
                              <span class="ura-harness-field-value">{row().version}</span>
                            </div>
                          </div>
                          <div class="ura-harness-detail-footer">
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
                            <Show
                              when={
                                row().statusKind === 'not_installed' &&
                                cli().install &&
                                props.onRunCommand
                              }
                            >
                              <Button
                                variant="secondary"
                                size="xs"
                                onClick={() => {
                                  const cmd = cli().install;
                                  if (cmd) props.onRunCommand?.(cmd);
                                }}
                              >
                                {t('harnesses.action.install')}
                              </Button>
                            </Show>
                            <Show
                              when={
                                row().statusKind !== 'not_installed' &&
                                cli().connect &&
                                props.onRunCommand
                              }
                            >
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
                              variant="secondary"
                              size="xs"
                              disabled={props.session.busy()}
                              onClick={() => void probe()}
                            >
                              {t('harnesses.action.probe')}
                            </Button>
                          </div>
                        </div>
                      </Collapse>
                    </div>
                  </li>
                );
              }}
            </For>
          </ol>
        </Show>
      </Show>
    </section>
  );
}
