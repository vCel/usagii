import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, createUniqueId, For, flush, Show } from 'solid-js';
import {
  clampFloatingPopover,
  POPOVER_SECTION_LABEL_CLASS,
  POPOVER_SURFACE_CLASS,
} from '../../components/primitives/shared';
import { cn } from '../../lib/cn';
import type { createPreviewTabSession } from '../../lib/preview-tab-session';
import { UnstyledButton, type UnstyledButtonProps } from '../../primitives/controls/UnstyledButton';
import {
  Code,
  Ellipsis,
  ExternalLink,
  Maximize2,
  RefreshCw,
  RotateCcw,
  Search,
  Smartphone,
  Trash2 as Trash,
  ZoomIn,
  ZoomOut,
} from '../../primitives/icon';
import {
  registerPopoverOverlayElement,
  setPopoverOverlayActive,
} from '../../primitives/modal/modal-overlay-bridge';
import { createPopoverBloom, PopoverPortal } from '../../primitives/overlay/PopoverPortal';

type PreviewTabSession = ReturnType<typeof createPreviewTabSession>;

export interface BrowserOverflowLabels {
  readonly menu: string;
  readonly devtools: string;
  readonly zoomIn: string;
  readonly zoomOut: string;
  readonly zoomReset: string;
  readonly hardReload: string;
  readonly clearData: string;
  readonly clearDataNote: string;
  readonly find: string;
  readonly theme: string;
  readonly themeLight: string;
  readonly themeDark: string;
  readonly themeSystem: string;
  readonly device: string;
  readonly deviceRotate: string;
  readonly openExternal: string;
}

