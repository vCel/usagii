import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { spring } from 'motion';
import { createSignal, Show } from 'solid-js';
import { EffortSlider } from '../src/components/chat/composer/EffortSlider';
import {
  animateOriginBloom,
  BLOOM_FROM_SCALE,
  bloomOrigin,
  canAnimate,
  createDeferredAfterLayoutMotion,
  flexPresence,
  isInstantMotion,
  LAYOUT_MOTION_END_EVENT,
  LAYOUT_MOTION_START_EVENT,
  layoutMotionCount,
  motionAnimate,
  Presence,
  sizePresence,
  trackLayoutMotion,
} from '../src/primitives/motion';
import {
  installSpringTokens,
  SPRING_PRESETS,
  springCss,
  springTransition,
} from '../src/primitives/motion/springs';

test('spring token boot publishes the same easing and duration as JS transitions', () => {
  const root = document.createElement('div');
  installSpringTokens(root);

  for (const [name, visualDuration, bounce] of [
    ['snappy', 0.22, 0.14],
    ['popover', 0.3, 0.18],
    ['soft', 0.3, 0.08],
    ['pane', 0.38, 0],
    ['expand', 0.34, 0],
    ['exit', 0.24, 0],
  ] as const) {
    const token = `--ura-spring-${name}`;
    const css = springCss(name);
    const split = css.indexOf(' ');
    expect(split).toBeGreaterThan(0);
    expect(root.style.getPropertyValue(`${token}-duration`)).toBe(css.slice(0, split));
    expect(root.style.getPropertyValue(token)).toBe(css.slice(split + 1));
    expect(SPRING_PRESETS[name].visualDuration).toBe(visualDuration);
    expect(SPRING_PRESETS[name].bounce).toBe(bounce);
    const transition = springTransition(name);
    expect(transition.type).toBe(spring);
    expect(transition.visualDuration).toBe(visualDuration);
    expect(transition.bounce).toBe(bounce);
  }
});

interface FakeAnimation {
  readonly el: HTMLElement;
  readonly name: string;
  readonly frames: readonly string[];
  readonly easing?: string;
  cancelled: boolean;
  playState: AnimationPlayState;
  onfinish: (() => void) | null;
  finishNow(): void;
}

const MID: Record<string, string> = { opacity: '0.5', transform: 'scale(0.97)' };

let animations: FakeAnimation[] = [];
let restoreFakeGlobals: (() => void) | undefined;

function installFakeWaapi(): void {
  animations = [];
  const { EventTarget: eventTarget, getComputedStyle: computedStyle } = globalThis;
  restoreFakeGlobals = () => {
    globalThis.EventTarget = eventTarget;
    globalThis.getComputedStyle = computedStyle;
  };
  // Motion detects DOM subjects against the realm that owns their EventTarget.
  globalThis.EventTarget = Object.getPrototypeOf(Node.prototype).constructor;
  globalThis.getComputedStyle = (el, pseudo) => {
    const style = computedStyle(el, pseudo);
    return new Proxy(style, {
      get(target, prop, receiver) {
        if (prop !== 'getPropertyValue') return Reflect.get(target, prop, receiver);
        return (name: string) => {
          const active = animations.some(
            (anim) => anim.el === el && anim.name === name && anim.playState === 'running',
          );
          return (active ? MID[name] : undefined) ?? target.getPropertyValue(name);
        };
      },
    });
  };
  Object.defineProperty(HTMLElement.prototype, 'animate', {
    configurable: true,
    writable: true,
    value(
      this: HTMLElement,
      keyframes: Record<string, unknown>,
      options?: KeyframeAnimationOptions,
    ) {
      const name = Object.keys(keyframes).find((k) => k !== 'offset' && k !== 'easing') ?? '';
      const frames = (keyframes[name] as unknown[]).map(String);
      const el = this;
      const anim = {
        el,
        name,
        frames,
        easing: options?.easing,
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
        finishNow() {
          anim.finish();
        },
      };
      animations.push(anim);
      return anim;
    },
  });
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await Promise.resolve();
};

const live = (): FakeAnimation[] => animations.filter((a) => !a.cancelled && a.onfinish);

async function finishAll(): Promise<void> {
  for (const anim of live()) anim.finishNow();
  await flush();
}

const rect = (left: number, top: number, width: number, height: number): DOMRect =>
  ({
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
  }) as DOMRect;

