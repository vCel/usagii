import { beforeAll, describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import type { JSX } from '@solidjs/web';
import { PrimitiveI18nProvider } from '../src/components/primitives/shared';
import { CATALOGS, createI18n } from '../src/i18n/catalog';
import type { SupportedLocale } from '../src/i18n/types';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';

const BUTTON_MODULE = '../src/components/primitives/Button';
const CHECKBOX_MODULE = '../src/components/primitives/Checkbox';
const SWITCH_MODULE = '../src/components/primitives/Switch';

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'destructive';

interface ButtonProps {
  readonly variant?: ButtonVariant;
  readonly size?: 'xs' | 'sm' | 'md' | 'lg';
  readonly ripple?: boolean;
  readonly shine?: boolean;
  readonly type?: 'button' | 'submit' | 'reset';
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly loadingLabel?: string;
  readonly error?: string;
  readonly locale?: SupportedLocale;
  readonly onClick?: JSX.EventHandlerUnion<HTMLButtonElement, MouseEvent>;
  readonly onMouseDown?: JSX.EventHandlerUnion<HTMLButtonElement, MouseEvent>;
  readonly ariaLabel?: string;
  readonly ariaDescribedBy?: string;
  readonly ariaHasPopup?: 'menu' | 'listbox' | 'dialog';
  readonly ariaExpanded?: boolean;
  readonly id?: string;
  readonly ref?: (el: HTMLButtonElement) => void;
  readonly children?: JSX.Element;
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

interface ButtonModule {
  readonly Button: (props: ButtonProps) => JSX.Element;
}

interface CheckboxModule {
  readonly Checkbox: (props: CheckboxProps) => JSX.Element;
}

interface SwitchModule {
  readonly Switch: (props: SwitchProps) => JSX.Element;
}

function classTokens(element: Element | null): ReadonlySet<string> {
  const raw = element?.getAttribute('class') ?? '';
  return new Set(raw.split(/\s+/).filter(Boolean));
}

function describedByIds(element: Element): string[] {
  return (element.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
}

describe('Button primitive', () => {
  let Button!: ButtonModule['Button'];

  beforeAll(async () => {
    ({ Button } = (await import(BUTTON_MODULE)) as unknown as ButtonModule);
  });

  test('renders secondary default pill button with spring press, focus ring and click handler', () => {
    let clicks = 0;
    const { getByRole } = render(() => (
      <Button
        onClick={() => {
          clicks += 1;
        }}
      >
        Cancel
      </Button>
    ));

    const button = getByRole('button', { name: 'Cancel' }) as HTMLButtonElement;
    const classes = classTokens(button);

    expect(button.getAttribute('type')).toBe('button');
    expect(button.getAttribute('data-variant')).toBe('secondary');
    expect(classes.has('bg-element-fill-rest')).toBe(true);
    expect(classes.has('rounded-pill')).toBe(true);
    expect(classes.has('h-control-height')).toBe(true);
    expect(classes.has('ura-pressable')).toBe(true);
    expect(classes.has('focus-visible:outline-safety-focus-ring')).toBe(true);

    fireEvent.click(button);
    expect(clicks).toBe(1);
  });

  test('applies variant token classes across primary, secondary, ghost and destructive', () => {
    const cases: ReadonlyArray<{
      readonly variant: ButtonVariant;
      readonly expectedClasses: readonly string[];
    }> = [
      { variant: 'primary', expectedClasses: ['bg-accent-solid', 'text-accent-on-solid'] },
      { variant: 'secondary', expectedClasses: ['bg-element-fill-rest', 'border-border-subtle'] },
      { variant: 'ghost', expectedClasses: ['bg-transparent'] },
      {
        variant: 'destructive',
        expectedClasses: [
          'bg-safety-error-bg',
          'border-safety-error-border',
          'text-safety-error-fg',
        ],
      },
    ];

    for (const item of cases) {
      const { getByRole, unmount } = render(() => (
        <Button variant={item.variant}>{item.variant}</Button>
      ));
      const button = getByRole('button', { name: item.variant });
      const classes = classTokens(button);

      expect(button.getAttribute('data-variant')).toBe(item.variant);
      expect(button.getAttribute('data-size')).toBe('md');
      expect(button.getAttribute('data-ripple')).toBeNull();
      expect(classes.has('ura-btn-shine')).toBe(false);
      for (const token of item.expectedClasses) {
        expect(classes.has(token), `${item.variant} should include ${token}`).toBe(true);
      }
      unmount();
    }

    const optIn = render(() => (
      <Button size="lg" ripple shine>
        Save
      </Button>
    ));
    const saveBtn = optIn.getByRole('button', { name: 'Save' });
    expect(saveBtn.getAttribute('data-size')).toBe('lg');
    expect(saveBtn.getAttribute('data-ripple')).toBe('true');
    expect(classTokens(saveBtn).has('ura-btn-lg')).toBe(true);
    expect(classTokens(saveBtn).has('ura-btn-shine')).toBe(true);
    optIn.unmount();
  });

  test('forwards type, id, ref and ARIA attributes', () => {
    let refEl: HTMLButtonElement | undefined;
    const { getByRole } = render(() => (
      <Button
        id="open-menu-btn"
        type="submit"
        ariaLabel="Theme actions"
        ariaDescribedBy="theme-hint"
        ariaHasPopup="menu"
        ariaExpanded={true}
        ref={(el) => {
          refEl = el;
        }}
      >
        Actions
      </Button>
    ));

    const button = getByRole('button', { name: 'Theme actions' }) as HTMLButtonElement;

    expect(button.id).toBe('open-menu-btn');
    expect(button.getAttribute('type')).toBe('submit');
    expect(refEl).toBe(button);
    expect(button.getAttribute('aria-label')).toBe('Theme actions');
    expect(describedByIds(button)).toContain('theme-hint');
    expect(button.getAttribute('aria-haspopup')).toBe('menu');
    expect(button.getAttribute('aria-expanded')).toBe('true');
  });

  test('blocks click and keyboard activation when disabled', () => {
    let clicks = 0;
    const { getByRole } = render(() => (
      <Button
        variant="primary"
        disabled
        onClick={() => {
          clicks += 1;
        }}
      >
        Save changes
      </Button>
    ));

    const button = getByRole('button', { name: 'Save changes' }) as HTMLButtonElement;

    expect(button.disabled).toBe(true);
    expect(classTokens(button).has('ura-pressable')).toBe(false);

    fireEvent.click(button);
    fireEvent.keyDown(button, { key: 'Enter' });
    fireEvent.keyDown(button, { key: ' ' });
    expect(clicks).toBe(0);
  });

  test('keeps focusability, renders spinner and status note, and suppresses clicks while loading', () => {
    let clicks = 0;
    const { getByRole } = render(() => (
      <Button
        variant="primary"
        loading
        loadingLabel="Saving changes"
        onClick={() => {
          clicks += 1;
        }}
      >
        Save
      </Button>
    ));

    const button = getByRole('button') as HTMLButtonElement;
    const status = getByRole('status');
    const spinner = button.querySelector('svg');

    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.disabled).toBe(false);
    expect(classTokens(button).has('ura-pressable')).toBe(false);

    button.focus();
    expect(document.activeElement).toBe(button);

    expect(spinner).toBeTruthy();
    expect(spinner?.getAttribute('aria-hidden')).toBe('true');
    const spinnerClasses = classTokens(spinner);
    expect(spinnerClasses.has('animate-spin')).toBe(true);
    expect(spinnerClasses.has('motion-reduce:animate-none')).toBe(true);

    expect(status.textContent).toContain('Saving changes');

    fireEvent.click(button);
    fireEvent.keyDown(button, { key: 'Enter' });
    fireEvent.keyDown(button, { key: ' ' });
    expect(clicks).toBe(0);
  });

  test('localizes loading status fallback via locale prop and PrimitiveI18nProvider', () => {
    const { getByRole, unmount } = render(() => (
      <Button loading locale="ja">
        Save
      </Button>
    ));
    expect(getByRole('status').textContent).toContain(CATALOGS.ja['primitive.loading']);
    unmount();

    const i18n = createI18n('en');
    const rendered = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <Button loading>Save</Button>
      </PrimitiveI18nProvider>
    ));

    for (const locale of ['en', 'zh-Hans', 'zh-Hant', 'ja'] as const) {
      i18n.setLocale(locale);
      expect(rendered.getByRole('status').textContent).toContain(
        CATALOGS[locale]['primitive.loading'],
      );
    }
  });

  test('sets aria-invalid and links aria-describedby to PrimitiveErrorNote on error', () => {
    const { getByRole } = render(() => (
      <Button
        variant="secondary"
        ariaDescribedBy="save-hint"
        error="Save failed. Check permissions."
      >
        Retry save
      </Button>
    ));

    const button = getByRole('button', { name: 'Retry save' });
    const alert = getByRole('alert');

    expect(button.getAttribute('aria-invalid')).toBe('true');
    expect(alert.id.length).toBeGreaterThan(0);
    expect(alert.textContent).toContain('Save failed. Check permissions.');
    expect(alert.querySelector('svg')).toBeTruthy();
    expect(describedByIds(button)).toContain('save-hint');
    expect(describedByIds(button)).toContain(alert.id);
  });

  test('forwards onMouseDown for focus-preserving toolbars', () => {
    let prevented = false;
    const { getByRole } = render(() => (
      <Button
        onMouseDown={(event: MouseEvent) => {
          event.preventDefault();
          prevented = event.defaultPrevented;
        }}
      >
        Esc
      </Button>
    ));

    const button = getByRole('button', { name: 'Esc' }) as HTMLButtonElement;
    fireEvent.mouseDown(button);
    expect(prevented).toBe(true);
  });
});

