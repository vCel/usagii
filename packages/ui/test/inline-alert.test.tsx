import { beforeAll, describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import type { JSX } from 'solid-js';
import { PrimitiveErrorNote } from '../src/components/primitives/shared';

const INLINE_ALERT_MODULE = '../src/primitives/controls/InlineAlert';
const BUTTON_MODULE = '../src/components/primitives/Button';

type InlineAlertTone = 'error' | 'warning';

interface InlineAlertProps {
  readonly message: JSX.Element | string;
  readonly tone?: InlineAlertTone;
  readonly action?: JSX.Element;
  readonly class?: string;
  readonly id?: string;
  readonly variant?: 'boxed' | 'docked';
}

interface InlineAlertModule {
  readonly InlineAlert: (props: InlineAlertProps) => JSX.Element;
}

interface ButtonProps {
  readonly variant?: 'primary' | 'secondary' | 'ghost' | 'destructive';
  readonly size?: 'xs' | 'sm' | 'md' | 'lg';
  readonly onClick?: JSX.EventHandlerUnion<HTMLButtonElement, MouseEvent>;
  readonly children?: JSX.Element;
}

interface ButtonModule {
  readonly Button: (props: ButtonProps) => JSX.Element;
}

function classTokens(element: Element | null): ReadonlySet<string> {
  const raw = element?.getAttribute('class') ?? '';
  return new Set(raw.split(/\s+/).filter(Boolean));
}

const ERROR_ROW_TOKENS = [
  'flex',
  'items-center',
  'gap-2',
  'rounded-field',
  'border',
  'border-solid',
  'border-safety-error-border',
  'bg-safety-error-bg',
  'px-3',
  'py-2',
  'text-caption',
  'font-ui',
  'text-safety-error-fg',
] as const;

describe('InlineAlert primitive', () => {
  let InlineAlert!: InlineAlertModule['InlineAlert'];
  let Button!: ButtonModule['Button'];

  beforeAll(async () => {
    ({ InlineAlert } = (await import(INLINE_ALERT_MODULE)) as unknown as InlineAlertModule);
    ({ Button } = (await import(BUTTON_MODULE)) as unknown as ButtonModule);
  });

  test('renders a single role=alert row with error tokens and the leading icon', () => {
    const { getByRole } = render(() => <InlineAlert message="Session failed to load" />);

    const alert = getByRole('alert');
    const classes = classTokens(alert);
    for (const token of ERROR_ROW_TOKENS) {
      expect(classes.has(token), `alert row should include ${token}`).toBe(true);
    }
    expect(alert.textContent).toContain('Session failed to load');
    expect(alert.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(alert.getAttribute('id')).toBeNull();
  });

  test('wraps the message without fixed widths and accepts a JSX.Element message', () => {
    const { getByRole } = render(() => (
      <InlineAlert message={<span>Engine handshake failed</span>} />
    ));

    const alert = getByRole('alert');
    expect(alert.textContent).toContain('Engine handshake failed');
    const messageColumn = alert.firstElementChild?.nextElementSibling ?? null;
    expect(messageColumn?.tagName).toBe('SPAN');
    const tokens = classTokens(messageColumn);
    expect(tokens.has('min-w-0')).toBe(true);
    expect(tokens.has('flex-1')).toBe(true);
    expect(tokens.has('break-words')).toBe(true);
    for (const token of classTokens(alert)) {
      expect(token.startsWith('w-'), `no fixed width class: ${token}`).toBe(false);
    }
  });

  test('warning tone swaps locked safety-warning tokens onto the same row grammar', () => {
    const { getByRole } = render(() => (
      <InlineAlert tone="warning" message="Storage almost full" />
    ));

    const alert = getByRole('alert');
    const classes = classTokens(alert);
    expect(classes.has('bg-safety-warning-bg')).toBe(true);
    expect(classes.has('border-safety-warning-border')).toBe(true);
    expect(classes.has('text-safety-warning-fg')).toBe(true);
    expect(classes.has('bg-safety-error-bg')).toBe(false);
    expect(classes.has('text-safety-error-fg')).toBe(false);
    for (const token of ['flex', 'items-center', 'rounded-field', 'text-caption', 'font-ui']) {
      expect(classes.has(token), `warning row should keep ${token}`).toBe(true);
    }
  });

  test('renders the trailing action at the end of the alert row', () => {
    let clicks = 0;
    const { getByRole } = render(() => (
      <InlineAlert
        message="Something failed"
        action={
          <button
            type="button"
            onClick={() => {
              clicks += 1;
            }}
          >
            Retry
          </button>
        }
      />
    ));

    const alert = getByRole('alert');
    const retry = getByRole('button', { name: 'Retry' });
    expect(alert.contains(retry)).toBe(true);
    const wrapper = retry.closest('span');
    expect(classTokens(wrapper).has('ml-auto')).toBe(true);
    expect(classTokens(wrapper).has('shrink-0')).toBe(true);

    fireEvent.click(retry);
    expect(clicks).toBe(1);
  });

  test('merges class onto the container and forwards id verbatim', () => {
    const { getByRole } = render(() => (
      <InlineAlert id="appearance-load-error" class="mt-2" message="boom" />
    ));

    const alert = getByRole('alert');
    expect(alert.id).toBe('appearance-load-error');
    const classes = classTokens(alert);
    expect(classes.has('mt-2')).toBe(true);
    expect(classes.has('rounded-field')).toBe(true);
    expect(classes.has('bg-safety-error-bg')).toBe(true);
  });

  test('docked variant is a quiet attached tab: no tinted fill, tone only on the icon', () => {
    const { getByRole } = render(() => (
      <InlineAlert
        tone="warning"
        variant="docked"
        message="No harness enabled"
        action={<button type="button">Open</button>}
      />
    ));

    const alert = getByRole('alert');
    const classes = classTokens(alert);
    expect(classes.has('ura-inline-alert-docked')).toBe(true);
    expect(alert.getAttribute('data-variant')).toBe('docked');
    expect(alert.getAttribute('data-tone')).toBe('warning');
    for (const token of ['bg-safety-warning-bg', 'text-safety-warning-fg', 'rounded-field']) {
      expect(classes.has(token), `docked row should not include ${token}`).toBe(false);
    }
    expect(alert.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(getByRole('button', { name: 'Open' })).toBeTruthy();
  });

  test('PrimitiveErrorNote keeps its public contract through InlineAlert', () => {
    const { getByRole } = render(() => <PrimitiveErrorNote message="boom" id="note-1" />);

    const alert = getByRole('alert');
    expect(alert.textContent).toContain('boom');
    expect(alert.id).toBe('note-1');
    const classes = classTokens(alert);
    expect(classes.has('rounded-field')).toBe(true);
    expect(classes.has('text-safety-error-fg')).toBe(true);
    expect(alert.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  });

  test('AppearancePanel-style usage keeps the Retry action inside the alert row', () => {
    let clicks = 0;
    const { getByRole } = render(() => (
      <div class="pb-4">
        <InlineAlert
          message="Appearance catalog failed to load"
          action={
            <Button
              size="xs"
              variant="secondary"
              onClick={() => {
                clicks += 1;
              }}
            >
              Retry
            </Button>
          }
        />
      </div>
    ));

    const alert = getByRole('alert');
    const retry = getByRole('button', { name: 'Retry' });
    expect(alert.contains(retry)).toBe(true);
    expect(retry.closest('[data-variant="secondary"]')).not.toBeNull();
    expect(retry.getAttribute('data-size')).toBe('xs');

    fireEvent.click(retry);
    expect(clicks).toBe(1);
  });
});