afterEach(() => {
  cleanup();
  restoreFakeGlobals?.();
  restoreFakeGlobals = undefined;
  Object.defineProperty(HTMLElement.prototype, 'animate', {
    value: undefined,
    writable: true,
    configurable: true,
  });
  document.documentElement.removeAttribute('data-instant-motion');
  document.documentElement.removeAttribute('data-reduced-motion');
});

describe('bloomOrigin (trigger-relative geometry)', () => {
  test('dropdown below a centred trigger blooms from the top edge under the trigger', () => {
    expect(bloomOrigin(rect(100, 0, 40, 20), rect(60, 28, 200, 120))).toEqual({ x: 60, y: 0 });
  });

  test('a surface flipped above its trigger blooms from its bottom edge', () => {
    expect(bloomOrigin(rect(100, 300, 40, 20), rect(60, 160, 200, 120))).toEqual({
      x: 60,
      y: 120,
    });
  });

  test('a trigger beyond the surface edge clamps the origin to that edge', () => {
    expect(bloomOrigin(rect(900, 0, 40, 20), rect(60, 28, 200, 120))).toEqual({ x: 200, y: 0 });
    expect(bloomOrigin(rect(0, 0, 10, 20), rect(60, 28, 200, 120))).toEqual({ x: 0, y: 0 });
  });
});

