import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import type { JSX } from '@solidjs/web';
import { PrimitiveI18nProvider } from '../src/components/primitives/shared';
import { CATALOGS, createI18n } from '../src/i18n/catalog';
import type { SupportedLocale } from '../src/i18n/types';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';

const TOOLTIP_MODULE = '../src/components/primitives/Tooltip';
const MENU_MODULE = '../src/components/primitives/Menu';
const SHEET_MODULE = '../src/components/primitives/Sheet';
const DIALOG_MODULE = '../src/components/primitives/Dialog';

interface TooltipTriggerProps {
  readonly 'aria-describedby': string | undefined;
  readonly onMouseEnter: () => void;
  readonly onMouseLeave: () => void;
  readonly onFocus: () => void;
  readonly onBlur: () => void;
}

interface TooltipProps {
  readonly id?: string;
  readonly content: JSX.Element;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly loadingText?: string;
  readonly error?: string;
  readonly defaultOpen?: boolean;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly locale?: SupportedLocale;
  readonly children: (triggerProps: TooltipTriggerProps) => JSX.Element;
}

interface TooltipModule {
  readonly Tooltip: (props: TooltipProps) => JSX.Element;
}

interface MenuItem {
  readonly id: string;
  readonly label: JSX.Element;
  readonly shortcut?: string;
  readonly danger?: boolean;
  readonly disabled?: boolean;
  readonly onSelect?: () => void;
}

interface MenuProps {
  readonly id?: string;
  readonly label: JSX.Element;
  readonly items: readonly MenuItem[];
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly loadingText?: string;
  readonly error?: string;
  readonly open?: boolean;
  readonly defaultOpen?: boolean;
  readonly locale?: SupportedLocale;
  readonly onOpenChange?: (open: boolean) => void;
}

interface MenuModule {
  readonly Menu: (props: MenuProps) => JSX.Element;
}

interface OverlayPanelProps {
  readonly id?: string;
  readonly open: boolean;
  readonly title: JSX.Element;
  readonly description?: JSX.Element;
  readonly closeLabel?: string;
  readonly triggerEl?: HTMLElement | null;
  readonly closeOnEscape?: boolean;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly loadingText?: string;
  readonly error?: string;
  readonly locale?: SupportedLocale;
  readonly onClose: () => void;
  readonly actions?: JSX.Element;
  readonly children?: JSX.Element;
}

interface SheetModule {
  readonly Sheet: (props: OverlayPanelProps) => JSX.Element;
}

interface DialogModule {
  readonly Dialog: (props: OverlayPanelProps) => JSX.Element;
}

const FROSTED_BASE_CLASSES = [
  'bg-glass-floating-bg',
  'backdrop-blur-glass-floating',
  'backdrop-saturate-glass-floating',
  'border-glass-hairline',
  'shadow-floating',
] as const;

const FROSTED_FLOATING_CLASSES = [...FROSTED_BASE_CLASSES, 'rounded-floating'] as const;
const FROSTED_TOOLTIP_CLASSES = [...FROSTED_BASE_CLASSES, 'rounded-row'] as const;
const FROSTED_PANEL_CLASSES = [...FROSTED_BASE_CLASSES, 'rounded-panel'] as const;

const SAFETY_ERROR_TOOLTIP_CLASSES = [
  'bg-safety-error-bg',
  'border-safety-error-border',
  'text-safety-error-fg',
  'backdrop-blur-safety',
] as const;

function hasClassToken(element: Element, token: string): boolean {
  const raw = element.getAttribute('class') ?? '';
  return raw.split(/\s+/).includes(token);
}

function expectClasses(element: Element, tokens: readonly string[]): void {
  for (const token of tokens) {
    expect(hasClassToken(element, token), `expected class "${token}" on <${element.tagName}>`).toBe(
      true,
    );
  }
}

function requireItem(items: readonly HTMLButtonElement[], index: number): HTMLButtonElement {
  const item = items[index];
  if (!item) {
    throw new Error(`Expected menuitem at index ${index}`);
  }
  return item;
}

function spyDialogShowModal(): { readonly calls: () => number; readonly restore: () => void } {
  const dialogCtor = (
    window as unknown as {
      HTMLDialogElement?: { prototype?: { showModal?: (...args: unknown[]) => unknown } };
    }
  ).HTMLDialogElement;
  const proto = dialogCtor?.prototype;
  if (!proto || typeof proto.showModal !== 'function') {
    return {
      calls: () => 0,
      restore: () => {},
    };
  }
  const original = proto.showModal;
  let count = 0;
  proto.showModal = function trackedShowModal(...args: unknown[]): unknown {
    count += 1;
    return original.apply(this, args);
  };
  return {
    calls: () => count,
    restore: () => {
      proto.showModal = original;
    },
  };
}

afterEach(() => {
  document.documentElement.lang = 'en';
  delete document.documentElement.dataset.mode;
  delete document.documentElement.dataset.reducedTransparency;
  delete document.documentElement.dataset.reducedMotion;
});

