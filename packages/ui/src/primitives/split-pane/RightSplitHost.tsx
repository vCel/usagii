import { createMemo, For, type JSX, Show } from 'solid-js';
import { Splitter } from '../../components/primitives/Splitter';
import type { RightPaneKind, RightPaneRegistry } from '../../registries/rightPaneRegistry';
import { motionAnimate } from '../motion/animate';
import { createPresence, flexPresence } from '../motion/presence';
import type { PaneSpawnEntry } from '../tabs/PaneTabBar';
import { PaneContainer, type RightPaneColumnState, type RightPaneTabState } from './PaneContainer';

/**
 * Maximum concurrent right split columns (`1 Main Chat + up to 2 Right Panes = 3 Total Panes max`).
 */
export const MAX_RIGHT_PANES = 2 as const;

/** Custom splitter configuration for the primary split divider between Main Chat and the first right pane. */
export interface PrimarySplitDividerConfig {
  readonly ariaLabel: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step?: number;
  readonly shiftStep?: number;
  readonly onChange: (next: number, commit: boolean) => void;
  readonly onReset: () => void;
  readonly resolvePointerValue?: (clientX: number, clientY: number) => number;
}

/** Props for {@link RightSplitHost}. */
export interface RightSplitHostProps {
  readonly panes: readonly RightPaneColumnState[];
  readonly registry: RightPaneRegistry;
  readonly contentInert?: boolean;
  readonly overlay?: boolean;
  readonly expanded?: boolean;
  readonly containerFlexGrow?: number;
  readonly paneAriaLabel?: string;
  /**
   * Frame class for the split. Its presence marks a framed split (`data-split-header` on each pane's tab bar):
   * applied per column (separate rounded cards) or, with `fused`, once on the shared group frame.
   */
  readonly paneClass?: string;
  /** With `paneClass`: fuse split columns inside one shared group frame instead of separate cards. Ignored without it. */
  readonly fused?: boolean;
  readonly hideSingleTabKind?: RightPaneKind;
  readonly primarySplitter?: PrimarySplitDividerConfig;
  readonly resizeLabel?: string;
  readonly addLabel?: string;
  readonly splitRightLabel?: string;
  readonly splitBottomLabel?: string;
  readonly splitDirection?: 'horizontal' | 'vertical';
  readonly closeTabLabel?: string;
  readonly moreLabel?: string;
  readonly closePaneLabel?: string;
  readonly resolveSpawnEntries?: (
    pane: RightPaneColumnState,
    activeTab: RightPaneTabState | undefined,
    defaults: readonly PaneSpawnEntry[],
  ) => readonly PaneSpawnEntry[];
  readonly renderPaneLeading?: (
    pane: RightPaneColumnState,
    activeTab: RightPaneTabState | undefined,
    index: number,
    total: number,
  ) => JSX.Element;
  readonly renderPaneTrailing?: (
    pane: RightPaneColumnState,
    activeTab: RightPaneTabState | undefined,
    index: number,
    total: number,
  ) => JSX.Element;
  readonly onSelectTab: (paneId: string, tabId: string) => void;
  readonly onCloseTab: (paneId: string, tabId: string) => void;
  readonly onClosePane?: (paneId: string) => void;
  readonly onSpawnTab: (paneId: string, kind: RightPaneKind) => void;
  readonly onSplitRight?: (fromPaneId: string) => void;
  readonly onSplitBottom?: (fromPaneId: string) => void;
  readonly onResizePane?: (paneId: string, flexGrow: number, commit: boolean) => void;
  readonly onResetPaneSize?: (paneId: string) => void;
  readonly onDragStateChange?: (dragging: boolean) => void;
  /**
   * True while the host slides in/out over its left neighbour. Keep edge content that the host covers when
   * open (e.g. a context panel) mounted while this is true; size it with `max(0, W - var(--ura-right-pane-reveal))`.
   */
  readonly onRevealActiveChange?: (active: boolean) => void;
}

/** Live width of the docked right split host while it slides in/out (`<length>`, inherited, 0 at rest). */
export const RIGHT_PANE_REVEAL_VAR = '--ura-right-pane-reveal';