describe('Checkbox primitive', () => {
  let Checkbox!: CheckboxModule['Checkbox'];

  beforeAll(async () => {
    ({ Checkbox } = (await import(CHECKBOX_MODULE)) as unknown as CheckboxModule);
  });

  test('renders native checkbox inside label with size-6 rounded-control and CheckIcon visibility', () => {
    const [checked, setChecked] = createSignal(false);
    const { getByRole } = render(() => (
      <Checkbox
        id="audit-log"
        label="Keep local audit log"
        checked={checked()}
        onChange={setChecked}
      />
    ));

    const input = getByRole('checkbox', { name: 'Keep local audit log' }) as HTMLInputElement;
    const classes = classTokens(input);

    expect(input.tagName).toBe('INPUT');
    expect(input.type).toBe('checkbox');
    expect(input.id).toBe('audit-log');
    expect(input.closest('label')).toBeTruthy();
    expect(classes.has('size-6')).toBe(true);
    expect(classes.has('rounded-control')).toBe(true);
    expect(classes.has('focus-visible:outline-safety-focus-ring')).toBe(true);
    expect(input.checked).toBe(false);

    const checkBoxContainer = input.parentElement;
    const uncheckedSvg = checkBoxContainer?.querySelector('svg') ?? null;
    if (uncheckedSvg) {
      const svgClasses = classTokens(uncheckedSvg);
      const wrapperClasses = classTokens(uncheckedSvg.parentElement);
      const hiddenWhenUnchecked =
        svgClasses.has('invisible') ||
        svgClasses.has('hidden') ||
        svgClasses.has('opacity-0') ||
        wrapperClasses.has('invisible') ||
        wrapperClasses.has('hidden') ||
        wrapperClasses.has('opacity-0');
      expect(hiddenWhenUnchecked).toBe(true);
    }

    setChecked(true);
    expect(input.checked).toBe(true);

    const checkedSvg = checkBoxContainer?.querySelector('svg') ?? null;
    expect(checkedSvg).toBeTruthy();
    expect(checkedSvg?.getAttribute('aria-hidden')).toBe('true');
    const checkedSvgClasses = classTokens(checkedSvg);
    const checkedWrapperClasses = classTokens(checkedSvg?.parentElement ?? null);
    if (checkedSvgClasses.has('invisible')) {
      expect(checkedSvgClasses.has('peer-checked:visible')).toBe(true);
    }
    if (checkedWrapperClasses.has('invisible')) {
      expect(checkedWrapperClasses.has('peer-checked:visible')).toBe(true);
    }
  });

  test('supports ariaLabel without visible label text', () => {
    const { getByRole } = render(() => (
      <Checkbox ariaLabel="Include diagnostic trace" checked={false} onChange={() => {}} />
    ));

    const input = getByRole('checkbox', { name: 'Include diagnostic trace' });
    expect(input.getAttribute('aria-label')).toBe('Include diagnostic trace');
  });

  test('syncs indeterminate DOM property and aria-checked=mixed reactively', () => {
    const [indeterminate, setIndeterminate] = createSignal(true);
    const { getByRole } = render(() => (
      <Checkbox
        label="Select all themes"
        checked={false}
        indeterminate={indeterminate()}
        onChange={() => {}}
      />
    ));

    const input = getByRole('checkbox', { name: 'Select all themes' }) as HTMLInputElement;

    expect(input.indeterminate).toBe(true);
    expect(input.getAttribute('aria-checked')).toBe('mixed');

    setIndeterminate(false);
    expect(input.indeterminate).toBe(false);
    expect(input.getAttribute('aria-checked')).not.toBe('mixed');
  });

  test('toggles on click and change events unless disabled or loading', () => {
    const seen: boolean[] = [];
    const [checked, setChecked] = createSignal(false);

    const { getByRole } = render(() => (
      <Checkbox
        label="Enable backups"
        checked={checked()}
        onChange={(next) => {
          seen.push(next);
          setChecked(next);
        }}
      />
    ));

    const input = getByRole('checkbox', { name: 'Enable backups' }) as HTMLInputElement;

    fireEvent.click(input);
    expect(seen).toEqual([true]);
    expect(checked()).toBe(true);

    input.checked = false;
    fireEvent.change(input);
    expect(seen).toEqual([true, false]);
    expect(checked()).toBe(false);
  });

  test('blocks onChange when disabled or loading', () => {
    let disabledCalls = 0;
    const disabledRender = render(() => (
      <Checkbox
        label="Locked policy"
        checked={true}
        disabled
        onChange={() => {
          disabledCalls += 1;
        }}
      />
    ));

    const disabledInput = disabledRender.getByRole('checkbox', {
      name: 'Locked policy',
    }) as HTMLInputElement;
    expect(disabledInput.disabled).toBe(true);
    fireEvent.click(disabledInput);
    fireEvent.change(disabledInput);
    fireEvent.keyDown(disabledInput, { key: ' ' });
    expect(disabledCalls).toBe(0);
    disabledRender.unmount();

    let loadingCalls = 0;
    const loadingRender = render(() => (
      <Checkbox
        label="Saving preference"
        checked={false}
        loading
        loadingText="Saving preference"
        onChange={() => {
          loadingCalls += 1;
        }}
      />
    ));

    const loadingInput = loadingRender.getByRole('checkbox', {
      name: 'Saving preference',
    }) as HTMLInputElement;
    expect(loadingInput.getAttribute('aria-busy')).toBe('true');
    expect(loadingRender.getByRole('status').textContent).toContain('Saving preference');
    fireEvent.click(loadingInput);
    fireEvent.change(loadingInput);
    fireEvent.keyDown(loadingInput, { key: ' ' });
    expect(loadingCalls).toBe(0);
  });

  test('renders localized required indicator, loading fallback and linked error note', () => {
    const i18n = createI18n('en');
    const { container, getByRole } = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <Checkbox
          label="Confirm backup policy"
          checked={false}
          required
          loading
          error="Confirm backup policy before continuing."
          onChange={() => {}}
        />
      </PrimitiveI18nProvider>
    ));

    const input = getByRole('checkbox');
    const alert = getByRole('alert');
    const status = getByRole('status');

    expect(input.getAttribute('aria-required')).toBe('true');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(alert.id.length).toBeGreaterThan(0);
    expect(alert.textContent).toContain('Confirm backup policy before continuing.');
    expect(describedByIds(input)).toContain(alert.id);

    for (const locale of ['en', 'zh-Hans', 'zh-Hant', 'ja'] as const) {
      i18n.setLocale(locale);
      expect(container.textContent).toContain(CATALOGS[locale]['primitive.required']);
      expect(status.textContent).toContain(CATALOGS[locale]['primitive.loading']);
    }
  });
});