describe('Tooltip', () => {
  let tooltipMod: TooltipModule;

  beforeAll(async () => {
    tooltipMod = (await import(TOOLTIP_MODULE)) as unknown as TooltipModule;
  });

  test('opens on hover and focus, links aria-describedby only while open, and closes on leave, blur and Escape', () => {
    const changes: boolean[] = [];
    const { getByRole, queryByRole } = render(() => (
      <tooltipMod.Tooltip
        id="cmd-palette-tip"
        content="Open command palette (Ctrl+K)"
        onOpenChange={(next) => {
          changes.push(next);
        }}
      >
        {(triggerProps) => (
          <button type="button" {...triggerProps}>
            Command palette
          </button>
        )}
      </tooltipMod.Tooltip>
    ));

    const trigger = getByRole('button', { name: 'Command palette' });
    expect(queryByRole('tooltip')).toBeNull();
    expect(trigger.getAttribute('aria-describedby')).toBeNull();

    fireEvent.mouseEnter(trigger);
    const hoveredTip = getByRole('tooltip');
    expect(hoveredTip.id).toBe('cmd-palette-tip');
    expect(hoveredTip.textContent).toContain('Open command palette (Ctrl+K)');
    expect(trigger.getAttribute('aria-describedby')).toBe('cmd-palette-tip');
    expectClasses(hoveredTip, FROSTED_TOOLTIP_CLASSES);
    expect(changes).toEqual([true]);

    fireEvent.mouseLeave(trigger);
    expect(queryByRole('tooltip')).toBeNull();
    expect(trigger.getAttribute('aria-describedby')).toBeNull();
    expect(changes).toEqual([true, false]);

    fireEvent.focus(trigger);
    const focusedTip = getByRole('tooltip');
    expect(trigger.getAttribute('aria-describedby')).toBe(focusedTip.id);

    fireEvent.blur(trigger);
    expect(queryByRole('tooltip')).toBeNull();
    expect(trigger.getAttribute('aria-describedby')).toBeNull();

    fireEvent.focus(trigger);
    expect(getByRole('tooltip')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(queryByRole('tooltip')).toBeNull();
    expect(trigger.getAttribute('aria-describedby')).toBeNull();
  });

  test('respects defaultOpen, controlled open, and blocks opening when disabled', () => {
    const [controlledOpen, setControlledOpen] = createSignal(false);
    const controlledChanges: boolean[] = [];

    const controlled = render(() => (
      <tooltipMod.Tooltip
        content="Controlled tooltip"
        open={controlledOpen()}
        onOpenChange={(next) => {
          controlledChanges.push(next);
        }}
      >
        {(triggerProps) => (
          <button type="button" {...triggerProps}>
            Controlled trigger
          </button>
        )}
      </tooltipMod.Tooltip>
    ));

    const controlledTrigger = controlled.getByRole('button', { name: 'Controlled trigger' });
    expect(controlled.queryByRole('tooltip')).toBeNull();
    fireEvent.mouseEnter(controlledTrigger);
    expect(controlledChanges).toEqual([true]);

    setControlledOpen(true);
    const openedTip = controlled.getByRole('tooltip');
    expect(controlledTrigger.getAttribute('aria-describedby')).toBe(openedTip.id);

    setControlledOpen(false);
    expect(controlled.queryByRole('tooltip')).toBeNull();
    controlled.unmount();

    const defaultOpened = render(() => (
      <tooltipMod.Tooltip defaultOpen content="Initially visible hint">
        {(triggerProps) => (
          <button type="button" {...triggerProps}>
            Default open trigger
          </button>
        )}
      </tooltipMod.Tooltip>
    ));

    const defaultTrigger = defaultOpened.getByRole('button', { name: 'Default open trigger' });
    const defaultTip = defaultOpened.getByRole('tooltip');
    expect(defaultTrigger.getAttribute('aria-describedby')).toBe(defaultTip.id);
    fireEvent.keyDown(defaultTrigger, { key: 'Escape' });
    expect(defaultOpened.queryByRole('tooltip')).toBeNull();
    defaultOpened.unmount();

    let disabledCalls = 0;
    const disabledView = render(() => (
      <tooltipMod.Tooltip
        disabled
        content="Hidden when disabled"
        onOpenChange={() => {
          disabledCalls += 1;
        }}
      >
        {(triggerProps) => (
          <button type="button" {...triggerProps}>
            Disabled trigger
          </button>
        )}
      </tooltipMod.Tooltip>
    ));

    const disabledTrigger = disabledView.getByRole('button', { name: 'Disabled trigger' });
    fireEvent.mouseEnter(disabledTrigger);
    fireEvent.focus(disabledTrigger);
    expect(disabledView.queryByRole('tooltip')).toBeNull();
    expect(disabledTrigger.getAttribute('aria-describedby')).toBeNull();
    expect(disabledCalls).toBe(0);
  });

  test('renders safety error tokens on error and PrimitiveStatusNote on loading', () => {
    const errorView = render(() => (
      <tooltipMod.Tooltip
        defaultOpen
        content="Shortcut conflict: Ctrl+K is already assigned."
        error="Shortcut hint unavailable due to conflict."
      >
        {(triggerProps) => (
          <button type="button" {...triggerProps}>
            Conflict trigger
          </button>
        )}
      </tooltipMod.Tooltip>
    ));

    const errorTip = errorView.getByRole('tooltip');
    expectClasses(errorTip, SAFETY_ERROR_TOOLTIP_CLASSES);
    expect(errorView.container.textContent).toContain('Shortcut hint unavailable due to conflict.');
    errorView.unmount();

    const loadingLocalizedView = render(() => (
      <tooltipMod.Tooltip defaultOpen loading locale="ja" content="Checking shortcut binding…">
        {(triggerProps) => (
          <button type="button" {...triggerProps}>
            Loading trigger
          </button>
        )}
      </tooltipMod.Tooltip>
    ));

    const localizedStatus = loadingLocalizedView.getByRole('status');
    expect(localizedStatus.querySelector('svg')).toBeTruthy();
    expect(localizedStatus.textContent).toBe(CATALOGS.ja['primitive.loading']);
    loadingLocalizedView.unmount();

    const loadingTextView = render(() => (
      <tooltipMod.Tooltip
        defaultOpen
        loading
        loadingText="Loading tooltip hint…"
        content="Checking shortcut binding…"
      >
        {(triggerProps) => (
          <button type="button" {...triggerProps}>
            Custom loading trigger
          </button>
        )}
      </tooltipMod.Tooltip>
    ));

    expect(loadingTextView.getByRole('status').textContent).toContain('Loading tooltip hint…');
  });
});

describe('Menu', () => {
  let menuMod: MenuModule;

  beforeAll(async () => {
    menuMod = (await import(MENU_MODULE)) as unknown as MenuModule;
  });

  test('renders pill trigger ARIA, frosted scrollable menu, danger items, and localized empty state', () => {
    const { getByRole, queryByRole, unmount } = render(() => (
      <menuMod.Menu
        id="session-actions-menu"
        label="Session actions"
        items={[
          { id: 'rename', label: 'Rename session', shortcut: 'F2' },
          { id: 'duplicate', label: 'Duplicate thread', shortcut: 'Ctrl+D' },
          { id: 'delete', label: 'Delete session', shortcut: 'Del', danger: true },
        ]}
      />
    ));

    const trigger = getByRole('button', { name: 'Session actions' });
    expect(trigger.getAttribute('type')).toBe('button');
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.getAttribute('aria-controls')).toBeNull();
    expectClasses(trigger, ['rounded-pill', 'ura-pressable']);
    expect(queryByRole('menu')).toBeNull();

    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(trigger.getAttribute('aria-controls')).toBe('session-actions-menu');

    const menu = getByRole('menu');
    expect(menu.id).toBe('session-actions-menu');
    expectClasses(menu, [...FROSTED_FLOATING_CLASSES, 'scrollbar-ura']);

    const items = menu.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]');
    expect(items.length).toBe(3);
    expect(items[0]?.getAttribute('type')).toBe('button');
    expect(items[0]?.tabIndex).toBe(0);
    expect(items[1]?.tabIndex).toBe(-1);
    expect(items[2]?.tabIndex).toBe(-1);
    expect(items[0]?.textContent).toContain('F2');
    if (!items[2]) {
      throw new Error('Expected danger menuitem');
    }
    expect(hasClassToken(items[2], 'text-safety-error-fg')).toBe(true);

    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.getAttribute('aria-controls')).toBeNull();
    expect(queryByRole('menu')).toBeNull();
    unmount();

    const emptyView = render(() => (
      <menuMod.Menu defaultOpen label="Empty actions" locale="zh-Hans" items={[]} />
    ));
    const emptyMenu = emptyView.getByRole('menu');
    expect(emptyMenu.textContent).toContain(CATALOGS['zh-Hans']['primitive.emptyList']);
  });

  test('navigates with keyboard skipping disabled items, restores focus on select/Escape, and closes on outside pointerdown', () => {
    const selected: string[] = [];
    const openChanges: boolean[] = [];

    const { getByRole, queryByRole } = render(() => (
      <div>
        <button type="button">Outside control</button>
        <menuMod.Menu
          label="Session menu"
          onOpenChange={(next) => {
            openChanges.push(next);
          }}
          items={[
            {
              id: 'unavailable',
              label: 'Unavailable',
              disabled: true,
              onSelect: () => {
                selected.push('unavailable');
              },
            },
            {
              id: 'rename',
              label: 'Rename session',
              onSelect: () => {
                selected.push('rename');
              },
            },
            {
              id: 'locked',
              label: 'Locked action',
              disabled: true,
              onSelect: () => {
                selected.push('locked');
              },
            },
            {
              id: 'duplicate',
              label: 'Duplicate thread',
              onSelect: () => {
                selected.push('duplicate');
              },
            },
            {
              id: 'delete',
              label: 'Delete session',
              danger: true,
              onSelect: () => {
                selected.push('delete');
              },
            },
            {
              id: 'archived',
              label: 'Archived',
              disabled: true,
              onSelect: () => {
                selected.push('archived');
              },
            },
          ]}
        />
      </div>
    ));

    const outside = getByRole('button', { name: 'Outside control' });
    const trigger = getByRole('button', { name: 'Session menu' });
    trigger.focus();

    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const menu = getByRole('menu');
    const getItems = () =>
      Array.from(menu.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]'));

    let items = getItems();
    expect(document.activeElement).toBe(requireItem(items, 1));
    expect(requireItem(items, 1).tabIndex).toBe(0);
    expect(requireItem(items, 3).tabIndex).toBe(-1);

    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(requireItem(items, 3));
    expect(requireItem(items, 3).tabIndex).toBe(0);
    expect(requireItem(items, 1).tabIndex).toBe(-1);

    fireEvent.keyDown(menu, { key: 'End' });
    expect(document.activeElement).toBe(requireItem(items, 4));
    expect(requireItem(items, 4).tabIndex).toBe(0);

    fireEvent.keyDown(menu, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(requireItem(items, 3));

    fireEvent.keyDown(menu, { key: 'Home' });
    expect(document.activeElement).toBe(requireItem(items, 1));

    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(queryByRole('menu')).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
    expect(selected).toEqual([]);

    fireEvent.keyDown(trigger, { key: 'ArrowUp' });
    const menuAfterUp = getByRole('menu');
    items = Array.from(menuAfterUp.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]'));
    const lastEnabledItem = requireItem(items, 4);
    expect(document.activeElement).toBe(lastEnabledItem);

    fireEvent.keyDown(lastEnabledItem, { key: 'Enter' });
    expect(selected).toEqual(['delete']);
    expect(queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);

    fireEvent.keyDown(trigger, { key: 'Enter' });
    const menuAfterEnter = getByRole('menu');
    items = Array.from(
      menuAfterEnter.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]'),
    );
    const firstEnabledItem = requireItem(items, 1);
    expect(document.activeElement).toBe(firstEnabledItem);

    fireEvent.keyDown(firstEnabledItem, { key: ' ' });
    expect(selected).toEqual(['delete', 'rename']);
    expect(queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);

    fireEvent.keyDown(trigger, { key: ' ' });
    expect(getByRole('menu')).toBeTruthy();

    fireEvent.pointerDown(outside);
    expect(queryByRole('menu')).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(openChanges[openChanges.length - 1]).toBe(false);
  });

  test('verifies disabled, loading, error, and controlled open states', () => {
    let disabledSelectCalls = 0;
    const disabledView = render(() => (
      <menuMod.Menu
        disabled
        label="Disabled actions"
        items={[
          {
            id: 'a',
            label: 'Action A',
            onSelect: () => {
              disabledSelectCalls += 1;
            },
          },
        ]}
      />
    ));

    const disabledTrigger = disabledView.getByRole('button', { name: 'Disabled actions' });
    expect(disabledTrigger.hasAttribute('disabled')).toBe(true);
    fireEvent.click(disabledTrigger);
    fireEvent.keyDown(disabledTrigger, { key: 'Enter' });
    fireEvent.keyDown(disabledTrigger, { key: 'ArrowDown' });
    expect(disabledView.queryByRole('menu')).toBeNull();
    expect(disabledSelectCalls).toBe(0);
    disabledView.unmount();

    const loadingErrorView = render(() => (
      <menuMod.Menu
        defaultOpen
        loading
        loadingText="Loading menu actions…"
        error="Action list is out of sync."
        label="Status actions"
        items={[
          {
            id: 'disabled-row',
            label: 'Disabled row',
            disabled: true,
            onSelect: () => {
              disabledSelectCalls += 1;
            },
          },
        ]}
      />
    ));

    const disabledItem = loadingErrorView.getByRole('menuitem', { name: 'Disabled row' });
    expect(disabledItem.hasAttribute('disabled')).toBe(true);
    fireEvent.click(disabledItem);
    expect(disabledSelectCalls).toBe(0);

    const status = loadingErrorView.getByRole('status');
    expect(status.querySelector('svg')).toBeTruthy();
    expect(status.textContent).toContain('Loading menu actions…');

    const alert = loadingErrorView.getByRole('alert');
    expect(alert.textContent).toContain('Action list is out of sync.');
    expect(hasClassToken(alert, 'border-safety-error-border')).toBe(true);
    loadingErrorView.unmount();

    const [isOpen, setIsOpen] = createSignal(false);
    const controlledView = render(() => (
      <menuMod.Menu
        open={isOpen()}
        onOpenChange={(next) => {
          setIsOpen(next);
        }}
        label="Controlled menu"
        items={[{ id: 'one', label: 'One' }]}
      />
    ));

    expect(controlledView.queryByRole('menu')).toBeNull();
    fireEvent.click(controlledView.getByRole('button', { name: 'Controlled menu' }));
    expect(controlledView.getByRole('menu')).toBeTruthy();
  });
});