/**
 * @primitive RightSplitHost
 * @invariants
 * - Enforces the 3-pane workspace cap (`MAX_RIGHT_PANES = 2` concurrent right split panes beside Main Chat).
 * - Automatically collapses any pane whose last tab closes (empty panes are never rendered).
 * - Pane slots are keyed by pane id: closing a pane removes that pane's own slot (and plays its exit
 *   there); surviving panes keep their DOM and mounted views.
 * - Docked open/close slides the host in from / out to the right edge (content pinned to that edge) above its
 *   left neighbour, driving `--ura-right-pane-reveal` on its parent and reporting `onRevealActiveChange`;
 *   overlay mode fades. Closing animates an inert ghost, so registry views unmount immediately.
 * - Disables `Split Right` on `<PaneTabBar />` once `MAX_RIGHT_PANES` columns are open.
 * - Framing has one source, `framing()` derived from `paneClass`: absent = `'none'` (unframed columns, gutter
 *   splitters); present = `'cards'`, a framed split (`data-split-header` on every pane's `<PaneTabBar />`) as separate
 *   per-column cards with `8px` `<Splitter gutter />` gaps (primary divider and between columns), or with `fused` =
 *   `'fused'`, one shared group frame with zero-width `<Splitter seam />` hairline seams. `fused` without `paneClass`
 *   is ignored.
 * - Docked and expanded, the host insets its left edge (`pl-2`) instead of overlapping its neighbour's border.
 * - Zero `features/*` imports; all views resolve via `RightPaneRegistry`.
 * @consumers `<WorkspaceShell />`, `AppShell.tsx`, `RightPaneRegistry` views (`Browser`, `Git`, `Parallel`, `Terminal`, `Side Chat`, `File Explorer`, `Context Inspector`)
 */