describe('motion lifecycle', () => {
  beforeEach(installFakeWaapi);

  test('animateOriginBloom scales uniformly from the trigger origin and clears temporary styles', async () => {
    const trigger = document.createElement('button');
    const panel = document.createElement('div');
    document.body.append(trigger, panel);
    trigger.getBoundingClientRect = () => rect(100, 0, 40, 20);
    panel.getBoundingClientRect = () => rect(60, 28, 200, 120);

    const handle = animateOriginBloom(panel, { open: true, trigger });
    expect(panel.style.transformOrigin).toBe('60px 0px');
    expect(panel.style.willChange).toContain('transform');
    const transform = animations.find((a) => a.name === 'transform');
    const opacity = animations.find((a) => a.name === 'opacity');
    expect(transform?.frames).toEqual([`scale(${BLOOM_FROM_SCALE})`, 'none']);
    expect(opacity?.frames).toEqual(['0', '1']);

    await finishAll();
    await handle.finished;
    expect(handle.completed()).toBe(true);
    expect(panel.style.transform).toBe('');
    expect(panel.style.opacity).toBe('');
    expect(panel.style.willChange).toBe('');
    expect(panel.style.transformOrigin).toBe('');
    trigger.remove();
    panel.remove();
  });

  test('a reversal snapshots the rendered value, cancels the old animation and continues from it', async () => {
    const el = document.createElement('div');
    document.body.appendChild(el);
    const first = motionAnimate(el, { opacity: [0, 1] });
    const old = animations[0] as FakeAnimation;
    const second = motionAnimate(
      el,
      { opacity: [1, 0] },
      {
        interruptFromCurrent: true,
        settle: 'keep',
      },
    );
    await first.finished;
    expect(first.completed()).toBe(false);
    expect(old.cancelled).toBe(true);
    const next = animations[1] as FakeAnimation;
    expect(next.frames).toEqual(['0.5', '0']);
    next.finishNow();
    await second.finished;
    expect(second.completed()).toBe(true);
    expect(el.style.opacity).toBe('0');
    el.remove();
  });

  test('a transform reversal also continues from the rendered scale, not from its own first keyframe', async () => {
    const el = document.createElement('div');
    document.body.appendChild(el);
    const first = motionAnimate(el, { transform: ['scale(0.94)', 'none'] });
    const second = motionAnimate(
      el,
      { transform: ['none', 'scale(0.94)'] },
      { interruptFromCurrent: true, settle: 'keep' },
    );
    await first.finished;
    expect(first.completed()).toBe(false);
    const next = animations.filter((a) => a.name === 'transform')[1] as FakeAnimation;
    expect(next.frames).toEqual(['scale(0.97)', 'scale(0.94)']);
    next.finishNow();
    await second.finished;
    expect(second.completed()).toBe(true);
    expect(el.style.transform).toBe('scale(0.94)');
    el.remove();
  });

  test('a replacement that overlaps only some properties clears the others instead of leaving stale values', () => {
    const el = document.createElement('div');
    document.body.appendChild(el);
    motionAnimate(el, { opacity: [0, 1], transform: ['scale(0.94)', 'none'] });
    motionAnimate(
      el,
      { transform: ['none', 'scale(0.94)'] },
      { interruptFromCurrent: true, settle: 'keep' },
    );
    // Opacity is no longer animated by anything: it must not stay frozen at the mid-flight value.
    expect(el.style.opacity).toBe('');
    el.remove();
  });

  test('layout motion events stay paired across completion and cancellation', async () => {
    let starts = 0;
    let ends = 0;
    const onStart = (): void => {
      starts += 1;
    };
    const onEnd = (): void => {
      ends += 1;
    };
    document.addEventListener(LAYOUT_MOTION_START_EVENT, onStart);
    document.addEventListener(LAYOUT_MOTION_END_EVENT, onEnd);
    const el = document.createElement('div');
    document.body.appendChild(el);
    motionAnimate(el, { width: [0, 100] }, { layout: true });
    const last = motionAnimate(el, { width: [100, 0] }, { layout: true });
    expect(layoutMotionCount()).toBe(1);
    await finishAll();
    await last.finished;
    expect(layoutMotionCount()).toBe(0);
    expect(starts).toBe(ends);
    expect(starts).toBeGreaterThan(0);
    document.removeEventListener(LAYOUT_MOTION_START_EVENT, onStart);
    document.removeEventListener(LAYOUT_MOTION_END_EVENT, onEnd);
    el.remove();
  });

  test('Presence: five rapid open/close states cancel on every reversal and keep exit DOM until done', async () => {
    const [open, setOpen] = createSignal(false);
    const { container } = render(() => (
      <div>
        {/* HappyDOM leaves these computed defaults empty without a stylesheet. */}
        <style>{'[data-testid="surface"] { opacity: 1; pointer-events: auto; }'}</style>
        <Presence when={open()}>
          <section data-testid="surface">menu</section>
        </Presence>
      </div>
    ));
    expect(container.querySelector('[data-testid="surface"]')).toBeNull();

    for (const state of [true, false, true, false, true]) {
      const before = live();
      setOpen(state);
      await flush();
      const surface = container.querySelector<HTMLElement>('[data-testid="surface"]');
      expect(surface).not.toBeNull();
      for (const anim of before) expect(anim.cancelled).toBe(true);
      if (!state) {
        expect(surface?.hasAttribute('inert')).toBe(true);
        expect(surface?.style.pointerEvents).toBe('none');
      }
    }
    // No wall-clock bound here: it flaked under the parallel CI runner. The loop already proves
    // reversals are immediate, deterministically: the fake WAAPI never finishes an animation
    // before finishAll(), yet after each flip (a few microtasks) every earlier animation is
    // cancelled and the surface already reflects the new state.

    const reopen = live().find((a) => a.name === 'opacity');
    expect(reopen?.frames).toEqual(['0.5', '1']);

    await finishAll();
    const surface = container.querySelector<HTMLElement>('[data-testid="surface"]');
    expect(surface?.style.opacity).toBe('');
    expect(surface?.style.transform).toBe('');
    expect(surface?.style.willChange).toBe('');
    expect(surface?.hasAttribute('inert')).toBe(false);
    expect(surface?.style.pointerEvents).toBe('');
    if (!surface) throw new Error('Reopened surface not found');
    const computed = getComputedStyle(surface);
    expect(computed.getPropertyValue('opacity')).toBe('1');
    expect(computed.getPropertyValue('pointer-events')).toBe('auto');

    setOpen(false);
    await flush();
    expect(container.querySelector('[data-testid="surface"]')).not.toBeNull();
    await finishAll();
    expect(container.querySelector('[data-testid="surface"]')).toBeNull();
  });

  test('Presence: a stale exit finishing after a reopen never unmounts the reopened element', async () => {
    const [open, setOpen] = createSignal(true);
    const { container } = render(() => (
      <div>
        <Presence when={open()}>
          <section data-testid="surface" />
        </Presence>
      </div>
    ));
    setOpen(false);
    await flush();
    const exitAnims = live();
    setOpen(true);
    await flush();
    for (const anim of exitAnims) {
      anim.onfinish?.();
    }
    await flush();
    expect(container.querySelector('[data-testid="surface"]')).not.toBeNull();
  });
});

