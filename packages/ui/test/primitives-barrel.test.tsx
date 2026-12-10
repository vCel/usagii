import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import type { JSX } from '@solidjs/web';
import { createSignal } from 'solid-js';
import { createI18n, type I18nInstance, translate } from '../src/i18n/catalog';
import type { SupportedLocale } from '../src/i18n/types';

const BARREL_MODULE = '../src/components/primitives';

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'destructive';
type BadgeTone = 'neutral' | 'info' | 'success' | 'warning' | 'error' | 'elevated';

interface ButtonProps {
  readonly variant?: ButtonVariant;
  readonly type?: 'button' | 'submit' | 'reset';
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly loadingLabel?: string;
  readonly error?: string;
  readonly locale?: SupportedLocale;
  readonly onClick?: JSX.EventHandlerUnion<HTMLButtonElement, MouseEvent>;
  readonly ariaLabel?: string;
  readonly ariaDescribedBy?: string;
  readonly ariaHasPopup?: 'menu' | 'listbox' | 'dialog';
  readonly ariaExpanded?: boolean;
  readonly id?: string;
  readonly ref?: (el: HTMLButtonElement) => void;
  readonly children?: JSX.Element;
}

interface InputProps {
  readonly id?: string;
  readonly label: JSX.Element;
  readonly value: string;
  readonly placeholder?: string;
  readonly type?: 'text' | 'search' | 'url' | 'email';
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly loadingText?: string;
  readonly required?: boolean;
  readonly clearable?: boolean;
  readonly helperText?: string;
  readonly error?: string;
  readonly locale?: SupportedLocale;
  readonly onInput: (value: string) => void;
}

interface SelectOption<T extends string = string> {
  readonly value: T;
  readonly label: string;
  readonly badge?: JSX.Element;
  readonly disabled?: boolean;
}

interface SelectProps<T extends string = string> {
  readonly id?: string;
  readonly label: JSX.Element;
  readonly value: T;
  readonly options: readonly SelectOption<T>[];
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly loadingText?: string;
  readonly error?: string;
  readonly locale?: SupportedLocale;
  readonly onChange: (value: T) => void;
}

interface CheckboxProps {
  readonly id?: string;
  readonly label?: JSX.Element;
  readonly ariaLabel?: string;
  readonly checked: boolean;
  readonly indeterminate?: boolean;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly loadingText?: string;
  readonly required?: boolean;
  readonly error?: string;
  readonly locale?: SupportedLocale;
  readonly onChange: (checked: boolean) => void;
}

interface SwitchProps {
  readonly id?: string;
  readonly label?: JSX.Element;
  readonly ariaLabel?: string;
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly loadingText?: string;
  readonly error?: string;
  readonly locale?: SupportedLocale;
  readonly onChange: (checked: boolean) => void;
}

interface ListItemRenderState {
  readonly selected: boolean;
  readonly active: boolean;
}

interface ListProps<T> {
  readonly items: readonly T[];
  readonly getKey: (item: T, index: number) => string;
  readonly renderItem: (item: T, index: number, state: ListItemRenderState) => JSX.Element;
  readonly selectedKey?: string;
  readonly disabledKeys?: ReadonlySet<string>;
  readonly ariaLabel: string;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly loadingText?: string;
  readonly error?: string;
  readonly emptyText?: string;
  readonly locale?: SupportedLocale;
  readonly onSelect?: (item: T, index: number) => void;
}

interface VirtualListProps<T> extends ListProps<T> {
  readonly estimateSize?: number;
  readonly overscan?: number;
  readonly initialViewportHeight?: number;
}

interface TabItem<T extends string = string> {
  readonly id: T;
  readonly label: JSX.Element;
  readonly panel: JSX.Element;
  readonly disabled?: boolean;
}

interface TabsProps<T extends string = string> {
  readonly ariaLabel: string;
  readonly tabs: readonly TabItem<T>[];
  readonly value: T;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly loadingText?: string;
  readonly error?: string;
  readonly locale?: SupportedLocale;
  readonly onChange: (value: T) => void;
}

interface SegmentOption<T extends string = string> {
  readonly value: T;
  readonly label: JSX.Element;
  readonly disabled?: boolean;
}

interface SegmentedControlProps<T extends string = string> {
  readonly ariaLabel: string;
  readonly options: readonly SegmentOption<T>[];
  readonly value: T;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly loadingText?: string;
  readonly error?: string;
  readonly locale?: SupportedLocale;
  readonly onChange: (value: T) => void;
}

interface BadgeProps {
  readonly tone?: BadgeTone;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly loadingText?: string;
  readonly error?: string;
  readonly interactive?: boolean;
  readonly locale?: SupportedLocale;
  readonly children?: JSX.Element;
}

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

