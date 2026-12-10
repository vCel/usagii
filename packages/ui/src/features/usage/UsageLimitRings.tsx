import type { JSX } from '@solidjs/web';
import { type Accessor, createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import { Button } from '../../components/primitives/Button';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import {
  getProviderIcon,
  providerColorIconUrl,
  providerIconTint,
  providerIconUrl,
} from '../../lib/provider-icon-catalog';
import { UnstyledButton } from '../../primitives/controls/UnstyledButton';
import {
  isUsageMeterOverflowActive,
  UsageMeter,
  UsageMeterBar,
  UsageMeterIcon,
  UsageMeterSparkbar,
  usageMeterTone,
} from '../../primitives/display/UsageMeter';
import { Sparkles } from '../../primitives/icon';
import { GlassPopover } from '../../primitives/overlay/GlassPopover';
import type { ProviderUsageMeterEntry, UsageMeterWindowSpec } from '../../registries';

export type { ProviderUsageMeterEntry, UsageMeterWindowSpec };

export interface UsageLimitRingsProps {
  /**
   * Meters to show, already ordered and filtered (see `resolveRailUsageMeters`). Real data only: with
   * none, the tracker renders nothing at all.
   */
  readonly meters?: Accessor<readonly ProviderUsageMeterEntry[]>;
  /** Opens Settings › Usage; shown as "Customize meters…" in the meter popover when provided. */
  readonly onCustomize?: () => void;
}

const HOVER_CLOSE_DELAY_MS = 120;
const NO_METERS: readonly ProviderUsageMeterEntry[] = [];

function clampDisplayPct(pct: number): number {
  if (!Number.isFinite(pct)) return 0;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

function resolveProviderMarkSpec(
  providerId: string,
): { readonly src: string; readonly mode: 'image' | 'mask'; readonly tint?: string } | null {
  const entry = getProviderIcon(providerId);
  if (!entry) return null;
  try {
    const colorSrc = providerColorIconUrl(entry);
    if (colorSrc) {
      return { src: colorSrc, mode: 'image' };
    }
    return { src: providerIconUrl(entry), mode: 'mask', tint: providerIconTint(entry) };
  } catch {
    return null;
  }
}

/**
 * Lower-left rail usage limit meters with dead-center provider marks,
 * hover-only trigger framing, and a floating GlassPopover breakdown card.
 * Renders nothing when `meters` is empty (no fabricated defaults). Local cache savings are not shown
 * here; they live in Settings › Usage, apart from provider quota.
 */
export function UsageLimitRings(props: UsageLimitRingsProps): JSX.Element {
  const t = usePrimitiveTranslate();
  // Keep `selectedId` retained while `popoverOpen` is false so GlassPopover's
  // exit-bloom animation keeps its content and anchor instead of collapsing to an empty dot.
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
  const [popoverOpen, setPopoverOpen] = createSignal(false);
  const [pinned, setPinned] = createSignal(false);
  const triggerRefs = new Map<string, HTMLButtonElement>();
  let closeTimer: ReturnType<typeof setTimeout> | undefined;

  const cancelPendingClose = (): void => {
    if (closeTimer !== undefined) {
      clearTimeout(closeTimer);
      closeTimer = undefined;
    }
  };

  const openFor = (id: string): void => {
    setSelectedId(id);
    setPopoverOpen(true);
  };

  const closeNow = (): void => {
    cancelPendingClose();
    setPinned(false);
    setPopoverOpen(false);
  };

  const scheduleHoverClose = (): void => {
    if (pinned()) return;
    cancelPendingClose();
    closeTimer = setTimeout(() => {
      closeTimer = undefined;
      if (!pinned()) {
        setPopoverOpen(false);
      }
    }, HOVER_CLOSE_DELAY_MS);
  };

  onCleanup(() => {
    cancelPendingClose();
  });

  const entries = createMemo<readonly ProviderUsageMeterEntry[]>(() =>
    props.meters ? props.meters() : NO_METERS,
  );

  const activeEntry = createMemo<ProviderUsageMeterEntry | undefined>(() => {
    const id = selectedId();
    if (!id) return undefined;
    return entries().find((entry) => entry.id === id);
  });

  const activeAnchorEl = (): HTMLElement | undefined => {
    const id = selectedId();
    return id ? triggerRefs.get(id) : undefined;
  };

  const activeOverflow = createMemo<boolean>(() => {
    const entry = activeEntry();
    if (!entry) return false;
    return isUsageMeterOverflowActive({
      billing: entry.billing,
      shortPctLeft: entry.shortLimit?.pctLeft ?? null,
      weeklyPctLeft: entry.weeklyLimit?.pctLeft,
      creditPctLeft:
        entry.billing === 'credit'
          ? (entry.creditBalance?.pctLeft ?? entry.weeklyLimit?.pctLeft)
          : undefined,
      monthlyPctLeft: entry.monthlyLimit?.pctLeft ?? null,
      overflowEnabled: entry.overflowEnabled,
    });
  });

  const activePrimaryLimit = createMemo<UsageMeterWindowSpec | undefined>(() => {
    const entry = activeEntry();
    if (!entry) return undefined;
    return entry.billing === 'credit'
      ? (entry.creditBalance ?? entry.weeklyLimit)
      : entry.weeklyLimit;
  });

  const activeKindLabel = createMemo<string>(() => {
    const entry = activeEntry();
    if (!entry) return '';
    if (entry.billing === 'unbounded') return t('shell.usage.apiSpend');
    if (activeOverflow()) return t('shell.usage.overflowActive');
    if (entry.billing === 'credit') return t('shell.usage.prepaidCredit');
    return t('shell.usage.subscription');
  });

  const renderProviderMark = (providerId: string, placement: 'meter' | 'well'): JSX.Element => {
    const spec = resolveProviderMarkSpec(providerId);
    if (spec) {
      return (
        <UsageMeterIcon src={spec.src} mode={spec.mode} tint={spec.tint} placement={placement} />
      );
    }
    return <Sparkles class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />;
  };

  const renderMeterRow = (label: string, row: UsageMeterWindowSpec): JSX.Element => {
    const pct = clampDisplayPct(row.pctLeft);
    const tone = usageMeterTone(pct);
    return (
      <div class="flex flex-col gap-1">
        <div class="ura-usage-row-head">
          <span class="text-caption font-label text-fg-secondary truncate">{label}</span>
          <span class="text-caption font-code text-fg-muted">{row.resetLabel}</span>
          <span class="ura-usage-row-pct text-caption font-code font-heading" data-tone={tone}>
            {`${pct}%`}
          </span>
        </div>
        <UsageMeterBar pctLeft={pct} tone={tone} />
      </div>
    );
  };

  return (
    <Show when={entries().length > 0}>
      <fieldset
        aria-label={t('shell.usage.title')}
        class="m-0 p-0 border-0 relative flex flex-col items-center gap-1"
      >
        <For each={entries()}>
          {(entry) => {
            const isOpen = () => popoverOpen() && selectedId() === entry.id;
            // Drop the trigger ref when this meter unregisters so the map never holds detached nodes.
            onCleanup(() => triggerRefs.delete(entry.id));
            const ariaLabel = () =>
              entry.triggerAriaLabel ?? t('shell.usage.triggerProvider', { provider: entry.label });
            return (
              <UnstyledButton
                ref={(el) => {
                  triggerRefs.set(entry.id, el);
                }}
                type="button"
                aria-label={ariaLabel()}
                aria-expanded={isOpen() ? 'true' : 'false'}
                aria-haspopup="dialog"
                variant="ghost-tile-trigger"
                onPointerEnter={() => {
                  cancelPendingClose();
                  if (!pinned()) {
                    openFor(entry.id);
                  }
                }}
                onPointerLeave={scheduleHoverClose}
                onFocus={() => {
                  cancelPendingClose();
                  openFor(entry.id);
                }}
                onClick={() => {
                  cancelPendingClose();
                  if (pinned() && popoverOpen() && selectedId() === entry.id) {
                    setPinned(false);
                    setPopoverOpen(false);
                  } else {
                    setPinned(true);
                    openFor(entry.id);
                  }
                }}
              >
                <UsageMeter
                  billing={entry.billing}
                  shortPctLeft={entry.shortLimit?.pctLeft ?? null}
                  weeklyPctLeft={entry.weeklyLimit?.pctLeft}
                  creditPctLeft={
                    entry.billing === 'credit'
                      ? (entry.creditBalance?.pctLeft ?? entry.weeklyLimit?.pctLeft)
                      : undefined
                  }
                  monthlyPctLeft={entry.monthlyLimit?.pctLeft ?? null}
                  overflowEnabled={entry.overflowEnabled}
                  center={renderProviderMark(entry.providerId, 'meter')}
                />
              </UnstyledButton>
            );
          }}
        </For>

        <GlassPopover
          open={popoverOpen() && activeEntry() !== undefined}
          onClose={closeNow}
          role="dialog"
          ariaLabel={t('shell.usage.title')}
          placement="left"
          align="start"
          anchorEl={activeAnchorEl}
          onPointerEnter={cancelPendingClose}
          onPointerLeave={scheduleHoverClose}
        >
          <Show when={activeEntry()}>
            {(entry) => (
              <div class="ura-usage-popover">
                <div class="ura-usage-pop-head">
                  <div class="ura-usage-pop-brand">
                    <span class="ura-usage-pop-well">
                      {renderProviderMark(entry().providerId, 'well')}
                    </span>
                    <span class="text-body font-heading text-fg-primary truncate">
                      {entry().label}
                    </span>
                  </div>
                  <span
                    class="ura-usage-pop-kind"
                    data-overflow={
                      entry().billing === 'unbounded' || activeOverflow() ? 'true' : 'false'
                    }
                  >
                    {activeKindLabel()}
                  </span>
                </div>

                <Show when={entry().billing !== 'unbounded'}>
                  <div class="flex flex-col gap-3">
                    <Show when={entry().shortLimit}>
                      {(shortRow) =>
                        renderMeterRow(shortRow().label ?? t('shell.usage.fiveHour'), shortRow())
                      }
                    </Show>
                    <Show when={activePrimaryLimit()}>
                      {(primaryRow) =>
                        renderMeterRow(
                          primaryRow().label ??
                            (activeEntry()?.billing === 'credit'
                              ? t('shell.usage.credit')
                              : t('shell.usage.weekly')),
                          primaryRow(),
                        )
                      }
                    </Show>
                    <Show when={entry().monthlyLimit}>
                      {(monthlyRow) =>
                        renderMeterRow(monthlyRow().label ?? t('shell.usage.monthly'), monthlyRow())
                      }
                    </Show>
                  </div>
                </Show>

                <Show when={entry().billing !== 'unbounded' && activeOverflow()}>
                  <div class="ura-usage-overflow-banner text-caption">
                    <span>{t('shell.usage.overflowNote')}</span>
                    <Show when={entry().overflowSpend}>
                      {(spend) => (
                        <span class="font-code font-heading text-status-info-fg">{spend()}</span>
                      )}
                    </Show>
                  </div>
                </Show>

                <Show when={entry().billing === 'unbounded'}>
                  <div class="flex flex-col gap-2">
                    <div class="ura-usage-spend-pair">
                      <div class="ura-usage-spend-cell">
                        <span class="text-caption text-fg-muted">
                          {t('shell.usage.sessionSpend')}
                        </span>
                        <span class="text-body font-code font-heading text-fg-primary">
                          {entry().sessionSpend ?? '—'}
                        </span>
                      </div>
                      <div class="ura-usage-spend-cell">
                        <span class="text-caption text-fg-muted">
                          {t('shell.usage.monthSpend')}
                        </span>
                        <span class="text-body font-code font-heading text-fg-primary">
                          {entry().monthSpend ?? '—'}
                        </span>
                      </div>
                    </div>
                    <Show when={entry().sevenDaySpend}>
                      {(series) => (
                        <Show when={series().length > 0}>
                          <div class="flex flex-col gap-1">
                            <span class="text-caption text-fg-muted">
                              {t('shell.usage.sevenDayTrend')}
                            </span>
                            <UsageMeterSparkbar values={series()} tone="info" />
                          </div>
                        </Show>
                      )}
                    </Show>
                  </div>
                </Show>

                <Show when={props.onCustomize}>
                  {(onCustomize) => (
                    <div class="ura-divider-t pt-2 flex items-center">
                      <Button
                        variant="ghost"
                        size="xs"
                        radius="row"
                        onClick={() => {
                          closeNow();
                          onCustomize()();
                        }}
                      >
                        {t('shell.usage.customize')}
                      </Button>
                    </div>
                  )}
                </Show>
              </div>
            )}
          </Show>
        </GlassPopover>
      </fieldset>
    </Show>
  );
}