describe('Sheet', () => {
  let sheetMod: SheetModule;

  beforeAll(async () => {
    sheetMod = (await import(SHEET_MODULE)) as unknown as SheetModule;
  });

  test('renders non-modal frosted <dialog open>, scrollable scrollbar-ura body, ARIA links, and 4-locale Close label', () => {
    const showModalSpy = spyDialogShowModal();
    try {
      const i18n = createI18n('en');
      const [open, setOpen] = createSignal(false);

      const { container, getByRole, queryByRole } = render(() => (
        <PrimitiveI18nProvider i18n={i18n}>
          <sheetMod.Sheet
            id="inspector-sheet"
            open={open()}
            title="Session inspector"
            description="Inspect branch and worktree metadata."
            onClose={() => {
              setOpen(false);
            }}
            actions={<button type="button">Refresh inspector</button>}
          >
            <p>Worktree clean</p>
          </sheetMod.Sheet>
        </PrimitiveI18nProvider>
      ));

      expect(queryByRole('dialog')).toBeNull();
      expect(container.querySelector('dialog[open]')).toBeNull();

      setOpen(true);
      const dialog = container.querySelector('dialog[open]');
      if (!dialog) {
        throw new Error('Expected open <dialog> for Sheet');
      }
      expect(showModalSpy.calls()).toBe(0);
      expect(dialog.getAttribute('aria-modal')).toBe('false');
      expectClasses(dialog, FROSTED_PANEL_CLASSES);

      const labelledBy = dialog.getAttribute('aria-labelledby');
      expect(labelledBy).toBeTruthy();
      expect(labelledBy ? document.getElementById(labelledBy)?.textContent : null).toContain(
        'Session inspector',
      );

      const describedBy = dialog.getAttribute('aria-describedby');
      expect(describedBy).toBeTruthy();
      expect(describedBy ? document.getElementById(describedBy)?.textContent : null).toContain(
        'Inspect branch and worktree metadata.',
      );

      const scrollBody = dialog.querySelector('.scrollbar-ura');
      expect(scrollBody).toBeTruthy();
      expect(dialog.textContent).toContain('Worktree clean');
      expect(getByRole('button', { name: 'Refresh inspector' })).toBeTruthy();

      for (const locale of ['en', 'zh-Hans', 'zh-Hant', 'ja'] as const) {
        i18n.setLocale(locale);
        const closeText = CATALOGS[locale]['primitive.close'];
        const closeButton = Array.from(dialog.querySelectorAll('button')).find(
          (btn) =>
            btn.textContent?.includes(closeText) ||
            btn.getAttribute('aria-label')?.includes(closeText),
        );
        expect(closeButton, `expected localized Sheet close button for ${locale}`).toBeTruthy();
      }
    } finally {
      showModalSpy.restore();
    }

    const noDescView = render(() => (
      <sheetMod.Sheet open title="Minimal sheet" closeLabel="Dismiss sheet" onClose={() => {}} />
    ));
    const minimalDialog = noDescView.container.querySelector('dialog[open]');
    expect(minimalDialog?.getAttribute('aria-describedby')).toBeNull();
    expect(noDescView.getByRole('button', { name: 'Dismiss sheet' })).toBeTruthy();
  });

  test('dismisses on Escape and Close button with focus restoration and respects closeOnEscape=false', () => {
    const [open, setOpen] = createSignal(false);
    let closeCount = 0;
    let triggerButton: HTMLButtonElement | undefined;

    const { getByRole } = render(() => (
      <div>
        <button
          type="button"
          ref={(el) => {
            triggerButton = el;
          }}
          onClick={() => {
            setOpen(true);
          }}
        >
          Open inspector
        </button>
        <sheetMod.Sheet
          open={open()}
          title="Session inspector"
          triggerEl={triggerButton ?? null}
          onClose={() => {
            closeCount += 1;
            setOpen(false);
          }}
        >
          <button type="button">Inside sheet</button>
        </sheetMod.Sheet>
      </div>
    ));

    const trigger = getByRole('button', { name: 'Open inspector' });
    trigger.focus();
    fireEvent.click(trigger);

    const insideBtn = getByRole('button', { name: 'Inside sheet' });
    insideBtn.focus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(closeCount).toBe(1);
    expect(open()).toBe(false);
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);
    const closeBtn = getByRole('button', { name: CATALOGS.en['primitive.close'] });
    fireEvent.click(closeBtn);
    expect(closeCount).toBe(2);
    expect(open()).toBe(false);
    expect(document.activeElement).toBe(trigger);

    const [implicitOpen, setImplicitOpen] = createSignal(false);
    let implicitTrigger!: HTMLButtonElement;
    const implicitView = render(() => (
      <div>
        <button
          type="button"
          ref={(el) => {
            implicitTrigger = el;
          }}
        >
          Prior focus target
        </button>
        <sheetMod.Sheet
          open={implicitOpen()}
          title="Implicit restore sheet"
          onClose={() => {
            setImplicitOpen(false);
          }}
        >
          <button type="button">Sheet action</button>
        </sheetMod.Sheet>
      </div>
    ));

    implicitTrigger.focus();
    setImplicitOpen(true);
    implicitView.getByRole('button', { name: 'Sheet action' }).focus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(implicitOpen()).toBe(false);
    expect(document.activeElement).toBe(implicitTrigger);
    implicitView.unmount();

    let blockedCloseCalls = 0;
    render(() => (
      <sheetMod.Sheet
        open
        closeOnEscape={false}
        title="Pinned sheet"
        onClose={() => {
          blockedCloseCalls += 1;
        }}
      />
    ));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(blockedCloseCalls).toBe(0);
  });

  test('renders disabled, loading, and error states', () => {
    const { container, getByRole } = render(() => (
      <sheetMod.Sheet
        open
        disabled
        loading
        loadingText="Loading inspector details…"
        error="Inspector could not read file metadata."
        title="Session inspector"
        onClose={() => {}}
      />
    ));

    const dialog = container.querySelector('dialog[open]');
    expect(dialog?.getAttribute('aria-disabled')).toBe('true');

    const status = getByRole('status');
    expect(status.querySelector('svg')).toBeTruthy();
    expect(status.textContent).toContain('Loading inspector details…');

    const alert = getByRole('alert');
    expect(alert.textContent).toContain('Inspector could not read file metadata.');
    expect(hasClassToken(alert, 'border-safety-error-border')).toBe(true);
  });

  test('R9 non-blocking streaming: never blocks concurrent reactive streaming updates or background workspace clicks while open', () => {
    const [streamText, setStreamText] = createSignal('chunk-0');
    const [open, setOpen] = createSignal(true);
    let workspaceClicks = 0;
    let closeCalls = 0;

    const { container, getByRole, getByTestId } = render(() => (
      <div>
        <section data-testid="workspace">
          <p data-testid="stream-output">{streamText()}</p>
          <button
            type="button"
            onClick={() => {
              workspaceClicks += 1;
            }}
          >
            Workspace action
          </button>
        </section>
        <sheetMod.Sheet
          open={open()}
          title="Live inspector"
          onClose={() => {
            closeCalls += 1;
            setOpen(false);
          }}
        >
          <p>Inspector stays non-modal while tokens stream.</p>
        </sheetMod.Sheet>
      </div>
    ));

    const dialog = container.querySelector('dialog[open]');
    const workspace = getByTestId('workspace');
    const streamOutput = getByTestId('stream-output');
    const workspaceButton = getByRole('button', { name: 'Workspace action' });

    expect(dialog).toBeTruthy();
    expect(dialog?.getAttribute('aria-modal')).toBe('false');
    expect(document.querySelectorAll('[inert]').length).toBe(0);
    expect(workspace.hasAttribute('inert')).toBe(false);
    expect(workspaceButton.hasAttribute('inert')).toBe(false);

    setStreamText('chunk-0 chunk-1');
    expect(streamOutput.textContent).toBe('chunk-0 chunk-1');
    expect(container.querySelector('dialog[open]')).toBe(dialog);

    setStreamText('chunk-0 chunk-1 chunk-2');
    expect(streamOutput.textContent).toBe('chunk-0 chunk-1 chunk-2');

    fireEvent.click(workspaceButton);
    fireEvent.click(workspaceButton);
    expect(workspaceClicks).toBe(2);
    expect(closeCalls).toBe(0);
    expect(open()).toBe(true);
    expect(container.querySelector('dialog[open]')).toBe(dialog);

    document.documentElement.dataset.reducedTransparency = 'true';
    document.documentElement.dataset.mode = 'hc';
    setStreamText('chunk-0 chunk-1 chunk-2 chunk-3');
    expect(streamOutput.textContent).toBe('chunk-0 chunk-1 chunk-2 chunk-3');
    expect(container.querySelector('dialog[open]')).toBe(dialog);
  });
});

