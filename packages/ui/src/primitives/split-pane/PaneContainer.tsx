import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import { cn } from '../../lib/cn';
import type { RightPaneKind, RightPaneRegistry } from '../../registries/rightPaneRegistry';
import { ErrorBoundaryCard } from '../controls/ErrorBoundaryCard';
import { motionAnimate } from '../motion/animate';
import {
  createDeferredAfterLayoutMotion,
  flexPresence,
  liveSiblingCount,
} from '../motion/presence';
import { type PaneSpawnEntry, PaneTabBar, type PaneTabItem } from '../tabs/PaneTabBar';

/** Maximum number of opened tabs kept mounted in memory per `<PaneContainer />` LRU cache. */
export const PANE_KEEP_ALIVE_MAX = 4 as const;

/** State of one tab inside a right split column. */
export interface RightPaneTabState {
  readonly id: string;
  readonly kind: RightPaneKind;
  readonly title?: string;
  readonly closable?: boolean;
}

/** State of a single column managed by {@link RightSplitHost}. */
export interface RightPaneColumnState {
  readonly id: string;
  readonly activeTabId: string | null;
  readonly tabs: readonly RightPaneTabState[];
  readonly flexGrow?: number;
}

/** Props for {@link PaneContainer}. */
export interface PaneContainerProps {
  readonly pane: RightPaneColumnState;
  readonly registry: RightPaneRegistry;
  readonly canSplitRight: boolean;
  readonly canSplitBottom?: boolean;
  readonly flexGrow?: number;
  readonly contentInert?: boolean;
  readonly overlay?: boolean;
  readonly expanded?: boolean;
  readonly fused?: boolean;
  readonly seamEdge?: 'left' | 'top';
  readonly dataSplitHeader?: boolean;
  readonly ariaLabel?: string;
  readonly paneClass?: string;
  readonly hideSingleTabKind?: RightPaneKind;
  readonly addLabel?: string;
  readonly splitRightLabel?: string;
  readonly splitBottomLabel?: string;
  readonly closeTabLabel?: string;
  readonly moreLabel?: string;
  readonly closePaneLabel?: string;
  readonly resolveSpawnEntries?: (
    pane: RightPaneColumnState,
    activeTab: RightPaneTabState | undefined,
    defaults: readonly PaneSpawnEntry[],
  ) => readonly PaneSpawnEntry[];
  readonly leading?: (
    pane: RightPaneColumnState,
    activeTab: RightPaneTabState | undefined,
  ) => JSX.Element;
  readonly trailing?: (
    pane: RightPaneColumnState,
    activeTab: RightPaneTabState | undefined,
  ) => JSX.Element;
  readonly onSelectTab: (paneId: string, tabId: string) => void;
  readonly onCloseTab: (paneId: string, tabId: string) => void;
  readonly onClosePane?: (paneId: string) => void;
  readonly onSpawnTab: (paneId: string, kind: RightPaneKind) => void;
  readonly onSplitRight?: (paneId: string) => void;
  readonly onSplitBottom?: (paneId: string) => void;
}

/**
 * @primitive PaneContainer
 * @invariants
 * - Generic single right-pane column shell hosting `<PaneTabBar />` and one registry-resolved view inside `<ErrorBoundaryCard />`.
 * - Zero `features/*` imports; passes `pointer-events-none` during splitter drag so native WebView2 overlays do not capture pointers.
 * - Gates heavy initial pane-body mounting behind post-slide settlement (`ura:layoutmotionend` + 1 rAF via `createDeferredAfterLayoutMotion`), cancelling pending hydration if closed mid-slide.
 * - Maintains an LRU keep-alive cache (`PANE_KEEP_ALIVE_MAX = 4`) of opened tabs, hiding inactive tabs (`hidden` + `visibility: hidden`) and passing `hidden()` so views suspend background work without unmounting.
 * - A split column animates its non-glass layout box's `flex-basis` with the `pane` spring in both directions;
 *   a lone column does not animate itself (its `<RightSplitHost />` animates instead).
 * - Column classes come from one reactive `class` string (no `classList`), so a column that changes position
 *   (seam edge appears/disappears) never loses its `ura-right-pane-col` flex sizing; every docked (non-overlay)
 *   column carries `ura-right-pane-col` with no negative hairline margins. Fused columns are `bg-bg-canvas` with a
 *   `ura-divider-t` / `ura-divider-l` seam edge; unfused columns take `paneClass` (separate cards) or
 *   `bg-bg-canvas ura-divider-l`.
 * - The `<PaneTabBar />` header is always `bg-bg-subtle`; every mounted view receives its column's `paneId`
 *   (`RightPaneComponentProps.paneId`) alongside `tabId`, `kind`, `hidden` and `onClose`.
 * @consumers `<RightSplitHost />`
 */
