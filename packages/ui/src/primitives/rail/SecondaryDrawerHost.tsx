import type { JSX } from '@solidjs/web';
import { createMemo, Show } from 'solid-js';
import { Splitter } from '../../components/primitives/Splitter';
import type { DrawerId, DrawerRegistry } from '../../registries/drawerRegistry';
import { ErrorBoundaryCard } from '../controls/ErrorBoundaryCard';
import { X } from '../icon';
import { sizePresence } from '../motion/presence';

export const SECONDARY_DRAWER_DEFAULT_WIDTH_PX = 264 as const;
export const SECONDARY_DRAWER_MIN_WIDTH_PX = 220 as const;
export const SECONDARY_DRAWER_MAX_WIDTH_PX = 420 as const;

/** Props for {@link SecondaryDrawerHost}. */
export interface SecondaryDrawerHostProps {
  readonly open: boolean;
  readonly activeDrawerId: DrawerId | null;
  readonly registry: DrawerRegistry;
  readonly widthPx?: number;
  readonly resizable?: boolean;
  readonly closeLabel?: string;
  readonly closeTitle?: string;
  readonly closeIcon?: () => JSX.Element;
  /** Hide the built-in header close button when the shell renders a single gliding toggle button. */
  readonly hideCloseButton?: boolean;
  readonly resizeLabel?: string;
  readonly headerActions?: JSX.Element;
  readonly onClose: () => void;
  readonly onResizeWidth?: (widthPx: number, commit: boolean) => void;
  readonly onResetWidth?: () => void;
  readonly onDragStateChange?: (dragging: boolean) => void;
}

function clampDrawerWidth(px: number | undefined): number {
  if (px === undefined || !Number.isFinite(px)) return SECONDARY_DRAWER_DEFAULT_WIDTH_PX;
  return Math.round(
    Math.min(SECONDARY_DRAWER_MAX_WIDTH_PX, Math.max(SECONDARY_DRAWER_MIN_WIDTH_PX, px)),
  );
}

/**
 * @primitive SecondaryDrawerHost
 * @invariants
 * - `264px` default secondary drawer host with optional `<Splitter seam />`.
 * - `sizePresence` springs the non-glass layout host's width in both directions (`pane`), so Main Chat glides.
 * - Publishes the live `--ura-sidebar-reveal` width (`sizePresence` reveal) on the closest `[data-workspace-shell="true"]`
 *   (falling back to `[data-workspace-canvas="true"]`), where `<WorkspaceShell />` publishes its resting value, so
 *   every descendant (the canvas sidebar toggle dock, `.ura-topbar-title-shift`) tracks the sliding drawer.
 * - Publishes `--ura-sidebar-width` on `[data-layout-left-pane="true"]` so nested `w-sidebar` consumers track pointer drags live.
 * - Resolves panel contents exclusively via `DrawerRegistry` wrapped in `<ErrorBoundaryCard />`, honoring `hideHeader` for custom-toolbar drawers.
 * @consumers `<WorkspaceShell />`, `DrawerRegistry` (`Threads`, `Parallel`, `Git`, `Extensions`, `Automation`, `Agents`, `Workflows`, `Checklist`, `Usage`, `Archive`, `Skills`)
 */
