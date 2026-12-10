import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { render } from '@solidjs/testing-library';
import { createSignal, Show } from 'solid-js';
import {
  anchorContent,
  canAnimate,
  createPresence,
  edgeAnchor,
  leaseStyles,
  type MotionHandle,
  motionAnimate,
  type PresenceEnterContext,
} from '../src/primitives/motion';

/** A handle whose finish the test controls. */
function manualHandle(): MotionHandle & { finish(): void } {
  let resolve!: () => void;
  const finished = new Promise<void>((r) => {
    resolve = r;
  });
  return { finished, stop: () => resolve(), completed: () => true, finish: () => resolve() };
}

const flush = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
};

describe('primitives/motion', () => {
  afterEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'animate', {
      value: undefined,
      writable: true,
      configurable: true,
    });
    document.documentElement.removeAttribute('data-reduced-motion');
  });

  test('motionAnimate without WAAPI settles instantly and clears inline styles by default', async () => {
    const el = document.createElement('div');
    document.body.appendChild(el);
    el.style.width = '10px';
    const handle = motionAnimate(el, { width: [10, 200] });
    await handle.finished;
    expect(handle.completed()).toBe(true);
    expect(el.style.width).toBe('');
    const kept = motionAnimate(el, { opacity: [0, 1] }, { settle: 'keep' });
    await kept.finished;
    expect(el.style.opacity).toBe('1');
    el.remove();
  });

  test('reduced motion disables animation even when WAAPI exists', () => {
    Object.defineProperty(HTMLElement.prototype, 'animate', {
      value: () => ({}),
      writable: true,
      configurable: true,
    });
    const el = document.createElement('div');
    document.body.appendChild(el);
    expect(canAnimate(el)).toBe(true);
    document.documentElement.setAttribute('data-reduced-motion', 'true');
    expect(canAnimate(el)).toBe(false);
    el.remove();
  });

  test('edgeAnchor picks the parent edge a panel hugs', () => {
    const parent = document.createElement('div');
    const panel = document.createElement('div');
    parent.appendChild(panel);
    document.body.appendChild(parent);
    const rect = (left: number, right: number) =>
      ({ left, right, top: 0, bottom: 100, width: right - left, height: 100 }) as DOMRect;
    parent.getBoundingClientRect = () => rect(0, 1000);
    panel.getBoundingClientRect = () => rect(700, 1000);
    expect(edgeAnchor(panel, 'width')).toBe('end');
    panel.getBoundingClientRect = () => rect(0, 260);
    expect(edgeAnchor(panel, 'width')).toBe('start');
    parent.remove();
  });

  test('anchorContent pins children to the end edge and restores prior inline styles', () => {
    const host = document.createElement('div');
    host.style.display = 'flex';
    host.style.overflow = 'auto';
    const child = document.createElement('div');
    child.style.flex = '1 1 0%';
    host.appendChild(child);
    document.body.appendChild(host);
    child.getBoundingClientRect = () =>
      ({ left: 0, right: 400, top: 0, bottom: 10, width: 400, height: 10 }) as DOMRect;

    const restore = anchorContent(host, 'width', 'end');
    expect(child.style.flex).toBe('0 0 400px');
    expect(child.style.minWidth).toBe('400px');
    expect(host.style.overflow).toBe('hidden');
    expect(host.style.justifyContent).toBe('flex-end');

    restore();
    expect(child.style.flex).toBe('1 1 0%');
    expect(child.style.minWidth).toBe('');
    expect(host.style.overflow).toBe('auto');
    expect(host.style.justifyContent).toBe('');
    host.remove();
  });

  test('leaseStyles: overlapping owners restore originals only on the last release, in any order', () => {
    const node = document.createElement('div');
    node.style.minWidth = '10px';
    // An exit pins the neighbour, then an interrupting re-open pins it again.
    const releaseExit = leaseStyles(node, { 'min-width': 'calc(100% - 50px)' });
    const releaseEnter = leaseStyles(node, { 'min-width': 'calc(100% - 80px)' });
    // The interrupted exit's late cleanup must not unpin the running enter.
    releaseExit();
    expect(node.style.minWidth).toBe('calc(100% - 80px)');
    releaseExit(); // idempotent
    expect(node.style.minWidth).toBe('calc(100% - 80px)');
    releaseEnter();
    expect(node.style.minWidth).toBe('10px');
  });

  describe('createPresence', () => {
    beforeEach(() => {
      // Presence only needs WAAPI to *exist*; the hooks below return their own handles.
      Object.defineProperty(HTMLElement.prototype, 'animate', {
        value: () => ({}),
        writable: true,
        configurable: true,
      });
    });

    test('exit animates a sanitized ghost in place while the real content unmounts', async () => {
      const exits: { ghost: HTMLElement; handle: ReturnType<typeof manualHandle> }[] = [];
      const [open, setOpen] = createSignal(true);
      const { container } = render(() => {
        const presence = createPresence({
          exit: (ghost) => {
            const handle = manualHandle();
            exits.push({ ghost, handle });
            return handle;
          },
        });
        return (
          <div data-testid="parent">
            <span>before</span>
            <Show when={open()}>
              <section ref={presence} id="panel" data-host="true" class="panel">
                <p id="inner">content</p>
              </section>
            </Show>
            <span>after</span>
          </div>
        );
      });

      setOpen(false);
      await flush();

      expect(container.querySelector('[data-host]')).toBeNull();
      expect(exits).toHaveLength(1);
      const ghost = exits[0]?.ghost as HTMLElement;
      expect(ghost.isConnected).toBe(true);
      expect(ghost.getAttribute('data-motion-ghost')).toBe('true');
      expect(ghost.hasAttribute('inert')).toBe(true);
      expect(ghost.getAttribute('aria-hidden')).toBe('true');
      expect(ghost.id).toBe('');
      expect(ghost.querySelector('[id]')).toBeNull();
      expect(ghost.className).toBe('panel');
      // Stays where the panel was: between the two static siblings.
      expect(ghost.previousElementSibling?.textContent).toBe('before');
      expect(ghost.nextElementSibling?.textContent).toBe('after');

      exits[0]?.handle.finish();
      await flush();
      expect(ghost.isConnected).toBe(false);
    });

    test('re-opening mid-exit removes the ghost and hands its rect to enter', async () => {
      const enters: PresenceEnterContext[] = [];
      const exits: ReturnType<typeof manualHandle>[] = [];
      const [open, setOpen] = createSignal(true);
      const { container } = render(() => {
        const presence = createPresence({
          appear: true,
          enter: (_el, ctx) => {
            enters.push(ctx);
          },
          exit: () => {
            const handle = manualHandle();
            exits.push(handle);
            return handle;
          },
        });
        return (
          <div>
            <Show when={open()}>
              <section ref={presence} data-host="true" />
            </Show>
          </div>
        );
      });
      expect(enters).toHaveLength(1);
      expect(enters[0]?.interruptedRect).toBeNull();

      setOpen(false);
      await flush();
      expect(container.querySelectorAll('[data-motion-ghost]')).toHaveLength(1);

      setOpen(true);
      await flush();
      expect(container.querySelectorAll('[data-motion-ghost]')).toHaveLength(0);
      expect(container.querySelectorAll('[data-host]')).toHaveLength(1);
      expect(enters).toHaveLength(2);
      expect(enters[1]?.interruptedRect).not.toBeNull();
    });

    test('re-seats the ghost when Solid clears a parent whose only child was the Show', async () => {
      const ghosts: HTMLElement[] = [];
      const [open, setOpen] = createSignal(true);
      const { container } = render(() => {
        const presence = createPresence({
          exit: (ghost) => {
            ghosts.push(ghost);
            return manualHandle();
          },
        });
        return (
          <div data-testid="solo">
            <Show when={open()}>
              <section ref={presence} data-host="true" />
            </Show>
          </div>
        );
      });
      setOpen(false);
      await flush();
      expect(ghosts).toHaveLength(1);
      expect(ghosts[0]?.parentElement).toBe(container.querySelector('[data-testid="solo"]'));
    });

    test('does nothing under reduced motion', async () => {
      document.documentElement.setAttribute('data-reduced-motion', 'true');
      let exitCalls = 0;
      const [open, setOpen] = createSignal(true);
      const { container } = render(() => {
        const presence = createPresence({
          exit: () => {
            exitCalls += 1;
          },
        });
        return (
          <div>
            <Show when={open()}>
              <section ref={presence} />
            </Show>
          </div>
        );
      });
      setOpen(false);
      await flush();
      expect(exitCalls).toBe(0);
      expect(container.querySelector('[data-motion-ghost]')).toBeNull();
    });
  });
});