/** Secondary browser controls for the active tab and shared preview profile. */
export function BrowserOverflowMenu(props: {
  readonly session: PreviewTabSession;
  readonly labels: BrowserOverflowLabels;
  readonly narrow: boolean;
  readonly onOpenFind: () => void;
  readonly device?: {
    readonly options: ReadonlyArray<{ readonly id: string; readonly label: string }>;
    readonly value: string;
    readonly canRotate?: boolean;
    readonly onSelect: (id: string) => void;
    readonly onRotate: () => void;
  };
}): JSX.Element {
  const menuId = createUniqueId();
  const [isOpen, setOpen] = createSignal(false);
  const bloom = createPopoverBloom(isOpen);
  const [activeItem, setActiveItem] = createSignal<HTMLButtonElement>();
  const [menuEl, setMenuEl] = createSignal<HTMLDivElement>();
  let rootEl: HTMLDivElement | undefined;
  let triggerEl: HTMLButtonElement | undefined;

  const items = () =>
    Array.from(
      menuEl()?.querySelectorAll<HTMLButtonElement>(
        'button[role="menuitem"]:not(:disabled), button[role="menuitemradio"]:not(:disabled)',
      ) ?? [],
    );

  function closeMenu(restoreFocus: boolean): void {
    setOpen(false);
    setActiveItem(undefined);
    if (restoreFocus) triggerEl?.focus();
  }

  function openMenu(focusTarget: 'none' | 'first' | 'last'): void {
    flush(() => setOpen(true));
    const target = items().at(focusTarget === 'last' ? -1 : 0);
    setActiveItem(target);
    if (focusTarget !== 'none') target?.focus();
  }

  function handleTriggerKeyDown(event: KeyboardEvent): void {
    switch (event.key) {
      case 'ArrowDown':
      case 'Enter':
      case ' ':
        event.preventDefault();
        openMenu('first');
        break;
      case 'ArrowUp':
        event.preventDefault();
        openMenu('last');
        break;
      case 'Escape':
        if (isOpen()) {
          event.preventDefault();
          event.stopPropagation();
          closeMenu(true);
        }
        break;
    }
  }

  function handleMenuKeyDown(event: KeyboardEvent): void {
    if (!isOpen()) return;
    const buttons = items();
    const current = activeItem();
    const index = current ? buttons.indexOf(current) : -1;
    let target: HTMLButtonElement | undefined;
    switch (event.key) {
      case 'ArrowDown':
        target = buttons[(index + 1) % buttons.length];
        break;
      case 'ArrowUp':
        target = buttons[index <= 0 ? buttons.length - 1 : index - 1];
        break;
      case 'Home':
        target = buttons[0];
        break;
      case 'End':
        target = buttons.at(-1);
        break;
      case 'Escape':
        event.preventDefault();
        event.stopPropagation();
        closeMenu(true);
        return;
      default:
        return;
    }
    event.preventDefault();
    target?.focus();
  }

  createEffect(
    () => [bloom.present(), menuEl()] as const,
    ([present, el]) => {
      if (!present) {
        if (el && !el.isConnected) setMenuEl(undefined);
        return undefined;
      }
      if (!el) return undefined;
      setPopoverOverlayActive(true);
      const unregister = registerPopoverOverlayElement(el);
      return () => {
        unregister();
        setPopoverOverlayActive(false);
      };
    },
  );

  createEffect(isOpen, (open) => {
    if (!open) return undefined;
    const handlePointerDown = (event: PointerEvent): void => {
      if (
        event.target instanceof Node &&
        (rootEl?.contains(event.target) || menuEl()?.contains(event.target))
      ) {
        return;
      }
      closeMenu(false);
    };
    const handleWindowBlur = (): void => {
      closeMenu(false);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('blur', handleWindowBlur);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('blur', handleWindowBlur);
    };
  });

  function setZoom(delta?: number): void {
    const tab = props.session.activeTab();
    if (!tab) return;
    const zoom = delta === undefined ? 1 : Math.min(2, Math.max(0.5, tab.zoom + delta));
    void props.session.setZoom(tab.tabId, zoom);
  }

  function openExternal(): void {
    const tab = props.session.activeTab();
    if (tab) void props.session.openExternal(tab.url);
  }

  function Item(item: {
    readonly label: string;
    readonly icon?: JSX.Element;
    readonly shortcut?: string;
    readonly danger?: boolean;
    readonly checked?: boolean;
    readonly disabled?: boolean;
    readonly onSelect: () => void;
  }): JSX.Element {
    let button: HTMLButtonElement | undefined;

    function select(): void {
      if (!isOpen()) return;
      closeMenu(true);
      item.onSelect();
    }

    const content = (
      <span class="inline-flex items-center gap-2 min-w-0">
        <Show when={item.icon}>
          <span
            aria-hidden="true"
            class={cn('inline-flex shrink-0', {
              'text-fg-secondary': !item.danger,
              'text-safety-error-fg': Boolean(item.danger),
            })}
          >
            {item.icon}
          </span>
        </Show>
        <span class="truncate">{item.label}</span>
      </span>
    );

    const buttonProps = {
      get tabindex() {
        return button === activeItem() && button !== undefined ? 0 : -1;
      },
      'aria-label': item.label,
      disabled: item.disabled,
      // `UnstyledButton` owns `class` (its recipe); state classes go through its `classList` prop.
      get classList() {
        return {
          'text-fg-primary': !item.danger,
          'ura-danger-item text-safety-error-fg': Boolean(item.danger),
          'bg-element-fill-selected': item.checked === true,
          'bg-transparent': item.checked !== true,
        };
      },
      onFocus: (event) => {
        if (isOpen()) setActiveItem(event.currentTarget);
      },
      onClick: select,
      onKeyDown: (event) => {
        if (isOpen() && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          select();
        }
      },
    } satisfies UnstyledButtonProps;

    return (
      <Show
        when={item.checked === undefined}
        fallback={
          <UnstyledButton
            ref={(el) => {
              button = el;
            }}
            type="button"
            role="menuitemradio"
            aria-checked={item.checked ? 'true' : 'false'}
            variant="cascade-menu-item"
            {...buttonProps}
          >
            {content}
            <Show when={item.checked}>
              <span aria-hidden="true">✓</span>
            </Show>
          </UnstyledButton>
        }
      >
        <UnstyledButton
          ref={(el) => {
            button = el;
          }}
          type="button"
          role="menuitem"
          variant="cascade-menu-item"
          {...buttonProps}
        >
          {content}
          <Show when={item.shortcut}>
            {(shortcut) => (
              <span aria-hidden="true" class="ura-menu-shortcut font-code text-fg-muted shrink-0">
                {shortcut()}
              </span>
            )}
          </Show>
        </UnstyledButton>
      </Show>
    );
  }

  return (
    <div ref={rootEl} class="relative inline-flex flex-col items-start gap-2 font-ui">
      <UnstyledButton
        ref={(el) => {
          triggerEl = el;
        }}
        type="button"
        aria-label={props.labels.menu}
        title={props.labels.menu}
        aria-haspopup="menu"
        aria-expanded={isOpen() ? 'true' : 'false'}
        aria-controls={isOpen() ? menuId : undefined}
        variant="toolbar-menu-trigger"
        onClick={() => (isOpen() ? closeMenu(false) : openMenu('none'))}
        onKeyDown={handleTriggerKeyDown}
      >
        <Ellipsis aria-hidden="true" class="size-4 shrink-0 stroke-icon" />
      </UnstyledButton>
      <PopoverPortal
        open={isOpen()}
        bloom={bloom}
        anchorEl={() => triggerEl}
        panelEl={menuEl}
        placement="down"
        align="end"
      >
        <div
          ref={(el) => {
            setMenuEl(el);
            clampFloatingPopover(el);
          }}
          id={menuId}
          role="menu"
          data-placement="down"
          data-align="end"
          aria-label={props.labels.menu}
          class={`ura-popover-portal-surface min-w-sidebar whitespace-nowrap ${POPOVER_SURFACE_CLASS}`}
          onKeyDown={handleMenuKeyDown}
        >
          <Item
            label={props.labels.openExternal}
            shortcut="Ctrl+Enter"
            icon={<ExternalLink aria-hidden="true" class="size-4 shrink-0 stroke-icon" />}
            onSelect={openExternal}
          />
          <div aria-hidden="true" class="my-1 mx-1 ura-divider-b" />
          <Item
            label={props.labels.devtools}
            shortcut="F12"
            icon={<Code aria-hidden="true" class="size-4 shrink-0 stroke-icon" />}
            onSelect={() => {
              const tabId = props.session.activeTabId();
              if (tabId) void props.session.openDevtools(tabId);
            }}
          />
          <div aria-hidden="true" class="my-1 mx-1 ura-divider-b" />
          <Item
            label={props.labels.zoomIn}
            shortcut="Ctrl +"
            icon={<ZoomIn aria-hidden="true" class="size-4 shrink-0 stroke-icon" />}
            onSelect={() => setZoom(0.1)}
          />
          <Item
            label={props.labels.zoomOut}
            shortcut="Ctrl −"
            icon={<ZoomOut aria-hidden="true" class="size-4 shrink-0 stroke-icon" />}
            onSelect={() => setZoom(-0.1)}
          />
          <Item
            label={props.labels.zoomReset}
            shortcut="Ctrl 0"
            icon={<Maximize2 aria-hidden="true" class="size-4 shrink-0 stroke-icon" />}
            onSelect={() => setZoom()}
          />
          <div aria-hidden="true" class="my-1 mx-1 ura-divider-b" />
          <Item
            label={props.labels.hardReload}
            shortcut="Ctrl+Shift+R"
            icon={<RefreshCw aria-hidden="true" class="size-4 shrink-0 stroke-icon" />}
            onSelect={() => {
              const tabId = props.session.activeTabId();
              if (tabId) void props.session.hardReload(tabId);
            }}
          />
          <Item
            label={props.labels.find}
            shortcut="Ctrl+F"
            icon={<Search aria-hidden="true" class="size-4 shrink-0 stroke-icon" />}
            onSelect={() => props.onOpenFind()}
          />
          <Item
            label={props.labels.clearData}
            danger
            icon={<Trash aria-hidden="true" class="size-4 shrink-0 stroke-icon" />}
            onSelect={() => void props.session.clearData()}
          />
          <Show when={props.narrow ? props.device : undefined}>
            {(device) => (
              <fieldset class="m-0 flex min-w-0 flex-col gap-0 border-0 p-0 pb-1 ura-divider-b">
                <legend class={POPOVER_SECTION_LABEL_CLASS}>{props.labels.device}</legend>
                <For each={device().options}>
                  {(option) => (
                    <Item
                      label={option.label}
                      icon={<Smartphone aria-hidden="true" class="size-4 shrink-0 stroke-icon" />}
                      checked={device().value === option.id}
                      onSelect={() => device().onSelect(option.id)}
                    />
                  )}
                </For>
                <Item
                  label={props.labels.deviceRotate}
                  disabled={device().canRotate === false}
                  icon={<RotateCcw aria-hidden="true" class="size-4 shrink-0 stroke-icon" />}
                  onSelect={() => device().onRotate()}
                />
              </fieldset>
            )}
          </Show>
        </div>
      </PopoverPortal>
    </div>
  );
}