export function SecondaryDrawerHost(props: SecondaryDrawerHostProps): JSX.Element {
  const activeEntry = createMemo(() =>
    props.activeDrawerId ? props.registry.get(props.activeDrawerId) : undefined,
  );
  const resolvedWidthPx = (): number => clampDrawerWidth(props.widthPx);
  const presence = sizePresence({
    axis: 'width',
    reveal: {
      varName: '--ura-sidebar-reveal',
      target: (el) =>
        el.closest<HTMLElement>('[data-workspace-shell="true"]') ??
        el.closest<HTMLElement>('[data-workspace-canvas="true"]'),
    },
  });

  return (
    <Show when={props.open && props.activeDrawerId !== null}>
      <div
        ref={presence}
        data-secondary-drawer-host="true"
        data-layout-left-pane="true"
        data-drawer-id={props.activeDrawerId ?? undefined}
        style={{
          '--ura-secondary-drawer-width-px': String(resolvedWidthPx()),
          '--ura-sidebar-width': `${resolvedWidthPx()}px`,
        }}
        class="ura-secondary-drawer flex shrink-0 min-h-0 bg-bg-subtle overflow-hidden"
      >
        <Show
          when={!activeEntry()?.hideHeader}
          fallback={
            <div class="flex-1 min-w-0 flex min-h-0 overflow-hidden">
              <Show when={activeEntry()} keyed>
                {(entry) => {
                  const DrawerComponent = entry.component;
                  return (
                    <ErrorBoundaryCard title={`${entry.label} crashed`}>
                      <DrawerComponent drawerId={entry.id} onClose={props.onClose} />
                    </ErrorBoundaryCard>
                  );
                }}
              </Show>
            </div>
          }
        >
          <aside
            aria-label={activeEntry()?.label ?? props.activeDrawerId ?? 'Drawer'}
            class="w-sidebar shrink-0 bg-bg-subtle flex flex-col min-h-0 overflow-hidden"
          >
            <header
              class={
                props.hideCloseButton
                  ? 'h-control-height pl-3 pr-10 ura-divider-b flex items-center justify-between gap-2 shrink-0 select-none'
                  : 'h-control-height px-3 ura-divider-b flex items-center justify-between gap-2 shrink-0 select-none'
              }
            >
              <span class="text-body font-heading leading-none text-fg-primary truncate">
                {activeEntry()?.label ?? props.activeDrawerId}
              </span>
              <div class="flex items-center gap-1 shrink-0">
                {props.headerActions}
                <Show when={!props.hideCloseButton}>
                  <button
                    type="button"
                    aria-label={props.closeLabel ?? 'Close drawer'}
                    title={props.closeTitle ?? props.closeLabel ?? 'Close drawer'}
                    onClick={() => props.onClose()}
                    class="w-7 h-7 p-0 inline-flex items-center justify-center rounded-control border border-solid border-transparent bg-transparent hover:bg-element-fill-hover text-fg-secondary cursor-pointer focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring"
                  >
                    <Show
                      when={props.closeIcon}
                      fallback={<X class="w-4 h-4 stroke-icon shrink-0" aria-hidden="true" />}
                    >
                      {(renderIcon) => renderIcon()()}
                    </Show>
                  </button>
                </Show>
              </div>
            </header>

            <div class="flex-1 min-h-0 overflow-y-auto scrollbar-ura">
              <Show
                when={activeEntry()}
                keyed
                fallback={
                  <div class="p-4 text-caption text-fg-muted">
                    Unregistered drawer: {props.activeDrawerId}
                  </div>
                }
              >
                {(entry) => {
                  const DrawerComponent = entry.component;
                  return (
                    <ErrorBoundaryCard title={`${entry.label} crashed`}>
                      <DrawerComponent drawerId={entry.id} onClose={props.onClose} />
                    </ErrorBoundaryCard>
                  );
                }}
              </Show>
            </div>
          </aside>
        </Show>
      </div>

      <Show when={props.resizable !== false && props.onResizeWidth}>
        <Splitter
          seam
          orientation="vertical"
          ariaLabel={props.resizeLabel ?? 'Resize secondary drawer'}
          value={resolvedWidthPx()}
          min={SECONDARY_DRAWER_MIN_WIDTH_PX}
          max={SECONDARY_DRAWER_MAX_WIDTH_PX}
          step={16}
          shiftStep={64}
          onChange={(next, commit) => props.onResizeWidth?.(next, commit)}
          onReset={() => props.onResetWidth?.()}
          onDragStateChange={props.onDragStateChange}
        />
      </Show>
    </Show>
  );
}