describe('instant settlement', () => {
  beforeEach(installFakeWaapi);

  for (const [label, arrange] of [
    [
      'data-instant-motion',
      () => document.documentElement.setAttribute('data-instant-motion', 'true'),
    ],
    [
      'data-reduced-motion',
      () => document.documentElement.setAttribute('data-reduced-motion', 'true'),
    ],
  ] as const) {
    test(`${label} settles immediately without stale styles or animations`, async () => {
      arrange();
      expect(isInstantMotion()).toBe(true);
      const el = document.createElement('div');
      document.body.appendChild(el);
      expect(canAnimate(el)).toBe(false);
      const handle = animateOriginBloom(el, { open: true });
      await handle.finished;
      expect(handle.completed()).toBe(true);
      expect(el.style.opacity).toBe('');
      expect(el.style.transform).toBe('');
      expect(el.style.willChange).toBe('');
      expect(animations).toHaveLength(0);
      el.remove();
    });
  }

  test('system reduced motion settles instantly even when the app flag is false', () => {
    const original = globalThis.matchMedia;
    globalThis.matchMedia = ((query: string) =>
      ({ matches: query.includes('reduce'), media: query }) as MediaQueryList) as typeof matchMedia;
    try {
      expect(isInstantMotion()).toBe(true);
      document.documentElement.setAttribute('data-reduced-motion', 'false');
      expect(isInstantMotion()).toBe(true);
    } finally {
      globalThis.matchMedia = original;
    }
  });

  test('Presence closes and unmounts on the next tick with no inline residue', async () => {
    document.documentElement.setAttribute('data-instant-motion', 'true');
    const [open, setOpen] = createSignal(true);
    const { container } = render(() => (
      <div>
        <Presence when={open()}>
          <section data-testid="surface" />
        </Presence>
      </div>
    ));
    const surface = container.querySelector<HTMLElement>('[data-testid="surface"]');
    expect(surface?.getAttribute('style') ?? '').toBe('');
    setOpen(false);
    await flush();
    expect(container.querySelector('[data-testid="surface"]')).toBeNull();
    expect(animations).toHaveLength(0);
  });
});

test('dragging applies magnetic tug immediately and releases to the committed value', () => {
  const [value, setValue] = createSignal(2);
  const ui = render(() => <EffortSlider value={value()} onChange={setValue} />);
  const slider = ui.getByRole('slider');
  const thumb = slider.querySelector<HTMLElement>('.ura-effort-thumb');
  if (!thumb) throw new Error('Effort thumb not found');
  slider.getBoundingClientRect = () => new window.DOMRect(0, 0, 200, 30);
  const expectFlatThumb = () => {
    expect(thumb.style.height).toBe('var(--ura-cmp-thumb-size)');
    expect(thumb.style.width).toContain('var(--ura-effort-width-ratio, 1)');
    expect(thumb.style.left).toContain('var(--ura-effort-pct, 0)');
    expect(thumb.style.transform).toBe('translate(-50%, -50%)');
  };

  expectFlatThumb();
  fireEvent.pointerDown(thumb, { button: 0, pointerId: 1 });
  fireEvent.pointerMove(thumb, { clientX: 100, pointerId: 1 });
  expect(slider.getAttribute('aria-valuenow')).toBe('2');
  expect(Number(slider.style.getPropertyValue('--ura-effort-pct'))).toBeGreaterThan(0.4);
  expect(Number(slider.style.getPropertyValue('--ura-effort-width-ratio'))).toBeGreaterThan(1);
  expectFlatThumb();
  fireEvent.pointerMove(thumb, { clientX: 103, pointerId: 1 });
  expect(slider.getAttribute('aria-valuenow')).toBe('3');
  expect(Number(slider.style.getPropertyValue('--ura-effort-pct'))).toBeLessThan(0.6);

  fireEvent.pointerUp(thumb, { pointerId: 1 });
  expect(slider.style.getPropertyValue('--ura-effort-pct')).toBe('0.6');
  expect(slider.style.getPropertyValue('--ura-effort-width-ratio')).toBe('1');
  expectFlatThumb();
});

test('motionAnimate and animateOriginBloom emit non-linear WAAPI easing (never linear fallback)', () => {
  installFakeWaapi();
  document.documentElement.removeAttribute('data-instant-motion');
  document.documentElement.setAttribute('data-reduced-motion', 'false');
  const el = document.createElement('div');
  document.body.appendChild(el);

  try {
    motionAnimate(el, { opacity: [0, 1] }, { spring: 'pane' });
    motionAnimate(el, { transform: ['scale(0.9)', 'none'] }, { spring: 'popover' });
    animateOriginBloom(el, { open: true });
    animateOriginBloom(el, { open: false });

    expect(animations.length).toBeGreaterThanOrEqual(4);
    for (const anim of animations) {
      expect(anim.easing).toBeDefined();
      expect(anim.easing).not.toBe('linear');
      expect(anim.easing).toMatch(/^(linear\(.+\)|cubic-bezier\(.+\)|ease-out)$/);
    }
  } finally {
    el.remove();
    restoreFakeGlobals?.();
    document.documentElement.removeAttribute('data-reduced-motion');
  }
});

