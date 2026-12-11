import type { JSX } from '@solidjs/web';
import { createSignal, For, Show } from 'solid-js';
import { POPOVER_ITEM_BASE_CLASS } from '../../components/primitives/shared';
import { cn } from '../../lib/cn';
import { MiddleTruncate } from '../controls/MiddleTruncate';
import { ChevronDown, Columns2, Plus, Rows2, X } from '../icon';
import { createFlipList } from '../motion';
import { GlassPopover } from '../overlay/GlassPopover';

/** Tab item rendered inside {@link PaneTabBar}. */
export interface PaneTabItem {
  readonly id: string;
  readonly kind: string;
  readonly label: string;
  readonly icon?: () => JSX.Element;
  readonly closable?: boolean;
}

/** Registry-driven spawn option surfaced in the `+` menu of {@link PaneTabBar}. */
export interface PaneSpawnEntry {
  readonly kind: string;
  readonly label: string;
  readonly icon?: () => JSX.Element;
  readonly disabled?: boolean;
}

/** Props for {@link PaneTabBar}. */
export interface PaneTabBarProps {
  readonly ariaLabel: string;
  readonly tabs: readonly PaneTabItem[];
  readonly activeTabId: string | null;
  readonly spawnEntries: readonly PaneSpawnEntry[];
  readonly leadingContent?: JSX.Element;
  readonly onSelectTab: (tabId: string) => void;
  readonly onCloseTab: (tabId: string) => void;
  readonly onSpawn: (kind: string) => void;
  readonly onSplitRight?: () => void;
  readonly onSplitBottom?: () => void;
  readonly onClosePane?: () => void;
  readonly canSplitRight?: boolean;
  readonly canSplitBottom?: boolean;
  readonly addLabel?: string;
  readonly splitRightLabel?: string;
  readonly splitBottomLabel?: string;
  readonly closeTabLabel?: string;
  readonly moreLabel?: string;
  readonly closePaneLabel?: string;
  readonly trailing?: JSX.Element;
  readonly dataSplitHeader?: boolean;
  readonly tauriDragRegion?: boolean;
  readonly hideDivider?: boolean;
  readonly hideSingleTab?: boolean;
  readonly headerClass?: string;
}

const ACTION_ICON_BTN_CLASS =
  'ura-pane-bar-btn ura-icon-pressable inline-flex items-center justify-center rounded-pill border border-solid border-transparent bg-transparent text-fg-secondary hover:text-fg-primary hover:bg-element-fill-hover disabled:text-fg-disabled disabled:hover:bg-transparent disabled:cursor-not-allowed cursor-pointer shrink-0 focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring';

/**
 * @primitive PaneTabBar
 * @invariants
 * - Shared closable tab strip for both `<RightSplitHost />` and `<BottomDrawerHost />`, with optional `leadingContent` slot to unify host chrome inline.
 * - Zero-Shift Corner-Pinned Full-Height Tab Strip inside `16px` (`--ura-radius-app`) outer pane shells:
 *   single outer stroke lives exclusively on `<PaneContainer />` / `[data-bottom-drawer-host="true"]`; the `36px`
 *   `.ura-pane-tab-list` docks flush (`padding: 0 12px 0 0`, `gap: 2px`, `align-items: flex-end`); all tabs are
 *   full-height (`36px`), vertically centered, with `1px solid transparent` side borders (`border-top/bottom: 0`,
 *   `overflow: visible`, `Δx = 0px`, `Δy = 0px`) and `<MiddleTruncate />` labels. `:first-child` docks flush into
 *   the top-left corner (`border-left: 0`, `15px` top-left / `10px` top-right, right-foot `10px × 10px` radial-gradient
 *   scoop only when active); subsequent tabs use `10px` concentric top corners (`16px - 6px`) and both `10px × 10px`
 *   outward bottom scoops when active, filling `--ura-tab-active-bg` (default `--ura-bg-canvas`, `--ura-bg-surface`
 *   in bottom drawer).
 * - The positioned tablist uses FLIP motion for tab insertion, removal, and reorder.
 * - Closable tabs overlay a separately focusable close button on the fixed icon slot and support middle-click dismissal.
 * - Clicking `+` spawns immediately when `spawnEntries.length === 1`; otherwise opens an origin-blooming `<GlassPopover />` driven by `spawnEntries`.
 * - Pane-level actions (`Split right`, `Split bottom`, `Close Pane`) live inside the trailing `More` (`ChevronDown`) `<GlassPopover />` menu; split actions are disabled when `canSplitRight === false` (`MAX_RIGHT_PANES = 2`).
 * @consumers `<RightSplitHost />`, `<PaneContainer />`, `<BottomDrawerHost />`
 */
