import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, onCleanup, Show } from 'solid-js';
import { Splitter } from '../../components/primitives/Splitter';
import { isIMECompositionEvent } from '../../lib/ime';
import type { BottomPaneKind, BottomPaneRegistry } from '../../registries/bottomPaneRegistry';
import { ErrorBoundaryCard } from '../controls/ErrorBoundaryCard';
import { motionAnimate } from '../motion/animate';
import { createDeferredAfterLayoutMotion, sizePresence } from '../motion/presence';
import { type PaneSpawnEntry, PaneTabBar, type PaneTabItem } from '../tabs/PaneTabBar';

export const BOTTOM_DRAWER_MIN_HEIGHT_PX = 140 as const;
export const BOTTOM_DRAWER_DEFAULT_HEIGHT_PX = 220 as const;
export const BOTTOM_DRAWER_MAX_HEIGHT_PX = 560 as const;
export const BOTTOM_DRAWER_MAX_HEIGHT_RATIO = 0.65 as const;

/** Tab state for one view inside {@link BottomDrawerHost}. */
export interface BottomDrawerTabState {
  readonly id: string;
  readonly kind: BottomPaneKind;
  readonly title?: string;
  readonly closable?: boolean;
}

/** Props for {@link BottomDrawerHost}. */
export interface BottomDrawerHostProps {
  readonly open: boolean;
  readonly tabs: readonly BottomDrawerTabState[];
  readonly activeTabId: string | null;
  readonly heightPx?: number;
  readonly minHeightPx?: number;
  readonly maxHeightPx?: number;
  readonly registry: BottomPaneRegistry;
  readonly ariaLabel?: string;
  readonly resizeLabel?: string;
  readonly addLabel?: string;
  readonly closeTabLabel?: string;
  readonly hideTabBar?: boolean;
  readonly onSelectTab: (tabId: string) => void;
  readonly onCloseTab: (tabId: string) => void;
  readonly onSpawnTab: (kind: BottomPaneKind) => void;
  readonly onResizeHeight?: (heightPx: number, commit: boolean) => void;
  readonly onResetHeight?: () => void;
  readonly onDragStateChange?: (dragging: boolean) => void;
  readonly onToggleShortcut?: () => void;
}

function clampDrawerHeight(px: number | undefined, minPx: number, maxPx: number): number {
  if (px === undefined || !Number.isFinite(px)) return BOTTOM_DRAWER_DEFAULT_HEIGHT_PX;
  return Math.round(Math.min(maxPx, Math.max(minPx, px)));
}

function DeferredBottomBody(props: { readonly children: JSX.Element }): JSX.Element {
  const deferred = createDeferredAfterLayoutMotion();
  return (
    <Show when={deferred.ready()}>
      <div
        ref={(el) => {
          if (deferred.wasDeferred()) {
            motionAnimate(el, { opacity: [0, 1] }, { duration: 0.15 });
          }
        }}
        class="flex-1 min-h-0 flex flex-col overflow-hidden"
      >
        {props.children}
      </div>
    </Show>
  );
}

/**
 * @primitive BottomDrawerHost
 * @invariants
 * - Docks strictly inside the Main Chat column (`min-h: 140px`, `max-h: 65%`, `Ctrl+\``), inset `px-2` + `mb-2` with its own `rounded-app` bordered card (`[data-bottom-drawer-host="true"]`: `bg-bg-surface`, `border-border-subtle`, `shadow-floating`) so it never touches canvas edges; `sizePresence` attaches directly to `[data-bottom-drawer-frame="true"]` inside Main Chat.
 * - Its `<PaneTabBar />` header is `bg-bg-subtle`; the card sets `--ura-tab-active-bg: var(--ura-bg-surface)` so the
 *   active bottom-flush tab merges into the drawer body. Unlike the shadowless `bg-bg-canvas` right split cards, it floats.
 * - Auto-collapses whenever `open === false` or `tabs.length === 0`; open/close springs its height
 *   on the outer frame (`sizePresence`, `pane` spring in both directions) with an inert ghost on close.
 * - Shares `<PaneTabBar />` with `<RightSplitHost />` and resolves views strictly through `BottomPaneRegistry`.
 * - The active view's `headerActions` render in the tab bar's trailing slot and optional `floatingAccessory`
 *   floats above the drawer's top-right edge; `+` hides when nothing can spawn.
 * @consumers Main Chat column (`AppShell.tsx`), `BottomPaneRegistry` views (`WebGL Terminal`, `Auto-Verify Logs`, `Code Mode Playground`)
 */