describe('Dialog', () => {
  let dialogMod: DialogModule;

  beforeAll(async () => {
    dialogMod = (await import(DIALOG_MODULE)) as unknown as DialogModule;
  });

  test('renders non-modal frosted <dialog open>, ARIA links, actions, and 4-locale Close label', () => {
    const showModalSpy = spyDialogShowModal();
    try {
      const i18n = createI18n('en');
      const [open, setOpen] = createSignal(false);

      const { container, getByRole, queryByRole } = render(() => (
        <PrimitiveI18nProvider i18n={i18n}>
          <dialogMod.Dialog
            id="apply-theme-dialog"
            open={open()}
            title="Apply imported theme"
            description="Review the contrast report before switching the active theme."
            onClose={() => {
              setOpen(false);
            }}
            actions={<button type="button">Apply theme</button>}
          >
            <p>All required contrast ratios checked.</p>
          </dialogMod.Dialog>
        </PrimitiveI18nProvider>
      ));

      expect(queryByRole('dialog')).toBeNull();
      expect(container.querySelector('dialog[open]')).toBeNull();

      setOpen(true);
      const dialog = container.querySelector('dialog[open]');
      if (!dialog) {
        throw new Error('Expected open <dialog> for Dialog');
      }
      expect(showModalSpy.calls()).toBe(0);
      expect(dialog.getAttribute('aria-modal')).toBe('false');
      expectClasses(dialog, FROSTED_PANEL_CLASSES);

      const labelledBy = dialog.getAttribute('aria-labelledby');
      expect(labelledBy).toBeTruthy();
      expect(labelledBy ? document.getElementById(labelledBy)?.textContent : null).toContain(
        'Apply imported theme',
      );

      const describedBy = dialog.getAttribute('aria-describedby');
      expect(describedBy).toBeTruthy();
      expect(describedBy ? document.getElementById(describedBy)?.textContent : null).toContain(
        'Review the contrast report before switching the active theme.',
      );

      expect(dialog.textContent).toContain('All required contrast ratios checked.');
      expect(getByRole('button', { name: 'Apply theme' })).toBeTruthy();

      for (const locale of ['en', 'zh-Hans', 'zh-Hant', 'ja'] as const) {
        i18n.setLocale(locale);
        const closeText = CATALOGS[locale]['primitive.close'];
        const closeButton = Array.from(dialog.querySelectorAll('button')).find(
          (btn) =>
            btn.textContent?.includes(closeText) ||
            btn.getAttribute('aria-label')?.includes(closeText),
        );
        expect(closeButton, `expected localized Dialog close button for ${locale}`).toBeTruthy();
      }
    } finally {
      showModalSpy.restore();
    }

    const noDescView = render(() => (
      <dialogMod.Dialog open title="Quick confirm" closeLabel="Cancel dialog" onClose={() => {}} />
    ));
    const minimalDialog = noDescView.container.querySelector('dialog[open]');
    expect(minimalDialog?.getAttribute('aria-describedby')).toBeNull();
    expect(noDescView.getByRole('button', { name: 'Cancel dialog' })).toBeTruthy();
  });

  test('dismisses on Escape and Close button with focus restoration and respects closeOnEscape=false', () => {
    const [open, setOpen] = createSignal(false);
    let closeCount = 0;
    let triggerButton: HTMLButtonElement | undefined;

    const { getByRole } = render(() => (
      <div>
        <button
          type="button"
          ref={(el) => {
            triggerButton = el;
          }}
          onClick={() => {
            setOpen(true);
          }}
        >
          Open dialog
        </button>
        <dialogMod.Dialog
          open={open()}
          title="Apply imported theme"
          triggerEl={triggerButton ?? null}
          onClose={() => {
            closeCount += 1;
            setOpen(false);
          }}
        >
          <button type="button">Dialog body button</button>
        </dialogMod.Dialog>
      </div>
    ));

    const trigger = getByRole('button', { name: 'Open dialog' });
    trigger.focus();
    fireEvent.click(trigger);

    const insideBtn = getByRole('button', { name: 'Dialog body button' });
    insideBtn.focus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(closeCount).toBe(1);
    expect(open()).toBe(false);
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);
    const closeBtn = getByRole('button', { name: CATALOGS.en['primitive.close'] });
    fireEvent.click(closeBtn);
    expect(closeCount).toBe(2);
    expect(open()).toBe(false);
    expect(document.activeElement).toBe(trigger);

    const [implicitOpen, setImplicitOpen] = createSignal(false);
    let implicitTrigger!: HTMLButtonElement;
    const implicitView = render(() => (
      <div>
        <button
          type="button"
          ref={(el) => {
            implicitTrigger = el;
          }}
        >
          Previous focus button
        </button>
        <dialogMod.Dialog
          open={implicitOpen()}
          title="Implicit restore dialog"
          onClose={() => {
            setImplicitOpen(false);
          }}
        >
          <button type="button">Confirm action</button>
        </dialogMod.Dialog>
      </div>
    ));

    implicitTrigger.focus();
    setImplicitOpen(true);
    implicitView.getByRole('button', { name: 'Confirm action' }).focus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(implicitOpen()).toBe(false);
    expect(document.activeElement).toBe(implicitTrigger);
    implicitView.unmount();

    let blockedCloseCalls = 0;
    render(() => (
      <dialogMod.Dialog
        open
        closeOnEscape={false}
        title="Sticky dialog"
        onClose={() => {
          blockedCloseCalls += 1;
        }}
      />
    ));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(blockedCloseCalls).toBe(0);
  });

  test('renders disabled, loading, and error states', () => {
    const { container, getByRole } = render(() => (
      <dialogMod.Dialog
        open
        disabled
        loading
        loadingText="Applying theme changes…"
        error="Theme file failed contrast verification."
        title="Apply imported theme"
        onClose={() => {}}
      />
    ));

    const dialog = container.querySelector('dialog[open]');
    expect(dialog?.getAttribute('aria-disabled')).toBe('true');

    const status = getByRole('status');
    expect(status.querySelector('svg')).toBeTruthy();
    expect(status.textContent).toContain('Applying theme changes…');

    const alert = getByRole('alert');
    expect(alert.textContent).toContain('Theme file failed contrast verification.');
    expect(hasClassToken(alert, 'border-safety-error-border')).toBe(true);
  });

  test('R9 non-blocking streaming: never blocks concurrent reactive streaming updates or background workspace clicks while open', () => {
    const [streamText, setStreamText] = createSignal('delta-0');
    const [open, setOpen] = createSignal(true);
    let workspaceClicks = 0;
    let closeCalls = 0;

    const { container, getByRole, getByTestId } = render(() => (
      <div>
        <section data-testid="workspace">
          <p data-testid="stream-output">{streamText()}</p>
          <button
            type="button"
            onClick={() => {
              workspaceClicks += 1;
            }}
          >
            Workspace action
          </button>
        </section>
        <dialogMod.Dialog
          open={open()}
          title="Non-blocking dialog"
          onClose={() => {
            closeCalls += 1;
            setOpen(false);
          }}
        >
          <p>Background stream continues uninterrupted.</p>
        </dialogMod.Dialog>
      </div>
    ));

    const dialog = container.querySelector('dialog[open]');
    const workspace = getByTestId('workspace');
    const streamOutput = getByTestId('stream-output');
    const workspaceButton = getByRole('button', { name: 'Workspace action' });

    expect(dialog).toBeTruthy();
    expect(dialog?.getAttribute('aria-modal')).toBe('false');
    expect(document.querySelectorAll('[inert]').length).toBe(0);
    expect(workspace.hasAttribute('inert')).toBe(false);
    expect(workspaceButton.hasAttribute('inert')).toBe(false);

    setStreamText('delta-0 delta-1');
    expect(streamOutput.textContent).toBe('delta-0 delta-1');
    expect(container.querySelector('dialog[open]')).toBe(dialog);

    setStreamText('delta-0 delta-1 delta-2');
    expect(streamOutput.textContent).toBe('delta-0 delta-1 delta-2');

    fireEvent.click(workspaceButton);
    fireEvent.click(workspaceButton);
    expect(workspaceClicks).toBe(2);
    expect(closeCalls).toBe(0);
    expect(open()).toBe(true);
    expect(container.querySelector('dialog[open]')).toBe(dialog);

    document.documentElement.dataset.reducedTransparency = 'true';
    document.documentElement.dataset.mode = 'hc';
    setStreamText('delta-0 delta-1 delta-2 delta-3');
    expect(streamOutput.textContent).toBe('delta-0 delta-1 delta-2 delta-3');
    expect(container.querySelector('dialog[open]')).toBe(dialog);
  });
});

