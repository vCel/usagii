import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import { isModalOverlayActive, ModalHost, resetModalOverlayState } from '../src/primitives';
import { createModalRegistry, type ModalRegistration } from '../src/registries';

const CLOSE_LABEL = 'Close settings';

afterEach(() => {
  cleanup();
  resetModalOverlayState();
  document.body.innerHTML = '';
});

function splitRegistration(overrides: Partial<ModalRegistration> = {}): ModalRegistration {
  return {
    id: 'settings-hub',
    title: 'Settings',
    size: 'lg',
    dismissible: true,
    layout: 'split',
    component: () => <div data-modal-content="split-body">Split Body</div>,
    ...overrides,
  };
}

function renderHost(registration: ModalRegistration, onClose: (instanceId: string) => void) {
  const registry = createModalRegistry([registration]);
  const [stack] = createSignal([{ instanceId: 'm1', modalId: registration.id }]);
  return render(() => (
    <ModalHost stack={stack()} registry={registry} closeLabel={CLOSE_LABEL} onClose={onClose} />
  ));
}

function contentOf(): HTMLElement {
  const content = document.querySelector<HTMLElement>('[data-modal-shell="true"]');
  if (!content) throw new Error('modal content not rendered');
  return content;
}

describe('ModalShell layout: split (body-owned chrome)', () => {
  test('marks the frame and wraps header and body as separate regions', () => {
    renderHost(splitRegistration(), () => undefined);

    const content = contentOf();
    expect(content.getAttribute('data-layout')).toBe('split');

    const header = content.querySelector('[data-modal-header="true"]');
    const body = content.querySelector('[data-modal-body="true"]');
    const splitBody = document.querySelector('[data-modal-content="split-body"]');
    expect(header).not.toBeNull();
    expect(body).not.toBeNull();
    expect(header?.contains(splitBody ?? null)).toBe(false);
    expect(body?.contains(splitBody ?? null)).toBe(true);
  });

  test('renders the title inside the header and the body without padding or scroll wrappers', () => {
    renderHost(splitRegistration(), () => undefined);

    const header = contentOf().querySelector('[data-modal-header="true"]') as HTMLElement;
    const body = contentOf().querySelector('[data-modal-body="true"]') as HTMLElement;
    expect(header.textContent).toContain('Settings');
    expect(body.className).not.toMatch(/\bp-\d/);
    expect(body.className).not.toMatch(/\bpx-\d/);
    expect(body.className).not.toMatch(/\bpy-\d/);
    expect(body.className).not.toContain('overflow-y-auto');
    expect(body.className).toContain('min-h-0');
  });

  test('exposes exactly one visible close control, floating outside the hidden title region', () => {
    renderHost(splitRegistration(), () => undefined);

    const closeButtons = Array.from(
      contentOf().querySelectorAll<HTMLButtonElement>(`button[aria-label="${CLOSE_LABEL}"]`),
    );
    expect(closeButtons).toHaveLength(1);
    const header = contentOf().querySelector('[data-modal-header="true"]');
    // The title region is visually hidden; the close must not be, so it sits beside it in the frame.
    expect(header?.classList.contains('sr-only')).toBe(true);
    expect(header?.contains(closeButtons[0] ?? null)).toBe(false);
    expect(closeButtons[0]?.className).toContain('absolute');
  });

  test('names the dialog with its localized title via aria-labelledby', () => {
    renderHost(splitRegistration({ title: 'Einstellungen' }), () => undefined);

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    const labelledBy = dialog?.getAttribute('aria-labelledby');
    expect(labelledBy).toBeTruthy();
    const labelNode = document.getElementById(labelledBy ?? '');
    expect(labelNode?.textContent?.trim()).toBe('Einstellungen');
  });

  test('keeps Escape, backdrop and close-button dismissal calling onClose', () => {
    const closed: string[] = [];
    renderHost(splitRegistration(), (instanceId) => closed.push(instanceId));

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(closed).toEqual(['m1']);

    const backdrop = document.querySelector<HTMLElement>('[data-modal-backdrop="true"]');
    expect(backdrop).not.toBeNull();
    fireEvent.click(backdrop as HTMLElement);
    expect(closed).toEqual(['m1', 'm1']);

    const closeButton = contentOf().querySelector<HTMLButtonElement>(
      `button[aria-label="${CLOSE_LABEL}"]`,
    );
    fireEvent.click(closeButton as HTMLButtonElement);
    expect(closed).toEqual(['m1', 'm1', 'm1']);
  });

  test('a non-dismissible split modal hides the close control and ignores Escape', () => {
    const closed: string[] = [];
    renderHost(splitRegistration({ dismissible: false }), (instanceId) => closed.push(instanceId));

    expect(contentOf().querySelector(`button[aria-label="${CLOSE_LABEL}"]`)).toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(closed).toEqual([]);
  });

  test('removes the frame and backdrop when the last modal releases the native-view bridge', () => {
    const registration = splitRegistration();
    const registry = createModalRegistry([registration]);
    const [stack, setStack] = createSignal([{ instanceId: 'm1', modalId: registration.id }]);
    const activeChanges: boolean[] = [];
    render(() => (
      <ModalHost
        stack={stack()}
        registry={registry}
        onClose={() => setStack([])}
        onModalOverlayActiveChange={(active) => activeChanges.push(active)}
      />
    ));

    const content = contentOf();
    const backdrop = document.querySelector<HTMLElement>('[data-modal-backdrop="true"]');
    expect(backdrop).not.toBeNull();
    expect(isModalOverlayActive()).toBe(true);

    fireEvent.click(backdrop as HTMLElement);

    expect(isModalOverlayActive()).toBe(false);
    expect(activeChanges).toEqual([true, false]);
    expect(content.isConnected).toBe(false);
    expect(backdrop?.isConnected).toBe(false);
    expect(document.querySelector('[data-motion-ghost]')).toBeNull();
  });

  test('the body keeps owning its content: children render unchanged inside the body region', () => {
    renderHost(splitRegistration(), () => undefined);

    const body = contentOf().querySelector('[data-modal-body="true"]') as HTMLElement;
    expect(body.querySelector('[data-modal-content="split-body"]')?.textContent).toBe('Split Body');
  });

  test('binds split frame sizing to responsive tokens and delegates positioner gutter to CSS', () => {
    renderHost(splitRegistration(), () => undefined);

    const content = contentOf();
    expect(content.style.maxWidth).toBe('var(--ura-modal-split-frame-width)');
    expect(content.style.height).toBe('var(--ura-modal-split-frame-height)');

    const positioner = document.querySelector<HTMLElement>('.ura-modal-positioner');
    expect(positioner).not.toBeNull();
    expect(positioner?.classList.contains('p-6')).toBe(false);
  });
});