export function RightSplitHost(props: RightSplitHostProps): JSX.Element {
  const visiblePanes = createMemo(() => {
    const active = props.panes.filter((pane) => pane.tabs.length > 0).slice(0, MAX_RIGHT_PANES);
    return props.overlay ? active.slice(0, 1) : active;
  });
  // Stable string keys: `<For>` over ids keeps slot identity even when pane objects are recreated (e.g. resize).
  const visiblePaneIds = createMemo(() => visiblePanes().map((pane) => pane.id));

  const direction = (): 'horizontal' | 'vertical' => props.splitDirection ?? 'horizontal';
  // Single source for framing: the split-header marker and fused framing both derive from `paneClass`,
  // so they cannot drift (fused is only a sub-mode of a framed split).
  const framing = (): 'none' | 'cards' | 'fused' =>
    !props.paneClass ? 'none' : props.fused ? 'fused' : 'cards';
  const fused = (): boolean => framing() === 'fused';
  let groupRef: HTMLDivElement | undefined;

  const canSplitRight = (): boolean => !props.overlay && visiblePanes().length < MAX_RIGHT_PANES;

  const splitFlexAtPointer = (clientX: number, clientY: number, fallback: number): number => {
    const rect = groupRef?.getBoundingClientRect();
    if (!rect) return fallback;
    const isVert = direction() === 'vertical';
    const span = isVert ? rect.height : rect.width;
    if (span <= 0) return fallback;
    const pos = isVert ? (clientY - rect.top) / span : (clientX - rect.left) / span;
    return Math.min(1.7, Math.max(0.3, (1 - pos) * 2));
  };

  const normalizedFlexGrow = (index: number): number => {
    const panes = visiblePanes();
    if (panes.length <= 1) return 1;
    const weights = panes.map((col) => Math.max(0.2, col.flexGrow ?? 1));
    const total = weights.reduce((acc, w) => acc + w, 0);
    const weight = weights[index] ?? 1;
    return total > 0 ? (weight / total) * panes.length : 1;
  };

  const containerStyle = (): JSX.CSSProperties | undefined => {
    if (props.overlay) return undefined;
    if (props.expanded) return { 'flex-grow': 1 };
    if (props.containerFlexGrow !== undefined) return { 'flex-grow': props.containerFlexGrow };
    return undefined;
  };

  const dockedPresence = flexPresence({
    inlineGrow: () => {
      const grow = containerStyle()?.['flex-grow'];
      return grow === undefined ? undefined : Number(grow);
    },
    reveal: {
      varName: RIGHT_PANE_REVEAL_VAR,
      onActiveChange: (active) => props.onRevealActiveChange?.(active),
    },
  });
  // A transform would re-parent the absolutely positioned overlay group.
  const overlayPresence = createPresence({
    enter: (el) => motionAnimate(el, { opacity: [0, 1] }, { spring: 'pane' }),
    exit: (ghost) => motionAnimate(ghost, { opacity: [1, 0] }, { spring: 'pane', settle: 'keep' }),
  });

  return (
    <Show when={visiblePanes().length > 0}>
      <div
        ref={(el) => (props.overlay ? overlayPresence : dockedPresence)(el)}
        data-right-split-host="true"
        data-pane-count={visiblePanes().length}
        data-split-direction={direction()}
        style={containerStyle()}
        class="min-w-0 min-h-0 flex"
        classList={{
          'flex-1 basis-0': !props.overlay,
          'overflow-hidden': !props.overlay,
          'pl-2': !props.overlay && props.expanded === true,
        }}
      >
        <Show when={!props.overlay && !props.expanded && props.primarySplitter}>
          {(cfg) => (
            <Splitter
              gutter={!fused()}
              seam={fused()}
              orientation="vertical"
              ariaLabel={cfg().ariaLabel}
              value={cfg().value}
              min={cfg().min}
              max={cfg().max}
              step={cfg().step}
              shiftStep={cfg().shiftStep}
              onChange={cfg().onChange}
              onReset={cfg().onReset}
              onDragStateChange={props.onDragStateChange}
              resolvePointerValue={cfg().resolvePointerValue}
            />
          )}
        </Show>
        <div
          ref={groupRef}
          data-right-pane-group="true"
          data-split-direction={direction()}
          class={`flex-1 min-w-0 min-h-0 flex overflow-hidden ${fused() ? props.paneClass : ''}`}
          classList={{
            'flex-row': direction() === 'horizontal',
            'flex-col': direction() === 'vertical',
            'absolute inset-0 z-20': Boolean(props.overlay),
          }}
        >
          <For each={visiblePaneIds()}>
            {(paneId, indexAccessor) => {
              // Each slot belongs to one pane id for its lifetime, so closing a pane removes (and animates out)
              // that pane's own slot instead of shifting later panes' content into earlier slots.
              let lastPane = visiblePanes().find(
                (col) => col.id === paneId,
              ) as RightPaneColumnState;
              const pane = createMemo(() => {
                const found = visiblePanes().find((col) => col.id === paneId);
                if (found) lastPane = found;
                return lastPane;
              });
              const index = (): number => indexAccessor();
              const isPrimary = () => index() === 0;
              const seamOrientation = () =>
                direction() === 'vertical' ? 'horizontal' : 'vertical';
              const seamEdge = () =>
                fused() && index() > 0 ? (direction() === 'vertical' ? 'top' : 'left') : undefined;
              return (
                <>
                  <Show when={!props.overlay && index() > 0}>
                    <Splitter
                      gutter={!fused()}
                      seam={fused()}
                      orientation={seamOrientation()}
                      ariaLabel={props.resizeLabel ?? 'Resize split pane'}
                      value={pane().flexGrow ?? 1}
                      min={0.3}
                      max={1.7}
                      step={0.05}
                      shiftStep={0.15}
                      onChange={(next, commit) => props.onResizePane?.(pane().id, next, commit)}
                      onReset={() => props.onResetPaneSize?.(pane().id)}
                      onDragStateChange={props.onDragStateChange}
                      resolvePointerValue={(cx, cy) =>
                        splitFlexAtPointer(cx, cy, pane().flexGrow ?? 1)
                      }
                    />
                  </Show>
                  <PaneContainer
                    pane={pane()}
                    registry={props.registry}
                    canSplitRight={canSplitRight()}
                    canSplitBottom={canSplitRight()}
                    flexGrow={normalizedFlexGrow(index())}
                    contentInert={props.contentInert}
                    overlay={props.overlay}
                    expanded={isPrimary() ? props.expanded : false}
                    fused={fused()}
                    seamEdge={seamEdge()}
                    dataSplitHeader={framing() !== 'none'}
                    ariaLabel={props.paneAriaLabel}
                    paneClass={props.paneClass}
                    hideSingleTabKind={isPrimary() ? props.hideSingleTabKind : undefined}
                    addLabel={props.addLabel}
                    splitRightLabel={props.splitRightLabel}
                    splitBottomLabel={props.splitBottomLabel}
                    closeTabLabel={props.closeTabLabel}
                    moreLabel={props.moreLabel}
                    closePaneLabel={props.closePaneLabel}
                    resolveSpawnEntries={props.resolveSpawnEntries}
                    leading={
                      props.renderPaneLeading
                        ? (col, tab) =>
                            props.renderPaneLeading?.(col, tab, index(), visiblePanes().length)
                        : undefined
                    }
                    trailing={
                      props.renderPaneTrailing
                        ? (col, tab) =>
                            props.renderPaneTrailing?.(col, tab, index(), visiblePanes().length)
                        : undefined
                    }
                    onSelectTab={props.onSelectTab}
                    onCloseTab={props.onCloseTab}
                    onClosePane={props.onClosePane}
                    onSpawnTab={props.onSpawnTab}
                    onSplitRight={props.onSplitRight}
                    onSplitBottom={props.onSplitBottom}
                  />
                </>
              );
            }}
          </For>
        </div>
      </div>
    </Show>
  );
}