describe('GlassPopover retained origin bloom', () => {
  interface FakeAnim {
    readonly el: HTMLElement;
    readonly name: string;
    cancelled: boolean;
    playState: AnimationPlayState;
    onfinish: (() => void) | null;
    finish(): void;
  }
  const MID: Record<string, string> = { opacity: '0.5', transform: 'scale(0.97)' };
  let anims: FakeAnim[] = [];
  let restore: (() => void) | undefined;

  const flush = async (): Promise<void> => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  };
  const finishAll = async (): Promise<void> => {
    for (const anim of anims.filter((a) => !a.cancelled && a.onfinish)) anim.finish();
    await flush();
  };

  function installFakeWaapi(): void {
    anims = [];
    const { EventTarget: eventTarget, getComputedStyle: computedStyle } = globalThis;
    restore = () => {
      globalThis.EventTarget = eventTarget;
      globalThis.getComputedStyle = computedStyle;
      Object.defineProperty(HTMLElement.prototype, 'animate', {
        value: undefined,
        writable: true,
        configurable: true,
      });
    };
    // Motion detects DOM subjects against the realm that owns their EventTarget.
    globalThis.EventTarget = Object.getPrototypeOf(Node.prototype).constructor;
    globalThis.getComputedStyle = (el, pseudo) => {
      const style = computedStyle(el, pseudo);
      return new Proxy(style, {
        get(target, prop, receiver) {
          if (prop !== 'getPropertyValue') return Reflect.get(target, prop, receiver);
          return (name: string) => {
            const active = anims.some(
              (a) => a.el === el && a.name === name && a.playState === 'running',
            );
            return (active ? MID[name] : undefined) ?? target.getPropertyValue(name);
          };
        },
      });
    };
    Object.defineProperty(HTMLElement.prototype, 'animate', {
      configurable: true,
      writable: true,
      value(this: HTMLElement, keyframes: Record<string, unknown>) {
        const name = Object.keys(keyframes).find((k) => k !== 'offset' && k !== 'easing') ?? '';
        const anim = {
          el: this,
          name,
          cancelled: false,
          onfinish: null as (() => void) | null,
          playState: 'running' as AnimationPlayState,
          currentTime: 0,
          startTime: 0,
          playbackRate: 1,
          effect: { getComputedTiming: () => ({ duration: 200 }), updateTiming: () => {} },
          play() {},
          pause() {},
          finish() {
            anim.playState = 'finished';
            anim.onfinish?.();
          },
          cancel() {
            anim.cancelled = true;
            anim.playState = 'idle';
          },
        };
        anims.push(anim);
        return anim;
      },
    });
  }

  afterEach(() => {
    restore?.();
    restore = undefined;
  });

  async function renderPopover() {
    const { GlassPopover } = await import('../src/primitives/overlay/GlassPopover');
    const [open, setOpen] = createSignal(false);
    const view = render(() => (
      <GlassPopover open={open()} onClose={() => setOpen(false)} ariaLabel="Bloom">
        <button type="button">item</button>
      </GlassPopover>
    ));
    const surface = (): HTMLElement | null =>
      document.querySelector<HTMLElement>('[data-popover-surface="true"][aria-label="Bloom"]');
    return { ...view, open, setOpen, surface };
  }

  test('keeps the same inert surface through exit, reverses on reopen, disposes after the last exit', async () => {
    installFakeWaapi();
    const { setOpen, surface, unmount } = await renderPopover();

    setOpen(true);
    await flush();
    const el = surface();
    expect(el).not.toBeNull();
    expect(el?.hasAttribute('data-origin-bloom')).toBe(false);
    await finishAll();
    el?.style.setProperty('pointer-events', 'auto');

    setOpen(false);
    await flush();
    expect(surface()).toBe(el);
    expect(el?.hasAttribute('inert')).toBe(true);
    expect(el?.getAttribute('data-exiting')).toBe('true');
    expect(el?.getAttribute('data-motion-bloom')).toBe('true');
    expect(el?.style.pointerEvents).toBe('none');

    setOpen(true);
    await flush();
    expect(surface()).toBe(el);
    expect(el?.hasAttribute('inert')).toBe(false);
    expect(el?.hasAttribute('data-exiting')).toBe(false);
    expect(el?.style.pointerEvents).toBe('auto');
    await finishAll();
    expect(surface()).toBe(el);

    setOpen(false);
    await flush();
    expect(surface()).toBe(el);
    await finishAll();
    expect(surface()).toBeNull();
    expect(el?.isConnected).toBe(false);

    setOpen(true);
    await flush();
    const reopened = surface();
    expect(reopened).not.toBeNull();
    expect(reopened).not.toBe(el);
    unmount();
  });

  test('without WAAPI the surface unmounts as soon as it closes', async () => {
    const { setOpen, surface, unmount } = await renderPopover();
    setOpen(true);
    await flush();
    expect(surface()).not.toBeNull();
    setOpen(false);
    await flush();
    expect(surface()).toBeNull();
    unmount();
  });
});