interface SheetProps {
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

interface DialogProps {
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

interface PrimitivesBarrelModule {
  readonly Button: (props: ButtonProps) => JSX.Element;
  readonly Input: (props: InputProps) => JSX.Element;
  readonly Select: <T extends string = string>(props: SelectProps<T>) => JSX.Element;
  readonly Checkbox: (props: CheckboxProps) => JSX.Element;
  readonly Switch: (props: SwitchProps) => JSX.Element;
  readonly List: <T>(props: ListProps<T>) => JSX.Element;
  readonly VirtualList: <T>(props: VirtualListProps<T>) => JSX.Element;
  readonly Tabs: <T extends string = string>(props: TabsProps<T>) => JSX.Element;
  readonly SegmentedControl: <T extends string = string>(
    props: SegmentedControlProps<T>,
  ) => JSX.Element;
  readonly Badge: (props: BadgeProps) => JSX.Element;
  readonly Tooltip: (props: TooltipProps) => JSX.Element;
  readonly Menu: (props: MenuProps) => JSX.Element;
  readonly Sheet: (props: SheetProps) => JSX.Element;
  readonly Dialog: (props: DialogProps) => JSX.Element;
  readonly PrimitiveI18nProvider: (props: {
    i18n: I18nInstance;
    children: JSX.Element;
  }) => JSX.Element;
}

const EXPECTED_EXPORTS = [
  'Button',
  'Input',
  'Select',
  'Checkbox',
  'Switch',
  'List',
  'VirtualList',
  'Tabs',
  'SegmentedControl',
  'Badge',
  'Tooltip',
  'Menu',
  'Sheet',
  'Dialog',
  'PrimitiveI18nProvider',
] as const satisfies readonly (keyof PrimitivesBarrelModule)[];

const LOCALES = ['en', 'zh-Hans', 'zh-Hant', 'ja'] as const satisfies readonly SupportedLocale[];

let barrel: PrimitivesBarrelModule;

beforeAll(async () => {
  barrel = (await import(BARREL_MODULE)) as unknown as PrimitivesBarrelModule;
});

afterEach(() => {
  cleanup();
});

describe('primitives barrel export and 4-locale live rendering', () => {
  test('exports all 14 Solid primitives and PrimitiveI18nProvider', () => {
    for (const exportName of EXPECTED_EXPORTS) {
      expect(typeof barrel[exportName]).toBe('function');
    }
  });

  test('switches localized primitive and badge strings live across en, zh-Hans, zh-Hant, and ja', () => {
    const i18n = createI18n('en');
    const [inputValue, setInputValue] = createSignal('alpha');
    const [selectValue, setSelectValue] = createSignal('opt-a');
    const [checked, setChecked] = createSignal(false);
    const [switched, setSwitched] = createSignal(true);
    const [tabValue, setTabValue] = createSignal('tab-1');
    const [segmentValue, setSegmentValue] = createSignal('seg-1');

    const { container, getByRole } = render(() => (
      <barrel.PrimitiveI18nProvider i18n={i18n}>
        <div>
          <barrel.Button loading={true}>Save</barrel.Button>
          <barrel.Input
            id="barrel-input"
            label="Name"
            value={inputValue()}
            clearable={true}
            required={true}
            onInput={setInputValue}
          />
          <barrel.Select
            id="barrel-select"
            label="Choice"
            value={selectValue()}
            options={[
              { value: 'opt-a', label: 'Option A' },
              { value: 'opt-b', label: 'Option B' },
            ]}
            onChange={setSelectValue}
          />
          <barrel.Checkbox
            id="barrel-checkbox"
            label="Agree"
            checked={checked()}
            required={true}
            onChange={setChecked}
          />
          <barrel.Switch
            id="barrel-switch"
            label="Toggle"
            checked={switched()}
            onChange={setSwitched}
          />
          <barrel.List
            ariaLabel="Empty items"
            items={[] as readonly string[]}
            getKey={(item) => item}
            renderItem={(item) => <span>{item}</span>}
          />
          <barrel.VirtualList
            ariaLabel="Virtual items"
            items={['v1', 'v2']}
            getKey={(item) => item}
            renderItem={(item) => <span>{item}</span>}
            initialViewportHeight={120}
          />
          <barrel.Tabs
            ariaLabel="Sections"
            tabs={[{ id: 'tab-1', label: 'Tab 1', panel: <div>Panel 1</div> }]}
            value={tabValue()}
            onChange={setTabValue}
          />
          <barrel.SegmentedControl
            ariaLabel="Mode"
            options={[{ value: 'seg-1', label: 'Seg 1' }]}
            value={segmentValue()}
            onChange={setSegmentValue}
          />
          <barrel.Badge tone="warning">Low contrast</barrel.Badge>
          <barrel.Tooltip content="Tip details" open={true}>
            {(triggerProps) => (
              <button type="button" {...triggerProps}>
                Tip trigger
              </button>
            )}
          </barrel.Tooltip>
          <barrel.Menu
            id="barrel-menu"
            label="Actions"
            items={[{ id: 'm1', label: 'Action 1' }]}
            open={true}
          />
          <barrel.Sheet id="barrel-sheet" open={true} title="Sheet Title" onClose={() => {}}>
            <div>Sheet body</div>
          </barrel.Sheet>
          <barrel.Dialog id="barrel-dialog" open={true} title="Dialog Title" onClose={() => {}}>
            <div>Dialog body</div>
          </barrel.Dialog>
        </div>
      </barrel.PrimitiveI18nProvider>
    ));

    fireEvent.click(getByRole('combobox'));

    const initialInput = document.getElementById('barrel-input');
    expect(initialInput).not.toBeNull();

    for (const locale of LOCALES) {
      i18n.setLocale(locale);
      const text = container.textContent ?? '';

      expect(text).toContain(translate(locale, 'badge.warningLabel'));
      expect(text).toContain(translate(locale, 'primitive.loading'));
      expect(text).toContain(translate(locale, 'primitive.required'));
      expect(text).toContain(translate(locale, 'primitive.selected'));
      expect(text).toContain(translate(locale, 'primitive.emptyList'));

      const clearLabel = translate(locale, 'primitive.clear');
      expect(container.querySelector(`button[aria-label="${clearLabel}"]`)).not.toBeNull();

      const closeLabel = translate(locale, 'primitive.close');
      expect(container.querySelectorAll(`button[aria-label="${closeLabel}"]`).length).toBe(2);

      expect(document.getElementById('barrel-input')).toBe(initialInput);
    }
  });
});