export function PaneContainer(props: PaneContainerProps): JSX.Element {
  const deferred = createDeferredAfterLayoutMotion();

  const activeTab = createMemo(() => {
    const tabs = props.pane.tabs;
    if (tabs.length === 0) return undefined;
    return tabs.find((tab) => tab.id === props.pane.activeTabId) ?? tabs[0];
  });

  const [aliveTabIds, setAliveTabIds] = createSignal<readonly string[]>([]);
  createEffect(
    () => ({
      ready: deferred.ready(),
      validIds: new Set(props.pane.tabs.map((tab) => tab.id)),
      current: activeTab(),
    }),
    ({ ready, validIds, current }) => {
      setAliveTabIds((prev) => {
        const pruned = prev.filter((id) => validIds.has(id));
        if (!ready || !current) return pruned;
        const withoutCurrent = pruned.filter((id) => id !== current.id);
        const next = [...withoutCurrent, current.id];
        return next.length > PANE_KEEP_ALIVE_MAX
          ? next.slice(next.length - PANE_KEEP_ALIVE_MAX)
          : next;
      });
    },
  );

  const tabItems = createMemo<readonly PaneTabItem[]>(() =>
    props.pane.tabs.map((tab) => {
      const reg = props.registry.get(tab.kind);
      return {
        id: tab.id,
        kind: tab.kind,
        label: tab.title ?? reg?.label ?? tab.kind,
        icon: reg?.icon,
        closable: tab.closable,
      };
    }),
  );

  const spawnEntries = createMemo<readonly PaneSpawnEntry[]>(() => {
    const openKinds = new Set(props.pane.tabs.map((tab) => tab.kind));
    const defaults: readonly PaneSpawnEntry[] = props.registry.list().map((entry) => ({
      kind: entry.kind,
      label: entry.label,
      icon: entry.icon,
      disabled: !entry.allowMultiple && openKinds.has(entry.kind),
    }));
    return props.resolveSpawnEntries
      ? props.resolveSpawnEntries(props.pane, activeTab(), defaults)
      : defaults;
  });

  const isHiddenSingleTab = (): boolean => {
    const current = activeTab();
    return Boolean(
      props.hideSingleTabKind !== undefined &&
        props.pane.tabs.length === 1 &&
        current?.kind === props.hideSingleTabKind,
    );
  };

  const leadingSlot = (): JSX.Element | undefined => props.leading?.(props.pane, activeTab());

  const columnClass = (): string => {
    const overlay = Boolean(props.overlay);
    const fused = Boolean(props.fused);
    const classes = ['min-w-0 min-h-0 flex flex-col overflow-hidden'];
    if (fused) {
      classes.push('bg-bg-canvas');
      if (props.seamEdge === 'top') classes.push('ura-divider-t');
      else if (props.seamEdge === 'left') classes.push('ura-divider-l');
    } else {
      classes.push(props.paneClass ?? 'bg-bg-canvas ura-divider-l');
    }
    if (overlay && !fused) classes.push('absolute inset-0 z-20');
    if (!overlay) classes.push('ura-right-pane-col');
    return classes.join(' ');
  };

  const presence = flexPresence({
    skip: (el) =>
      Boolean(props.overlay) ||
      liveSiblingCount(el, '[data-right-pane-id]') <=
        (el.hasAttribute('data-motion-ghost') ? 0 : 1),
  });

  return (
    <Show when={props.pane.tabs.length > 0}>
      <aside
        ref={presence}
        data-right-pane-id={props.pane.id}
        data-split-tab={activeTab()?.kind}
        aria-label={props.ariaLabel ?? 'Split pane'}
        role={props.overlay ? 'dialog' : undefined}
        style={
          props.overlay
            ? undefined
            : { '--ura-pane-flex': String(props.flexGrow ?? props.pane.flexGrow ?? 1) }
        }
        // One reactive class string (no `classList`): when a pane changes position its seam edge changes, and a
        // rewritten `class` would wipe classes `classList` had added (e.g. `ura-right-pane-col`, its flex sizing).
        class={columnClass()}
      >
        <PaneTabBar
          ariaLabel={props.ariaLabel ?? 'Split pane tabs'}
          tabs={tabItems()}
          activeTabId={activeTab()?.id ?? null}
          spawnEntries={spawnEntries()}
          canSplitRight={props.canSplitRight}
          canSplitBottom={props.canSplitBottom}
          addLabel={props.addLabel}
          splitRightLabel={props.splitRightLabel}
          splitBottomLabel={props.splitBottomLabel}
          closeTabLabel={props.closeTabLabel}
          moreLabel={props.moreLabel}
          closePaneLabel={props.closePaneLabel}
          dataSplitHeader={props.dataSplitHeader ?? Boolean(props.paneClass)}
          headerClass="bg-bg-subtle"
          tauriDragRegion={false}
          hideSingleTab={isHiddenSingleTab()}
          hideDivider={isHiddenSingleTab() && !leadingSlot()}
          leadingContent={leadingSlot()}
          trailing={props.trailing?.(props.pane, activeTab())}
          onSelectTab={(tabId) => props.onSelectTab(props.pane.id, tabId)}
          onCloseTab={(tabId) => props.onCloseTab(props.pane.id, tabId)}
          onClosePane={props.onClosePane ? () => props.onClosePane?.(props.pane.id) : undefined}
          onSpawn={(kind) => props.onSpawnTab(props.pane.id, kind)}
          onSplitRight={props.onSplitRight ? () => props.onSplitRight?.(props.pane.id) : undefined}
          onSplitBottom={
            props.onSplitBottom ? () => props.onSplitBottom?.(props.pane.id) : undefined
          }
        />

        <div
          data-pane-body-shell="true"
          style={!deferred.ready() ? { contain: 'layout paint style' } : undefined}
          class={cn(
            'flex-1 min-h-0 flex flex-col',
            isHiddenSingleTab() ? 'overflow-hidden' : 'overflow-y-auto scrollbar-ura',
            props.contentInert === true && 'pointer-events-none',
          )}
        >
          <Show
            when={props.pane.tabs.length > 0}
            fallback={<div class="p-4 text-caption text-fg-muted">No active tab</div>}
          >
            <Show when={deferred.ready()}>
              <div
                ref={(el) => {
                  if (deferred.wasDeferred()) {
                    motionAnimate(el, { opacity: [0, 1] }, { duration: 0.15 });
                  }
                }}
                class="flex-1 min-h-0 flex flex-col overflow-hidden"
              >
                <For each={aliveTabIds()}>
                  {(aliveId) => {
                    const tab = () => props.pane.tabs.find((item) => item.id === aliveId);
                    const reg = () => {
                      const item = tab();
                      return item ? props.registry.get(item.kind) : undefined;
                    };
                    const isHidden = () => activeTab()?.id !== aliveId;
                    return (
                      <Show when={tab()}>
                        {(resolvedTab) => (
                          <div
                            data-pane-keepalive-tab={aliveId}
                            data-pane-tab-hidden={isHidden() ? 'true' : 'false'}
                            class={cn(
                              'flex-1 min-h-0 flex flex-col overflow-hidden',
                              isHidden() && 'hidden',
                            )}
                            style={
                              isHidden()
                                ? { visibility: 'hidden', 'pointer-events': 'none' }
                                : undefined
                            }
                          >
                            <Show
                              when={reg()}
                              keyed
                              fallback={
                                <div
                                  data-unknown-pane-kind={resolvedTab().kind}
                                  class="p-4 text-caption text-fg-muted"
                                >
                                  Unregistered pane: {resolvedTab().kind}
                                </div>
                              }
                            >
                              {(resolvedReg) => {
                                const ViewComponent = resolvedReg.component;
                                return (
                                  <ErrorBoundaryCard title={`${resolvedReg.label} crashed`}>
                                    <ViewComponent
                                      paneId={props.pane.id}
                                      tabId={resolvedTab().id}
                                      kind={resolvedTab().kind}
                                      hidden={isHidden}
                                      onClose={() => props.onCloseTab(props.pane.id, aliveId)}
                                    />
                                  </ErrorBoundaryCard>
                                );
                              }}
                            </Show>
                          </div>
                        )}
                      </Show>
                    );
                  }}
                </For>
              </div>
            </Show>
          </Show>
        </div>
      </aside>
    </Show>
  );
}
