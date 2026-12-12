import { beforeAll, describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import type { JSX } from '@solidjs/web';
import { flush } from 'solid-js';
import { PrimitiveI18nProvider } from '../src/components/primitives/shared';
import { CATALOGS, createI18n } from '../src/i18n/catalog';
import type { SupportedLocale } from '../src/i18n/types';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';

const INPUT_MODULE = '../src/components/primitives/Input';
const SELECT_MODULE = '../src/components/primitives/Select';
const BADGE_MODULE = '../src/components/primitives/Badge';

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

interface InputModule {
  readonly Input: (props: InputProps) => JSX.Element;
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

interface SelectModule {
  readonly Select: <T extends string = string>(props: SelectProps<T>) => JSX.Element;
}

type BadgeTone = 'neutral' | 'info' | 'success' | 'warning' | 'error' | 'elevated';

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

interface BadgeModule {
  readonly Badge: (props: BadgeProps) => JSX.Element;
}

const ALL_LOCALES: readonly SupportedLocale[] = ['en', 'zh-Hans', 'zh-Hant', 'ja'];

const HIDDEN_UTILITY_CLASSES = new Set(['sr-only', 'hidden', 'invisible', 'opacity-0']);

function classTokens(el: Element): Set<string> {
  const raw = el.getAttribute('class') ?? '';
  return new Set(raw.split(/\s+/).filter((token) => token.length > 0));
}

function expectClasses(el: Element, expected: readonly string[]): void {
  const actual = classTokens(el);
  for (const token of expected) {
    expect(
      actual.has(token),
      `expected class "${token}" in "${el.getAttribute('class') ?? ''}"`,
    ).toBe(true);
  }
}

function isHiddenFromSight(node: Element, root: Element): boolean {
  let current: Element | null = node;
  while (current !== null) {
    if (current.hasAttribute('hidden') || current.getAttribute('aria-hidden') === 'true') {
      return true;
    }
    for (const token of classTokens(current)) {
      if (HIDDEN_UTILITY_CLASSES.has(token)) {
        return true;
      }
    }
    if (current === root) {
      break;
    }
    current = current.parentElement;
  }
  return false;
}

function hasVisibleText(root: Element, expectedText: string): boolean {
  const stack: Node[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) {
      continue;
    }
    if (node.nodeType === Node.TEXT_NODE) {
      const content = node.textContent ?? '';
      const parentEl = node.parentElement;
      if (content.includes(expectedText) && parentEl && !isHiddenFromSight(parentEl, root)) {
        return true;
      }
    } else {
      for (const child of Array.from(node.childNodes)) {
        stack.push(child);
      }
    }
  }
  return false;
}

function expectWarningR6(badge: Element, locale: SupportedLocale): void {
  const expectedWord = CATALOGS[locale]['badge.warningLabel'];
  expect(badge.getAttribute('data-tone')).toBe('warning');
  expectClasses(badge, [
    'bg-safety-warning-bg',
    'text-safety-warning-fg',
    'border-safety-warning-border',
    'backdrop-blur-safety',
  ]);
  const icon = badge.querySelector('svg');
  expect(icon, 'R6 requires an inline warning SVG icon').toBeTruthy();
  expect(icon?.getAttribute('aria-hidden')).toBe('true');
  expect(
    hasVisibleText(badge, expectedWord),
    `R6 requires visible localized warning label "${expectedWord}" for locale "${locale}"`,
  ).toBe(true);
}

describe('Input primitive', () => {
  let inputMod: InputModule;

  beforeAll(async () => {
    inputMod = (await import(INPUT_MODULE)) as unknown as InputModule;
  });

  test('links label and input with explicit or generated id and uses opaque elevated field tokens', () => {
    const explicit = render(() => (
      <inputMod.Input
        id="workspace-name"
        label="Workspace name"
        value="workspace-alpha"
        placeholder="Enter workspace"
        type="search"
        onInput={() => undefined}
      />
    ));

    const explicitLabel = explicit.container.querySelector('label');
    const explicitInput = explicit.container.querySelector('input');
    expect(explicitLabel?.getAttribute('for')).toBe('workspace-name');
    expect(explicitInput?.id).toBe('workspace-name');
    expect(explicitInput?.getAttribute('type')).toBe('search');
    expect(explicitInput?.getAttribute('placeholder')).toBe('Enter workspace');
    expect(explicitInput?.value).toBe('workspace-alpha');
    if (!explicitInput) {
      throw new Error('Expected input element to render');
    }
    expectClasses(explicitInput, [
      'bg-bg-canvas',
      'border-border-subtle',
      'rounded-control',
      'min-h-control-height',
      'focus-visible:outline-safety-focus-ring',
    ]);

    const generated = render(() => (
      <inputMod.Input label="Profile URL" value="" type="url" onInput={() => undefined} />
    ));
    const genLabel = generated.container.querySelector('label');
    const genInput = generated.container.querySelector('input');
    expect(genInput?.id).toBeTruthy();
    expect(genLabel?.getAttribute('for')).toBe(genInput?.id);
    expect(genInput?.getAttribute('type')).toBe('url');
  });

  test('fires onInput on typing and handles clearable button visibility and focus restoration', () => {
    const received: string[] = [];
    const [val, setVal] = createSignal('workspace-alpha');
    const [disabled, setDisabled] = createSignal(false);
    const [loading, setLoading] = createSignal(false);

    const { container, queryByRole } = render(() => (
      <inputMod.Input
        label="Workspace name"
        value={val()}
        clearable
        disabled={disabled()}
        loading={loading()}
        locale="ja"
        onInput={(next) => {
          received.push(next);
          setVal(next);
        }}
      />
    ));

    const input = container.querySelector('input');
    if (!input) {
      throw new Error('Expected input element');
    }

    input.value = 'workspace-beta';
    fireEvent.input(input);
    expect(received).toEqual(['workspace-beta']);

    const clearBtn = queryByRole('button', { name: CATALOGS.ja['primitive.clear'] });
    expect(clearBtn).toBeTruthy();
    expect(clearBtn?.getAttribute('type')).toBe('button');
    expect(clearBtn?.querySelector('svg')).toBeTruthy();

    if (!clearBtn) {
      throw new Error('Expected clear button');
    }
    clearBtn.focus();
    fireEvent.click(clearBtn);

    expect(received).toEqual(['workspace-beta', '']);
    expect(val()).toBe('');
    expect(document.activeElement).toBe(input);
    expect(queryByRole('button', { name: CATALOGS.ja['primitive.clear'] })).toBeNull();

    setVal('restored');
    expect(queryByRole('button', { name: CATALOGS.ja['primitive.clear'] })).toBeTruthy();

    setDisabled(true);
    expect(queryByRole('button', { name: CATALOGS.ja['primitive.clear'] })).toBeNull();

    setDisabled(false);
    setLoading(true);
    expect(queryByRole('button', { name: CATALOGS.ja['primitive.clear'] })).toBeNull();
  });

  test('supports disabled, required, and loading states with localized status notes', () => {
    const { container, getByRole, getByText } = render(() => (
      <inputMod.Input
        label="Email"
        type="email"
        value="ops@example.com"
        disabled
        required
        loading
        locale="zh-Hans"
        onInput={() => undefined}
      />
    ));

    const input = container.querySelector('input');
    if (!input) {
      throw new Error('Expected input element');
    }
    expect(input.disabled).toBe(true);
    expect(input.getAttribute('aria-required')).toBe('true');
    expect(input.getAttribute('aria-busy')).toBe('true');
    expect(getByText(CATALOGS['zh-Hans']['primitive.required'])).toBeTruthy();

    const status = getByRole('status');
    expect(status.querySelector('svg')).toBeTruthy();
    expect(status.textContent).toContain(CATALOGS['zh-Hans']['primitive.loading']);
  });

  test('renders custom loadingText when loading', () => {
    const { getByRole } = render(() => (
      <inputMod.Input
        label="Workspace name"
        value="alpha"
        loading
        loadingText="Checking workspace name..."
        onInput={() => undefined}
      />
    ));

    const status = getByRole('status');
    expect(status.querySelector('svg')).toBeTruthy();
    expect(status.textContent).toContain('Checking workspace name...');
  });

  test('links helperText and PrimitiveErrorNote via aria-describedby and marks aria-invalid on error', () => {
    const [err, setErr] = createSignal<string | undefined>(undefined);

    const { container, getByText, queryByRole } = render(() => (
      <inputMod.Input
        id="ws-field"
        label="Workspace name"
        value="bad/name*"
        helperText="Shown in the workspace switcher"
        error={err()}
        onInput={() => undefined}
      />
    ));

    const input = container.querySelector('input');
    if (!input) {
      throw new Error('Expected input element');
    }

    const helper = getByText('Shown in the workspace switcher');
    expect(helper.id).toBeTruthy();
    expect(input.getAttribute('aria-invalid')).not.toBe('true');
    expect((input.getAttribute('aria-describedby') ?? '').split(/\s+/)).toContain(helper.id);
    expect(queryByRole('alert')).toBeNull();

    setErr('Use letters, numbers, and hyphens only.');

    const alert = queryByRole('alert');
    expect(alert).toBeTruthy();
    expect(alert?.id).toBeTruthy();
    expect(alert?.textContent).toContain('Use letters, numbers, and hyphens only.');
    expect(alert?.querySelector('svg')).toBeTruthy();
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expectClasses(input, ['border-safety-error-border']);

    const describedIds = (input.getAttribute('aria-describedby') ?? '').split(/\s+/);
    expect(describedIds).toContain(helper.id);
    expect(describedIds).toContain(alert?.id ?? '');
  });
});

describe('Select primitive', () => {
  let selectMod: SelectModule;

  beforeAll(async () => {
    selectMod = (await import(SELECT_MODULE)) as unknown as SelectModule;
  });

  type ApprovalMode = 'ask' | 'readonly' | 'workspace' | 'auto';

  const SAMPLE_OPTIONS: readonly SelectOption<ApprovalMode>[] = [
    { value: 'ask', label: 'Ask before edits' },
    { value: 'readonly', label: 'Read-only inspection', disabled: true },
    {
      value: 'workspace',
      label: 'Workspace write',
      badge: <span data-testid="opt-badge">Safe</span>,
    },
    { value: 'auto', label: 'Auto-approve workspace' },
  ];

  test('renders pill combobox trigger linked to label and opens frosted floating listbox', () => {
    const changes: ApprovalMode[] = [];
    const [selected, setSelected] = createSignal<ApprovalMode>('ask');

    const { container, getByRole, queryByRole } = render(() => (
      <selectMod.Select
        id="approval-select"
        label="Approval mode"
        value={selected()}
        options={SAMPLE_OPTIONS}
        locale="en"
        onChange={(next) => {
          changes.push(next);
          setSelected(next);
        }}
      />
    ));

    const label = container.querySelector('label');
    const trigger = getByRole('combobox');
    expect(label?.getAttribute('for')).toBe('approval-select');
    expect(trigger.id).toBe('approval-select');
    expect(trigger.tagName.toLowerCase()).toBe('button');
    expect(trigger.getAttribute('type')).toBe('button');
    expect(trigger.getAttribute('aria-haspopup')).toBe('listbox');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.getAttribute('aria-controls')).toBeTruthy();
    expect(trigger.getAttribute('aria-activedescendant')).toBeNull();
    expect(trigger.textContent).toContain('Ask before edits');
    expectClasses(trigger, [
      'rounded-control',
      'bg-bg-canvas',
      'border-border-subtle',
      'min-h-control-height',
    ]);
    expect(trigger.querySelector('[data-open]')?.getAttribute('data-open')).toBe('false');
    expect(queryByRole('listbox')).toBeNull();

    fireEvent.click(trigger);

    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(trigger.querySelector('[data-open]')?.getAttribute('data-open')).toBe('true');
    const listbox = getByRole('listbox');
    expect(trigger.getAttribute('aria-controls')).toBe(listbox.id);
    expectClasses(listbox, [
      'bg-glass-floating-bg',
      'backdrop-blur-glass-floating',
      'backdrop-saturate-glass-floating',
      'rounded-floating',
      'shadow-floating',
      'scrollbar-ura',
    ]);

    const options = Array.from(listbox.querySelectorAll('[role="option"]'));
    expect(options).toHaveLength(4);
    expect(options[0]?.getAttribute('aria-selected')).toBe('true');
    expect(options[0]?.textContent).toContain(CATALOGS.en['primitive.selected']);
    expect(options[1]?.getAttribute('aria-disabled')).toBe('true');
    expect(options[2]?.getAttribute('aria-selected')).toBe('false');
    expect(options[2]?.querySelector('[data-testid="opt-badge"]')?.textContent).toBe('Safe');

    const activeId = trigger.getAttribute('aria-activedescendant');
    expect(activeId).toBeTruthy();
    expect(activeId ? document.getElementById(activeId) : null).toBeTruthy();

    if (options[1]) {
      fireEvent.click(options[1]);
    }
    expect(changes).toEqual([]);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    if (options[2]) {
      fireEvent.click(options[2]);
    }
    expect(changes).toEqual(['workspace']);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(queryByRole('listbox')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  test('navigates non-disabled options with ArrowDown, ArrowUp, Home, End, Enter, Space, Escape and outside pointerdown', () => {
    const edgeDisabledOptions: readonly SelectOption<string>[] = [
      { value: 'first-off', label: 'Unavailable first', disabled: true },
      { value: 'a', label: 'Option A' },
      { value: 'mid-off', label: 'Unavailable middle', disabled: true },
      { value: 'b', label: 'Option B' },
      { value: 'c', label: 'Option C' },
      { value: 'last-off', label: 'Unavailable last', disabled: true },
    ];
    const changes: string[] = [];
    const [value, setValue] = createSignal('a');

    const { getByRole, queryByRole } = render(() => (
      <div>
        <button type="button">Outside target</button>
        <selectMod.Select
          label="Choice"
          value={value()}
          options={edgeDisabledOptions}
          onChange={(next) => {
            changes.push(next);
            setValue(next);
          }}
        />
      </div>
    ));

    const trigger = getByRole('combobox');
    const outsideBtn = getByRole('button', { name: 'Outside target' });
    trigger.focus();

    const activeText = (): string => {
      const id = trigger.getAttribute('aria-activedescendant');
      return (id ? document.getElementById(id)?.textContent : '') ?? '';
    };

    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(getByRole('listbox')).toBeTruthy();

    fireEvent.keyDown(trigger, { key: 'Home' });
    expect(activeText()).toContain('Option A');

    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(activeText()).toContain('Option B');

    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(activeText()).toContain('Option C');

    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(activeText()).toContain('Option A');

    fireEvent.keyDown(trigger, { key: 'ArrowUp' });
    expect(activeText()).toContain('Option C');

    fireEvent.keyDown(trigger, { key: 'ArrowUp' });
    expect(activeText()).toContain('Option B');

    fireEvent.keyDown(trigger, { key: 'Enter' });
    expect(changes).toEqual(['b']);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(queryByRole('listbox')).toBeNull();
    expect(document.activeElement).toBe(trigger);

    fireEvent.keyDown(trigger, { key: 'ArrowUp' });
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(trigger, { key: 'End' });
    expect(activeText()).toContain('Option C');
    fireEvent.keyDown(trigger, { key: ' ' });
    expect(changes).toEqual(['b', 'c']);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);

    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(changes).toEqual(['b', 'c']);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.getAttribute('aria-activedescendant')).toBeNull();
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    fireEvent.pointerDown(outsideBtn);
    expect(changes).toEqual(['b', 'c']);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(queryByRole('listbox')).toBeNull();

    // Window blur (e.g., clicking into a live WebView2 child HWND) also closes without stealing focus.
    outsideBtn.focus();
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    outsideBtn.focus();
    window.dispatchEvent(new window.Event('blur'));
    flush();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(queryByRole('listbox')).toBeNull();
    expect(document.activeElement).toBe(outsideBtn);
  });

  test('renders localized empty list message when options array is empty and localizes selected text', () => {
    const emptyChanges: string[] = [];
    const empty = render(() => (
      <selectMod.Select
        label="Themes"
        value=""
        options={[]}
        locale="zh-Hant"
        onChange={(next) => emptyChanges.push(next)}
      />
    ));

    const emptyTrigger = empty.getByRole('combobox');
    fireEvent.click(emptyTrigger);
    const emptyListbox = empty.getByRole('listbox');
    expect(emptyListbox.querySelectorAll('[role="option"]')).toHaveLength(0);
    expect(emptyListbox.textContent).toContain(CATALOGS['zh-Hant']['primitive.emptyList']);

    fireEvent.keyDown(emptyTrigger, { key: 'Enter' });
    expect(emptyChanges).toEqual([]);

    const localized = render(() => (
      <selectMod.Select
        label="Mode"
        value="ask"
        options={SAMPLE_OPTIONS}
        locale="zh-Hant"
        onChange={() => undefined}
      />
    ));
    fireEvent.click(localized.getByRole('combobox'));
    const selectedOption = localized.getByRole('listbox').querySelector('[aria-selected="true"]');
    expect(selectedOption?.textContent).toContain(CATALOGS['zh-Hant']['primitive.selected']);
  });

  test('supports disabled, loading, and error states with PrimitiveErrorNote', () => {
    const disabledRender = render(() => (
      <selectMod.Select
        label="Approval mode"
        value="ask"
        options={SAMPLE_OPTIONS}
        disabled
        onChange={() => undefined}
      />
    ));
    const disabledTrigger = disabledRender.getByRole('combobox') as HTMLButtonElement;
    expect(disabledTrigger.disabled).toBe(true);
    fireEvent.click(disabledTrigger);
    fireEvent.keyDown(disabledTrigger, { key: 'ArrowDown' });
    expect(disabledRender.queryByRole('listbox')).toBeNull();

    const loadingErrorRender = render(() => (
      <selectMod.Select
        label="Approval mode"
        value="ask"
        options={SAMPLE_OPTIONS}
        loading
        loadingText="Loading approval profiles..."
        error="Selected profile is unavailable for this workspace."
        onChange={() => undefined}
      />
    ));
    const trigger = loadingErrorRender.getByRole('combobox');
    expect(trigger.getAttribute('aria-busy')).toBe('true');
    expect(trigger.getAttribute('aria-invalid')).toBe('true');
    expectClasses(trigger, ['border-safety-error-border']);

    const status = loadingErrorRender.getByRole('status');
    expect(status.querySelector('svg')).toBeTruthy();
    expect(status.textContent).toContain('Loading approval profiles...');

    const alert = loadingErrorRender.getByRole('alert');
    expect(alert.id).toBeTruthy();
    expect(alert.querySelector('svg')).toBeTruthy();
    expect(alert.textContent).toContain('Selected profile is unavailable for this workspace.');
    expect((trigger.getAttribute('aria-describedby') ?? '').split(/\s+/)).toContain(alert.id);
  });
});

describe('Badge primitive', () => {
  let badgeMod: BadgeModule;

  beforeAll(async () => {
    badgeMod = (await import(BADGE_MODULE)) as unknown as BadgeModule;
  });

  test('defaults to neutral tone and applies exact tone tokens and inline icon for all six tones', () => {
    const defaultRender = render(() => <badgeMod.Badge>Default chip</badgeMod.Badge>);
    const defaultBadge = defaultRender.container.querySelector('[data-tone]');
    if (!defaultBadge) {
      throw new Error('Expected badge element with data-tone');
    }
    expect(defaultBadge.getAttribute('data-tone')).toBe('neutral');
    expectClasses(defaultBadge, ['bg-element-fill-rest']);
    expect(defaultBadge.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');

    const toneExpectations: ReadonlyArray<{
      readonly tone: BadgeTone;
      readonly classes: readonly string[];
      readonly label: string;
    }> = [
      { tone: 'neutral', classes: ['bg-element-fill-rest'], label: 'Neutral' },
      {
        tone: 'info',
        classes: ['bg-status-info-bg', 'text-status-info-fg', 'border-status-info-border'],
        label: 'Info',
      },
      {
        tone: 'success',
        classes: ['bg-status-success-bg', 'text-status-success-fg', 'border-status-success-border'],
        label: 'Verified',
      },
      {
        tone: 'warning',
        classes: [
          'bg-safety-warning-bg',
          'text-safety-warning-fg',
          'border-safety-warning-border',
          'backdrop-blur-safety',
        ],
        label: 'Outside workspace',
      },
      {
        tone: 'error',
        classes: [
          'bg-safety-error-bg',
          'text-safety-error-fg',
          'border-safety-error-border',
          'backdrop-blur-safety',
        ],
        label: 'Blocked',
      },
      {
        tone: 'elevated',
        classes: [
          'bg-safety-elevated-bg',
          'text-safety-elevated-fg',
          'border-safety-elevated-border',
          'backdrop-blur-safety',
        ],
        label: 'Elevated',
      },
    ];

    for (const entry of toneExpectations) {
      const { container } = render(() => (
        <badgeMod.Badge tone={entry.tone}>{entry.label}</badgeMod.Badge>
      ));
      const badge = container.querySelector(`[data-tone="${entry.tone}"]`);
      if (!badge) {
        throw new Error(`Expected badge with data-tone="${entry.tone}"`);
      }
      expectClasses(badge, entry.classes);
      expect(badge.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
      expect(badge.textContent).toContain(entry.label);
    }
  });

  test('enforces R6 warning invariant (icon + visible localized label + warning colour) across all 4 locales even without children', () => {
    for (const locale of ALL_LOCALES) {
      const word = CATALOGS[locale]['badge.warningLabel'];

      const omitted = render(() => <badgeMod.Badge tone="warning" locale={locale} />);
      const omittedBadge = omitted.container.querySelector('[data-tone="warning"]');
      if (!omittedBadge) {
        throw new Error(`Expected warning badge for locale ${locale}`);
      }
      expectWarningR6(omittedBadge, locale);

      const empty = render(() => (
        <badgeMod.Badge tone="warning" locale={locale}>
          {''}
        </badgeMod.Badge>
      ));
      const emptyBadge = empty.container.querySelector('[data-tone="warning"]');
      if (!emptyBadge) {
        throw new Error(`Expected empty-children warning badge for locale ${locale}`);
      }
      expectWarningR6(emptyBadge, locale);

      const unprefixed = render(() => (
        <badgeMod.Badge tone="warning" locale={locale}>
          Outside workspace
        </badgeMod.Badge>
      ));
      const unprefixedBadge = unprefixed.container.querySelector('[data-tone="warning"]');
      if (!unprefixedBadge) {
        throw new Error(`Expected unprefixed warning badge for locale ${locale}`);
      }
      expectWarningR6(unprefixedBadge, locale);
      expect(unprefixedBadge.textContent).toContain('Outside workspace');

      const alreadyPrefixed = render(() => (
        <badgeMod.Badge tone="warning" locale={locale}>
          {`${word}: outside workspace`}
        </badgeMod.Badge>
      ));
      const prefixedBadge = alreadyPrefixed.container.querySelector('[data-tone="warning"]');
      if (!prefixedBadge) {
        throw new Error(`Expected prefixed warning badge for locale ${locale}`);
      }
      expectWarningR6(prefixedBadge, locale);
      const occurrences = (prefixedBadge.textContent ?? '').split(word).length - 1;
      expect(occurrences).toBe(1);
    }
  });

  test('updates warning badge label reactively across all 4 locales under PrimitiveI18nProvider', () => {
    const i18n = createI18n('en');
    const { container } = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <badgeMod.Badge tone="warning">Policy notice</badgeMod.Badge>
      </PrimitiveI18nProvider>
    ));

    const badge = container.querySelector('[data-tone="warning"]');
    if (!badge) {
      throw new Error('Expected warning badge');
    }

    for (const locale of ALL_LOCALES) {
      i18n.setLocale(locale);
      expectWarningR6(badge, locale);
      expect(badge.textContent).toContain('Policy notice');
    }
  });

  test('supports interactive, disabled, loading, and error states', () => {
    const interactiveRender = render(() => (
      <badgeMod.Badge tone="info" interactive>
        Interactive chip
      </badgeMod.Badge>
    ));
    const interactiveBadge = interactiveRender.container.querySelector('[data-tone="info"]');
    if (!interactiveBadge) {
      throw new Error('Expected interactive badge');
    }
    expect(interactiveBadge.getAttribute('tabindex')).toBe('0');
    expectClasses(interactiveBadge, ['focus-visible:outline-safety-focus-ring']);

    const disabledRender = render(() => (
      <badgeMod.Badge tone="warning" interactive disabled locale="en">
        Outside workspace
      </badgeMod.Badge>
    ));
    const disabledBadge = disabledRender.container.querySelector('[data-tone="warning"]');
    if (!disabledBadge) {
      throw new Error('Expected disabled badge');
    }
    expect(disabledBadge.getAttribute('aria-disabled')).toBe('true');
    expect(disabledBadge.getAttribute('tabindex')).not.toBe('0');
    expectClasses(disabledBadge, ['text-fg-disabled']);
    expect(hasVisibleText(disabledBadge, CATALOGS.en['badge.warningLabel'])).toBe(true);

    const statusErrorRender = render(() => (
      <badgeMod.Badge
        tone="error"
        loading
        loadingText="Refreshing policy status..."
        error="Policy gate reported a blocking error."
      >
        Blocked
      </badgeMod.Badge>
    ));
    const status = statusErrorRender.getByRole('status');
    expect(status.querySelector('svg')).toBeTruthy();
    expect(status.textContent).toContain('Refreshing policy status...');

    const alert = statusErrorRender.getByRole('alert');
    expect(alert.querySelector('svg')).toBeTruthy();
    expect(alert.textContent).toContain('Policy gate reported a blocking error.');
  });
});
