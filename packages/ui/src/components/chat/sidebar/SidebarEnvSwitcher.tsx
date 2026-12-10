import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, For, Show } from 'solid-js';
import { cn } from '../../../lib/cn';
import { Check, ChevronDown, Laptop } from '../../../primitives/icon';
import {
  registerPopoverOverlayElement,
  setPopoverOverlayActive,
} from '../../../primitives/modal/modal-overlay-bridge';
import {
  clampFloatingPopover,
  POPOVER_ITEM_BASE_CLASS,
  POPOVER_SURFACE_CLASS,
  usePrimitiveTranslate,
} from '../../primitives/shared';

export interface SidebarEnvSwitcherProps {
  readonly envKind: 'local' | 'wsl';
  readonly onToggleEnv: () => void;
}

/** Bottom sidebar environment switcher (Local vs. WSL) with modal-overlay coordination. */
export function SidebarEnvSwitcher(props: SidebarEnvSwitcherProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [envMenuOpen, setEnvMenuOpen] = createSignal(false);
  const [envMenuEl, setEnvMenuEl] = createSignal<HTMLDivElement>();
  let envRootEl: HTMLDivElement | undefined;

  createEffect(
    () => ({ open: envMenuOpen(), el: envMenuEl() }),
    ({ open, el }) => {
      if (!open) {
        setEnvMenuEl(undefined);
        return;
      }
      let unreg: (() => void) | undefined;
      if (el) {
        setPopoverOverlayActive(true);
        unreg = registerPopoverOverlayElement(el);
      }
      const onPointerDown = (ev: PointerEvent): void => {
        const target = ev.target;
        if (target instanceof Node && envRootEl?.contains(target)) return;
        setEnvMenuOpen(false);
      };
      const onKeyDown = (ev: KeyboardEvent): void => {
        if (ev.key === 'Escape') setEnvMenuOpen(false);
      };
      document.addEventListener('pointerdown', onPointerDown);
      document.addEventListener('keydown', onKeyDown);
      return () => {
        document.removeEventListener('pointerdown', onPointerDown);
        document.removeEventListener('keydown', onKeyDown);
        if (unreg) {
          unreg();
          setPopoverOverlayActive(false);
        }
      };
    },
  );

  return (
    <div
      ref={(el) => {
        envRootEl = el;
      }}
      class="relative mt-auto pt-2 shrink-0"
    >
      <Show when={envMenuOpen()}>
        <div
          ref={(el) => {
            setEnvMenuEl(el);
            clampFloatingPopover(el);
          }}
          role="menu"
          aria-label={t('shell.env.switchLabel')}
          class={`absolute bottom-full left-0 right-0 mb-2 ${POPOVER_SURFACE_CLASS}`}
        >
          <For each={['local', 'wsl'] as const}>
            {(kind) => (
              <button
                type="button"
                role="menuitemradio"
                aria-checked={props.envKind === kind ? 'true' : 'false'}
                onClick={() => {
                  if (kind !== props.envKind) props.onToggleEnv();
                  setEnvMenuOpen(false);
                }}
                class={cn(POPOVER_ITEM_BASE_CLASS, {
                  'bg-element-fill-selected text-fg-primary': props.envKind === kind,
                  'bg-transparent text-fg-secondary hover:bg-element-fill-hover hover:text-fg-primary':
                    props.envKind !== kind,
                })}
              >
                <span class="inline-flex items-center gap-2">
                  <Laptop class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>{kind === 'wsl' ? t('shell.env.wsl') : t('shell.env.local')}</span>
                </span>
                <Show when={props.envKind === kind}>
                  <Check
                    class="stroke-icon w-4 h-4 text-status-success-fg shrink-0"
                    aria-hidden="true"
                  />
                </Show>
              </button>
            )}
          </For>
        </div>
      </Show>

      <div class="rounded-control border border-solid border-border-subtle bg-bg-elevated p-1 flex items-center">
        <button
          type="button"
          aria-haspopup="menu"
          aria-expanded={envMenuOpen() ? 'true' : 'false'}
          aria-label={t('shell.env.switchLabel')}
          onClick={() => setEnvMenuOpen((prev) => !prev)}
          class="flex-1 min-w-0 flex items-center justify-between gap-2 px-2 py-1 rounded-control border-0 bg-transparent hover:bg-element-fill-hover text-caption font-label text-fg-primary cursor-pointer focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring"
        >
          <span class="inline-flex items-center gap-2 min-w-0">
            <Laptop class="stroke-icon w-3.5 h-3.5 text-fg-secondary shrink-0" aria-hidden="true" />
            <span class="truncate">
              {props.envKind === 'wsl' ? t('shell.env.wsl') : t('shell.env.local')}
            </span>
            <span
              class="w-1.5 h-1.5 rounded-pill bg-status-success-fg shrink-0"
              aria-hidden="true"
            />
          </span>
          <ChevronDown
            class="ura-chevron stroke-icon w-3.5 h-3.5 text-fg-muted shrink-0"
            data-open={envMenuOpen() ? 'true' : undefined}
            aria-hidden="true"
          />
        </button>
      </div>
    </div>
  );
}