describe('ModalHost retained exit', () => {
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
    document.documentElement.removeAttribute('data-instant-motion');
  });

  interface Entry {
    readonly instanceId: string;
    readonly modalId: string;
    readonly origin?: { left: number; top: number; width: number; height: number };
  }

  function renderStack(initial: readonly Entry[]) {
    const registry = createModalRegistry([
      splitRegistration(),
      {
        id: 'confirm-gate',
        title: 'Confirm',
        size: 'sm',
        dismissible: true,
        component: () => <div data-modal-content="confirm-body">Confirm Body</div>,
      },
    ]);
    const [stack, setStack] = createSignal<readonly Entry[]>(initial);
    const closed: string[] = [];
    const activeChanges: boolean[] = [];
    render(() => (
      <ModalHost
        stack={stack() as never}
        registry={registry}
        closeLabel={CLOSE_LABEL}
        onClose={(instanceId) => {
          closed.push(instanceId);
          setStack((prev) => prev.filter((entry) => entry.instanceId !== instanceId));
        }}
        onModalOverlayActiveChange={(active) => activeChanges.push(active)}
      />
    ));
    return { setStack, closed, activeChanges };
  }

  function shells(): HTMLElement[] {
    return Array.from(document.querySelectorAll<HTMLElement>('[data-modal-shell="true"]'));
  }

  test('keeps the same inert frame and backdrop, and the native-view bridge, until the exit settles', async () => {
    installFakeWaapi();
    const { closed, activeChanges } = renderStack([{ instanceId: 'm1', modalId: 'settings-hub' }]);
    await finishAll();

    const frame = contentOf();
    const backdrop = document.querySelector<HTMLElement>('[data-modal-backdrop="true"]');
    expect(backdrop).not.toBeNull();

    fireEvent.click(backdrop as HTMLElement);
    await flush();

    expect(closed).toEqual(['m1']);
    expect(contentOf()).toBe(frame);
    expect(frame.isConnected).toBe(true);
    expect(frame.hasAttribute('data-closed')).toBe(true);
    expect(frame.hasAttribute('inert')).toBe(true);
    expect(frame.style.pointerEvents).toBe('none');
    expect(backdrop?.hasAttribute('inert')).toBe(true);
    expect(backdrop?.style.pointerEvents).toBe('none');
    expect(isModalOverlayActive()).toBe(true);
    expect(activeChanges).toEqual([true]);
    expect(document.querySelector('[data-motion-ghost]')).toBeNull();

    // The exiting frame is still Kobalte's top layer; it must never re-close the instance.
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(backdrop as HTMLElement);
    expect(closed).toEqual(['m1']);

    await finishAll();

    expect(frame.isConnected).toBe(false);
    expect(backdrop?.isConnected).toBe(false);
    expect(isModalOverlayActive()).toBe(false);
    expect(activeChanges).toEqual([true, false]);
  });

  test('re-adding the same instance mid-exit reverses on the same frame and a stale exit never removes it', async () => {
    installFakeWaapi();
    const { setStack } = renderStack([{ instanceId: 'm1', modalId: 'settings-hub' }]);
    await finishAll();
    const frame = contentOf();

    setStack([]);
    await flush();
    expect(frame.hasAttribute('inert')).toBe(true);
    const staleExit = anims.filter((a) => a.el === frame && !a.cancelled);
    expect(staleExit.length).toBeGreaterThan(0);

    setStack([{ instanceId: 'm1', modalId: 'settings-hub' }]);
    await flush();
    expect(contentOf()).toBe(frame);
    expect(frame.hasAttribute('inert')).toBe(false);
    expect(frame.hasAttribute('data-closed')).toBe(false);
    expect(frame.style.pointerEvents).not.toBe('none');

    for (const anim of staleExit) anim.finish();
    await finishAll();

    expect(frame.isConnected).toBe(true);
    expect(shells()).toHaveLength(1);
    expect(isModalOverlayActive()).toBe(true);
  });

  test('stacked instances exit independently in place', async () => {
    installFakeWaapi();
    const { setStack } = renderStack([
      { instanceId: 'm1', modalId: 'settings-hub' },
      { instanceId: 'm2', modalId: 'confirm-gate' },
    ]);
    await finishAll();
    const [bottom, top] = shells();
    expect(bottom).toBeDefined();
    expect(top?.textContent).toContain('Confirm Body');

    setStack([{ instanceId: 'm1', modalId: 'settings-hub' }]);
    await flush();
    expect(shells()).toEqual([bottom as HTMLElement, top as HTMLElement]);
    expect(top?.hasAttribute('inert')).toBe(true);
    expect(bottom?.hasAttribute('inert')).toBe(false);
    expect(bottom?.hasAttribute('data-closed')).toBe(false);

    await finishAll();
    expect(shells()).toEqual([bottom as HTMLElement]);
    expect(isModalOverlayActive()).toBe(true);

    setStack([]);
    await flush();
    expect(isModalOverlayActive()).toBe(true);
    await finishAll();
    expect(shells()).toHaveLength(0);
    expect(isModalOverlayActive()).toBe(false);
  });

  test('blooms from a known trigger origin and keeps the frame transform-origin otherwise', async () => {
    installFakeWaapi();
    const { setStack } = renderStack([
      {
        instanceId: 'm1',
        modalId: 'settings-hub',
        origin: { left: 0, top: 0, width: 0, height: 0 },
      },
    ]);
    await flush();
    const frame = contentOf();
    expect(frame.style.transformOrigin).toBe('0px 0px');
    await finishAll();
    expect(frame.style.transformOrigin).toBe('');

    setStack([{ instanceId: 'm2', modalId: 'confirm-gate' }]);
    await flush();
    const plain = shells().find((el) => el.textContent?.includes('Confirm Body'));
    expect(plain?.style.transformOrigin).toBe('');
    await finishAll();
  });

  test('instant motion closes synchronously even with WAAPI present', () => {
    installFakeWaapi();
    document.documentElement.setAttribute('data-instant-motion', 'true');
    const { setStack, activeChanges } = renderStack([
      { instanceId: 'm1', modalId: 'settings-hub' },
    ]);
    const frame = contentOf();

    setStack([]);

    expect(frame.isConnected).toBe(false);
    expect(shells()).toHaveLength(0);
    expect(isModalOverlayActive()).toBe(false);
    expect(activeChanges).toEqual([true, false]);
  });
});

describe('ModalShell layout: default (regression)', () => {
  test('default layout keeps the padded, scrollable body wrapper and no split markers', () => {
    const registry = createModalRegistry([
      {
        id: 'confirm-gate',
        title: 'Confirm Action',
        size: 'sm',
        dismissible: true,
        component: () => <div data-modal-content="default-body">Default Body</div>,
      },
    ]);
    const [stack] = createSignal([{ instanceId: 'd1', modalId: 'confirm-gate' }]);
    const closed: string[] = [];
    render(() => (
      <ModalHost
        stack={stack()}
        registry={registry}
        closeLabel={CLOSE_LABEL}
        onClose={(instanceId) => closed.push(instanceId)}
      />
    ));
    const content = contentOf();
    expect(content.getAttribute('data-layout')).toBe('default');
    expect(content.querySelector('[data-modal-body="true"]')).toBeNull();
    const defaultBody = document
      .querySelector('[data-modal-content="default-body"]')
      ?.closest('.overflow-y-auto');
    expect(defaultBody).not.toBeNull();
    expect(defaultBody?.className).toContain('overflow-y-auto');
  });
});