describe('Switch primitive', () => {
  let Switch!: SwitchModule['Switch'];

  beforeAll(async () => {
    ({ Switch } = (await import(SWITCH_MODULE)) as unknown as SwitchModule);
  });

  test('renders button role=switch linked via aria-labelledby with pill track, thumb, spring press and focus ring', () => {
    const { getByRole } = render(() => (
      <Switch id="reduce-motion-switch" label="Reduce motion" checked={true} onChange={() => {}} />
    ));

    const sw = getByRole('switch', { name: 'Reduce motion' }) as HTMLButtonElement;
    const classes = classTokens(sw);
    const labelledBy = sw.getAttribute('aria-labelledby');
    const thumb = sw.querySelector('span');

    expect(sw.tagName).toBe('BUTTON');
    expect(sw.getAttribute('type')).toBe('button');
    expect(sw.id).toBe('reduce-motion-switch');
    expect(sw.getAttribute('aria-checked')).toBe('true');
    expect(labelledBy).toBeTruthy();
    expect(document.getElementById(labelledBy ?? '')?.textContent).toContain('Reduce motion');

    expect(classes.has('rounded-pill')).toBe(true);
    expect(classes.has('ura-pressable')).toBe(true);
    expect(classes.has('focus-visible:outline-safety-focus-ring')).toBe(true);

    expect(thumb).toBeTruthy();
    expect(classTokens(thumb).has('rounded-pill')).toBe(true);
  });

  test('supports ariaLabel without visible label text', () => {
    const { getByRole } = render(() => (
      <Switch ariaLabel="Reduce transparency" checked={false} onChange={() => {}} />
    ));

    const sw = getByRole('switch', { name: 'Reduce transparency' });
    expect(sw.getAttribute('aria-label')).toBe('Reduce transparency');
    expect(sw.getAttribute('aria-checked')).toBe('false');
  });

  test('toggles once per click, Space and Enter without double-firing', () => {
    const transitions: boolean[] = [];
    const [checked, setChecked] = createSignal(false);

    const { getByRole } = render(() => (
      <Switch
        label="Reduce motion"
        checked={checked()}
        onChange={(next) => {
          transitions.push(next);
          setChecked(next);
        }}
      />
    ));

    const sw = getByRole('switch', { name: 'Reduce motion' });
    expect(sw.getAttribute('aria-checked')).toBe('false');

    fireEvent.click(sw);
    expect(transitions).toEqual([true]);
    expect(sw.getAttribute('aria-checked')).toBe('true');

    const spaceNotPrevented = fireEvent.keyDown(sw, { key: ' ' });
    expect(spaceNotPrevented).toBe(false);
    expect(transitions).toEqual([true, false]);
    expect(sw.getAttribute('aria-checked')).toBe('false');

    const enterNotPrevented = fireEvent.keyDown(sw, { key: 'Enter' });
    expect(enterNotPrevented).toBe(false);
    expect(transitions).toEqual([true, false, true]);
    expect(sw.getAttribute('aria-checked')).toBe('true');

    fireEvent.keyDown(sw, { key: 'Escape' });
    expect(transitions).toEqual([true, false, true]);
  });

  test('reflects external value changes without WAAPI', () => {
    const [checked, setChecked] = createSignal(false);
    const { getByRole } = render(() => (
      <Switch ariaLabel="Sync setting" checked={checked()} onChange={setChecked} />
    ));
    const sw = getByRole('switch', { name: 'Sync setting' });
    const thumb = sw.querySelector<HTMLSpanElement>('.ura-switch-thumb');
    if (!thumb) throw new Error('Switch thumb not found');
    Object.defineProperty(thumb, 'animate', { value: undefined });
    Object.defineProperty(thumb, 'offsetLeft', {
      get: () => (sw.getAttribute('aria-checked') === 'true' ? 12 : 0),
    });

    setChecked(true);
    expect(sw.getAttribute('aria-checked')).toBe('true');
    expect(thumb.style.transform).toBe('');
    setChecked(false);
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect(thumb.style.transform).toBe('');
  });

  test('blocks toggling when disabled or loading and renders status and error notes', () => {
    let disabledCalls = 0;
    const disabledRender = render(() => (
      <Switch
        label="Policy locked"
        checked={true}
        disabled
        onChange={() => {
          disabledCalls += 1;
        }}
      />
    ));

    const disabledSwitch = disabledRender.getByRole('switch', {
      name: 'Policy locked',
    }) as HTMLButtonElement;
    expect(disabledSwitch.disabled).toBe(true);
    fireEvent.click(disabledSwitch);
    fireEvent.keyDown(disabledSwitch, { key: ' ' });
    fireEvent.keyDown(disabledSwitch, { key: 'Enter' });
    expect(disabledCalls).toBe(0);
    disabledRender.unmount();

    let loadingCalls = 0;
    const i18n = createI18n('en');
    const loadingRender = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <Switch
          label="Apply setting"
          checked={false}
          loading
          error="Policy lock prevented changing this setting."
          onChange={() => {
            loadingCalls += 1;
          }}
        />
      </PrimitiveI18nProvider>
    ));

    const loadingSwitch = loadingRender.getByRole('switch', { name: 'Apply setting' });
    const status = loadingRender.getByRole('status');
    const alert = loadingRender.getByRole('alert');

    expect(loadingSwitch.getAttribute('aria-busy')).toBe('true');
    expect(loadingSwitch.getAttribute('aria-invalid')).toBe('true');
    expect(alert.id.length).toBeGreaterThan(0);
    expect(alert.textContent).toContain('Policy lock prevented changing this setting.');
    expect(describedByIds(loadingSwitch)).toContain(alert.id);

    for (const locale of ['en', 'zh-Hans', 'zh-Hant', 'ja'] as const) {
      i18n.setLocale(locale);
      expect(status.textContent).toContain(CATALOGS[locale]['primitive.loading']);
    }

    fireEvent.click(loadingSwitch);
    fireEvent.keyDown(loadingSwitch, { key: ' ' });
    fireEvent.keyDown(loadingSwitch, { key: 'Enter' });
    expect(loadingCalls).toBe(0);
    loadingRender.unmount();

    const customStatusRender = render(() => (
      <Switch
        label="Sync setting"
        checked={false}
        loading
        loadingText="Applying setting"
        onChange={() => {}}
      />
    ));
    expect(customStatusRender.getByRole('status').textContent).toContain('Applying setting');
  });
});