export function BottomDrawerHost(props: BottomDrawerHostProps): JSX.Element {
  const minHeight = (): number => props.minHeightPx ?? BOTTOM_DRAWER_MIN_HEIGHT_PX;
  const maxHeight = (): number => props.maxHeightPx ?? BOTTOM_DRAWER_MAX_HEIGHT_PX;
  const resolvedHeight = (): number => clampDrawerHeight(props.heightPx, minHeight(), maxHeight());
  const isVisible = (): boolean => props.open && props.tabs.length > 0;
  const presence = sizePresence({ axis: 'height' });

  const activeTab = createMemo(() => {
    if (props.tabs.length === 0) return undefined;
    return props.tabs.find((tab) => tab.id === props.activeTabId) ?? props.tabs[0];
  });

  const tabItems = createMemo<readonly PaneTabItem[]>(() =>
    props.tabs.map((tab) => {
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
    const openKinds = new Set(props.tabs.map((tab) => tab.kind));
    const entries = props.registry.list().map((entry) => ({
      kind: entry.kind,
      label: entry.label,
      icon: entry.icon,
      disabled: !entry.allowMultiple && openKinds.has(entry.kind),
    }));
    // Nothing left to spawn: drop the `+` entirely instead of showing a dead button.
    return entries.some((entry) => !entry.disabled) ? entries : [];
  });

  const activeRegistration = createMemo(() => {
    const current = activeTab();
    return current ? props.registry.get(current.kind) : undefined;
  });

  createEffect(
    () => undefined,
    () => {
      if (typeof document === 'undefined' || !props.onToggleShortcut) return;
      const handleKeyDown = (event: KeyboardEvent): void => {
        if (isIMECompositionEvent(event)) return;
        if (
          (event.ctrlKey || event.metaKey) &&
          !event.altKey &&
          !event.shiftKey &&
          event.key === '`'
        ) {
          event.preventDefault();
          props.onToggleShortcut?.();
        }
      };
      document.addEventListener('keydown', handleKeyDown);
      onCleanup(() => {
        document.removeEventListener('keydown', handleKeyDown);
      });
    },
  );

  return (
    <Show when={isVisible()}>
      <Show when={activeTab()} keyed>
        {(currentTab) => (
          <Show when={activeRegistration()?.floatingAccessory} keyed>
            {(Floating) => (
              <div class="relative h-0 shrink-0 z-20 px-2">
                <div data-bottom-drawer-floating="true" class="ura-bottom-drawer-floating">
                  <Floating
                    tabId={currentTab.id}
                    kind={currentTab.kind}
                    onClose={() => props.onCloseTab(currentTab.id)}
                  />
                </div>
              </div>
            )}
          </Show>
        )}
      </Show>
      <Splitter
        seam
        orientation="horizontal"
        ariaLabel={props.resizeLabel ?? 'Resize bottom drawer'}
        value={resolvedHeight()}
        min={minHeight()}
        max={maxHeight()}
        step={16}
        shiftStep={64}
        onChange={(next, commit) => props.onResizeHeight?.(next, commit)}
        onReset={() => props.onResetHeight?.()}
        onDragStateChange={props.onDragStateChange}
      />
      <div
        ref={presence}
        data-bottom-drawer-frame="true"
        style={{ '--ura-drawer-height-px': String(resolvedHeight()) }}
        class="ura-bottom-drawer shrink-0 min-h-0 flex flex-col px-2 overflow-hidden"
      >
        <section
          data-bottom-drawer-host="true"
          aria-label={props.ariaLabel ?? 'Bottom drawer'}
          class="flex-1 min-h-0 mb-2 flex flex-col rounded-app border border-solid border-border-subtle bg-bg-surface shadow-floating overflow-hidden"
        >
          <Show when={!props.hideTabBar}>
            <PaneTabBar
              ariaLabel={props.ariaLabel ?? 'Bottom drawer tabs'}
              tabs={tabItems()}
              activeTabId={activeTab()?.id ?? null}
              spawnEntries={spawnEntries()}
              addLabel={props.addLabel}
              closeTabLabel={props.closeTabLabel}
              headerClass="bg-bg-subtle"
              onSelectTab={props.onSelectTab}
              onCloseTab={props.onCloseTab}
              onSpawn={props.onSpawnTab}
              trailing={
                <Show when={activeTab()} keyed>
                  {(currentTab) => (
                    <Show when={activeRegistration()?.headerActions} keyed>
                      {(Actions) => (
                        <Actions
                          tabId={currentTab.id}
                          kind={currentTab.kind}
                          onClose={() => props.onCloseTab(currentTab.id)}
                        />
                      )}
                    </Show>
                  )}
                </Show>
              }
            />
          </Show>

          <div class="flex-1 min-h-0 flex flex-col overflow-hidden">
            <Show when={activeTab()} keyed>
              {(currentTab) => (
                <Show
                  when={activeRegistration()}
                  keyed
                  fallback={
                    <div
                      data-unknown-bottom-kind={currentTab.kind}
                      class="p-4 text-caption text-fg-muted"
                    >
                      Unregistered drawer view: {currentTab.kind}
                    </div>
                  }
                >
                  {(reg) => {
                    const ViewComponent = reg.component;
                    return (
                      <DeferredBottomBody>
                        <ErrorBoundaryCard title={`${reg.label} crashed`}>
                          <ViewComponent
                            tabId={currentTab.id}
                            kind={currentTab.kind}
                            onClose={() => props.onCloseTab(currentTab.id)}
                          />
                        </ErrorBoundaryCard>
                      </DeferredBottomBody>
                    );
                  }}
                </Show>
              )}
            </Show>
          </div>
        </section>
      </div>
    </Show>
  );
}