export function PaneTabBar(props: PaneTabBarProps): JSX.Element {
  const flipRef = createFlipList();
  const [menuOpen, setMenuOpen] = createSignal(false);
  const [moreOpen, setMoreOpen] = createSignal(false);
  let addBtnEl: HTMLButtonElement | undefined;
  let moreBtnEl: HTMLButtonElement | undefined;

  const showTabList = (): boolean => !(props.hideSingleTab && props.tabs.length <= 1);
  const hasMoreMenu = (): boolean =>
    Boolean(props.onSplitRight || props.onSplitBottom || props.onClosePane);

  const handleAddClick = (): void => {
    const enabledEntries = props.spawnEntries.filter((entry) => !entry.disabled);
    if (props.spawnEntries.length === 1) {
      const only = props.spawnEntries[0];
      if (only && !only.disabled) {
        props.onSpawn(only.kind);
      }
      return;
    }
    if (enabledEntries.length === 0 && props.spawnEntries.length === 0) {
      return;
    }
    setMoreOpen(false);
    setMenuOpen((prev) => !prev);
  };

  return (
    <header
      data-pane-tab-bar="true"
      data-split-header={props.dataSplitHeader ? 'true' : undefined}
      data-tauri-drag-region={props.tauriDragRegion ? true : undefined}
      class={cn(
        'ura-pane-tab-bar pr-1.5 flex items-center justify-between gap-1 shrink-0 select-none',
        !props.hideDivider && 'ura-divider-b',
        props.headerClass,
      )}
    >
      <Show
        when={props.leadingContent}
        fallback={
          <Show
            when={showTabList()}
            fallback={
              <span
                data-tauri-drag-region={props.tauriDragRegion ? true : undefined}
                class="flex-1 min-w-0 text-caption font-heading text-fg-primary truncate"
              />
            }
          >
            <div
              ref={flipRef}
              role="tablist"
              aria-label={props.ariaLabel}
              class="ura-pane-tab-list relative flex-1 min-w-0 h-full flex items-end gap-1 overflow-x-auto scrollbar-none"
            >
              <For each={props.tabs}>
                {(tab) => {
                  const isActive = () => tab.id === props.activeTabId;
                  const closable = () => tab.closable !== false;
                  return (
                    <div
                      data-flip-item
                      data-pane-tab={tab.id}
                      data-active={isActive() ? 'true' : 'false'}
                      class={cn(
                        'ura-strip-tab flex min-w-control-height max-w-sidebar shrink-0 items-center',
                        isActive() ? 'text-fg-primary' : 'text-fg-secondary hover:text-fg-primary',
                      )}
                      onAuxClick={(event) => {
                        if (event.button !== 1 || !closable()) return;
                        event.preventDefault();
                        props.onCloseTab(tab.id);
                      }}
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={isActive() ? 'true' : 'false'}
                        onClick={() => props.onSelectTab(tab.id)}
                        class="ura-tab-select flex h-full min-w-0 flex-1 items-center gap-1.5 border-0 bg-transparent text-caption font-label leading-none text-inherit cursor-pointer focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-safety-focus-ring"
                      >
                        <Show when={closable() || tab.icon}>
                          <span aria-hidden="true" class="ura-tab-icon-slot">
                            <Show when={tab.icon}>{(renderIcon) => renderIcon()()}</Show>
                          </span>
                        </Show>
                        <MiddleTruncate text={tab.label} title={tab.label} class="min-w-0 flex-1" />
                      </button>
                      <Show when={closable()}>
                        <button
                          type="button"
                          aria-label={
                            props.tabs.length === 1
                              ? (props.closeTabLabel ?? 'Close')
                              : `${props.closeTabLabel ?? 'Close'} ${tab.label}`
                          }
                          title={
                            props.tabs.length === 1
                              ? (props.closeTabLabel ?? 'Close')
                              : `${props.closeTabLabel ?? 'Close'} ${tab.label}`
                          }
                          onClick={(event) => {
                            event.stopPropagation();
                            props.onCloseTab(tab.id);
                          }}
                          data-icon-size="14"
                          class="ura-tab-close ura-icon-pressable border border-solid border-transparent bg-transparent text-fg-muted hover:text-fg-primary hover:bg-element-fill-hover cursor-pointer focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-safety-focus-ring"
                        >
                          <X class="w-3 h-3 stroke-icon shrink-0" aria-hidden="true" />
                        </button>
                      </Show>
                    </div>
                  );
                }}
              </For>
            </div>
          </Show>
        }
      >
        {(slot) => <div class="flex-1 min-w-0 h-full flex items-stretch">{slot()}</div>}
      </Show>

      <div class="flex items-center gap-1 shrink-0">
        <Show when={props.spawnEntries.length > 0}>
          <div class="relative inline-flex items-center">
            <button
              ref={(el) => {
                addBtnEl = el;
              }}
              type="button"
              data-pane-add-trigger="true"
              aria-label={props.addLabel ?? 'New tab'}
              aria-haspopup={props.spawnEntries.length > 1 ? 'menu' : undefined}
              aria-expanded={
                props.spawnEntries.length > 1 ? (menuOpen() ? 'true' : 'false') : undefined
              }
              title={props.addLabel ?? 'New tab'}
              onClick={handleAddClick}
              class={ACTION_ICON_BTN_CLASS}
            >
              <Plus class="w-4 h-4 stroke-icon shrink-0" aria-hidden="true" />
            </button>

            <Show when={props.spawnEntries.length > 1}>
              <GlassPopover
                open={menuOpen()}
                onClose={() => setMenuOpen(false)}
                role="menu"
                ariaLabel={props.addLabel ?? 'New tab'}
                placement="down"
                align="end"
                originBloom
                anchorEl={() => addBtnEl}
              >
                <For each={props.spawnEntries}>
                  {(entry) => (
                    <button
                      type="button"
                      role="menuitem"
                      disabled={entry.disabled}
                      aria-disabled={entry.disabled ? 'true' : undefined}
                      onClick={() => {
                        if (entry.disabled) return;
                        props.onSpawn(entry.kind);
                        setMenuOpen(false);
                      }}
                      class={cn(
                        'ura-cascade-row',
                        POPOVER_ITEM_BASE_CLASS,
                        !entry.disabled
                          ? 'text-fg-primary bg-transparent hover:bg-element-fill-hover active:bg-element-fill-selected'
                          : 'text-fg-disabled bg-transparent cursor-not-allowed',
                      )}
                    >
                      <span class="inline-flex items-center gap-2 min-w-0">
                        <Show when={entry.icon}>{(renderIcon) => renderIcon()()}</Show>
                        <span class="truncate">{entry.label}</span>
                      </span>
                    </button>
                  )}
                </For>
              </GlassPopover>
            </Show>
          </div>
        </Show>

        {props.trailing}

        <Show when={hasMoreMenu()}>
          <div class="relative inline-flex items-center">
            <button
              ref={(el) => {
                moreBtnEl = el;
              }}
              type="button"
              data-pane-more-trigger="true"
              aria-label={props.moreLabel ?? 'Pane options'}
              aria-haspopup="menu"
              aria-expanded={moreOpen() ? 'true' : 'false'}
              title={props.moreLabel ?? 'Pane options'}
              onClick={() => {
                setMenuOpen(false);
                setMoreOpen((prev) => !prev);
              }}
              class={ACTION_ICON_BTN_CLASS}
            >
              <ChevronDown class="w-4 h-4 stroke-icon shrink-0" aria-hidden="true" />
            </button>

            <GlassPopover
              open={moreOpen()}
              onClose={() => setMoreOpen(false)}
              role="menu"
              ariaLabel={props.moreLabel ?? 'Pane options'}
              placement="down"
              align="end"
              originBloom
              anchorEl={() => moreBtnEl}
            >
              <Show when={props.onSplitRight}>
                <button
                  type="button"
                  role="menuitem"
                  data-split-right-trigger="true"
                  disabled={props.canSplitRight === false}
                  aria-disabled={props.canSplitRight === false ? 'true' : undefined}
                  onClick={() => {
                    if (props.canSplitRight === false) return;
                    setMoreOpen(false);
                    props.onSplitRight?.();
                  }}
                  class={cn(
                    'ura-cascade-row',
                    POPOVER_ITEM_BASE_CLASS,
                    props.canSplitRight !== false
                      ? 'text-fg-primary bg-transparent hover:bg-element-fill-hover active:bg-element-fill-selected'
                      : 'text-fg-disabled bg-transparent cursor-not-allowed',
                  )}
                >
                  <span class="inline-flex items-center gap-2 min-w-0">
                    <Columns2 class="w-4 h-4 stroke-icon shrink-0" aria-hidden="true" />
                    <span class="truncate">{props.splitRightLabel ?? 'Split right'}</span>
                  </span>
                </button>
              </Show>
              <Show when={props.onSplitBottom}>
                <button
                  type="button"
                  role="menuitem"
                  data-split-bottom-trigger="true"
                  disabled={props.canSplitBottom === false}
                  aria-disabled={props.canSplitBottom === false ? 'true' : undefined}
                  onClick={() => {
                    if (props.canSplitBottom === false) return;
                    setMoreOpen(false);
                    props.onSplitBottom?.();
                  }}
                  class={cn(
                    'ura-cascade-row',
                    POPOVER_ITEM_BASE_CLASS,
                    props.canSplitBottom !== false
                      ? 'text-fg-primary bg-transparent hover:bg-element-fill-hover active:bg-element-fill-selected'
                      : 'text-fg-disabled bg-transparent cursor-not-allowed',
                  )}
                >
                  <span class="inline-flex items-center gap-2 min-w-0">
                    <Rows2 class="w-4 h-4 stroke-icon shrink-0" aria-hidden="true" />
                    <span class="truncate">{props.splitBottomLabel ?? 'Split bottom'}</span>
                  </span>
                </button>
              </Show>
              <Show when={(props.onSplitRight || props.onSplitBottom) && props.onClosePane}>
                <div aria-hidden="true" class="my-1 mx-1 ura-divider-b" />
              </Show>
              <Show when={props.onClosePane}>
                <button
                  type="button"
                  role="menuitem"
                  data-close-pane-trigger="true"
                  onClick={() => {
                    setMoreOpen(false);
                    props.onClosePane?.();
                  }}
                  class={cn(
                    'ura-cascade-row',
                    POPOVER_ITEM_BASE_CLASS,
                    'ura-danger-item bg-transparent text-safety-error-fg hover:bg-element-fill-hover',
                  )}
                >
                  <span class="inline-flex items-center gap-2 min-w-0">
                    <X class="w-4 h-4 stroke-icon shrink-0" aria-hidden="true" />
                    <span class="truncate">{props.closePaneLabel ?? 'Close Pane'}</span>
                  </span>
                </button>
              </Show>
            </GlassPopover>
          </div>
        </Show>
      </div>
    </header>
  );
}