describe('ActionRow primitive', () => {
  test('renders button with data-* passthrough, compact variant, aria attributes, and disabled guard', async () => {
    const { ActionRow } = await import('../src/primitives/controls/ActionRow');
    let clicks = 0;
    const { getByRole, container, unmount } = render(() => (
      <ActionRow
        variant="compact"
        ariaLabel="Toggle item"
        ariaPressed={true}
        data-row-id="r-1"
        onClick={() => {
          clicks += 1;
        }}
      >
        <span>Row Label</span>
      </ActionRow>
    ));

    const row = getByRole('button', { name: 'Toggle item' }) as HTMLButtonElement;
    expect(row.getAttribute('type')).toBe('button');
    expect(row.getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector('[data-row-id="r-1"]')).toBe(row);
    expect(classTokens(row).has('ura-action-row')).toBe(true);
    expect(classTokens(row).has('ura-action-row-compact')).toBe(true);

    fireEvent.click(row);
    expect(clicks).toBe(1);
    unmount();

    let disabledClicks = 0;
    const disabledView = render(() => (
      <ActionRow
        disabled
        onClick={() => {
          disabledClicks += 1;
        }}
      >
        Disabled Row
      </ActionRow>
    ));
    const disabledRow = disabledView.getByRole('button', {
      name: 'Disabled Row',
    }) as HTMLButtonElement;
    expect(disabledRow.disabled).toBe(true);
    fireEvent.click(disabledRow);
    expect(disabledClicks).toBe(0);
    disabledView.unmount();
  });
});