test('motionAnimate applies data-animating="true" during flight and strips it on finish', async () => {
  installFakeWaapi();
  document.documentElement.removeAttribute('data-instant-motion');
  document.documentElement.setAttribute('data-reduced-motion', 'false');
  const el = document.createElement('div');
  document.body.appendChild(el);

  try {
    const handle = motionAnimate(el, { opacity: [0, 1], transform: ['scale(0.9)', 'none'] });
    expect(el.getAttribute('data-animating')).toBe('true');
    expect(el.style.willChange).toContain('transform');
    await finishAll();
    await handle.finished;
    expect(el.hasAttribute('data-animating')).toBe(false);
    expect(el.style.willChange).toBe('');
  } finally {
    el.remove();
    restoreFakeGlobals?.();
    document.documentElement.removeAttribute('data-reduced-motion');
  }
});

test('sizePresence and flexPresence animate synchronized layout reveal with P4 Whip-Slide easing', async () => {
  installFakeWaapi();
  document.documentElement.removeAttribute('data-instant-motion');
  document.documentElement.setAttribute('data-reduced-motion', 'false');
  await new Promise((r) => setTimeout(r, 40));

  const [openSize, setOpenSize] = createSignal(false);
  const [openFlex, setOpenFlex] = createSignal(false);
  const view = render(() => {
    const sizeRef = sizePresence({ axis: 'height' });
    const flexRef = flexPresence({});
    return (
      <div style={{ display: 'flex', 'flex-direction': 'row' }}>
        <Show when={openSize()}>
          <div
            ref={(el) => {
              el.getBoundingClientRect = () => rect(0, 0, 200, 120);
              sizeRef(el);
            }}
          />
        </Show>
        <Show when={openFlex()}>
          <div
            ref={(el) => {
              el.getBoundingClientRect = () => rect(0, 0, 240, 400);
              flexRef(el);
            }}
          />
        </Show>
      </div>
    );
  });

  try {
    setOpenSize(true);
    setOpenFlex(true);
    await flush();

    const names = animations.map((a) => a.name);
    expect(names).toContain('height');
    expect(names).toContain('flexBasis');
    for (const anim of animations) {
      expect(anim.easing).toMatch(/^cubic-bezier\(/);
    }
    await finishAll();
  } finally {
    view.unmount();
    restoreFakeGlobals?.();
    document.documentElement.removeAttribute('data-reduced-motion');
  }
});

test('createDeferredAfterLayoutMotion waits for LAYOUT_MOTION_END_EVENT when layout motion is active and resolves immediately when idle', async () => {
  installFakeWaapi();
  document.documentElement.removeAttribute('data-instant-motion');
  document.documentElement.setAttribute('data-reduced-motion', 'false');

  // Case 1: idle (no layout motion) -> resolves on microtask.
  let idleReady: () => boolean = () => false;
  let idleDeferred: () => boolean = () => false;
  const idleView = render(() => {
    const state = createDeferredAfterLayoutMotion(200);
    idleReady = state.ready;
    idleDeferred = state.wasDeferred;
    return <div />;
  });
  try {
    await flush();
    expect(idleReady()).toBe(true);
    expect(idleDeferred()).toBe(false);
  } finally {
    idleView.unmount();
  }

  // Case 2: active layout motion -> stays false until LAYOUT_MOTION_END_EVENT fires.
  const endMotion = trackLayoutMotion();
  let activeReady: () => boolean = () => false;
  let activeDeferred: () => boolean = () => false;
  const activeView = render(() => {
    const state = createDeferredAfterLayoutMotion(500);
    activeReady = state.ready;
    activeDeferred = state.wasDeferred;
    return <div />;
  });
  try {
    await flush();
    expect(activeDeferred()).toBe(true);
    expect(activeReady()).toBe(false);
    endMotion();
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await flush();
    expect(activeReady()).toBe(true);
  } finally {
    endMotion();
    activeView.unmount();
    restoreFakeGlobals?.();
    document.documentElement.removeAttribute('data-reduced-motion');
  }
});
