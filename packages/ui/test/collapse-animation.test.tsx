import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { createNoopChatIpc } from '../src/AppShell';
import { Timeline } from '../src/components/chat/Timeline';
import { ThinkingBlock } from '../src/components/chat/thinking/ThinkingBlock';
import { createChatSession, type HydratedTurn } from '../src/lib/chat-session';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import { Collapse } from '../src/primitives/motion/Collapse';

interface RecordedAnimation {
  readonly el: HTMLElement;
  readonly keyframes: Keyframe[];
  readonly options: KeyframeAnimationOptions;
  cancelled: boolean;
  finish: () => void;
}

let recorded: RecordedAnimation[] = [];

function installMockWaapi(contentHeight = 120): () => void {
  recorded = [];
  const origAnimate = HTMLElement.prototype.animate;
  const origGetBcr = HTMLElement.prototype.getBoundingClientRect;
  const origScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight');

  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
    configurable: true,
    get(this: HTMLElement) {
      if (this.hidden) return 0;
      return contentHeight;
    },
  });

  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement): DOMRect {
    if (this.hidden) {
      return {
        x: 0,
        y: 0,
        width: 400,
        height: 0,
        top: 0,
        left: 0,
        right: 400,
        bottom: 0,
        toJSON: () => ({}),
      } as DOMRect;
    }
    const inlineH = Number.parseFloat(this.style.height);
    const h = Number.isFinite(inlineH) ? inlineH : contentHeight;
    return {
      x: 0,
      y: 0,
      width: 400,
      height: h,
      top: 0,
      left: 0,
      right: 400,
      bottom: h,
      toJSON: () => ({}),
    } as DOMRect;
  };

  Object.defineProperty(HTMLElement.prototype, 'animate', {
    configurable: true,
    writable: true,
    value(
      this: HTMLElement,
      keyframes: Keyframe[],
      options: KeyframeAnimationOptions = {},
    ): Animation {
      let resolveFinished!: () => void;
      let rejectFinished!: (err: unknown) => void;
      const finished = new Promise<Animation>((resolve, reject) => {
        resolveFinished = () => resolve(anim);
        rejectFinished = reject;
      });
      const entry: RecordedAnimation = {
        el: this,
        keyframes,
        options,
        cancelled: false,
        finish: () => resolveFinished(),
      };
      recorded.push(entry);
      const anim = {
        finished,
        cancel() {
          entry.cancelled = true;
          rejectFinished(new Error('cancelled'));
        },
      } as unknown as Animation;
      return anim;
    },
  });

  return () => {
    Object.defineProperty(HTMLElement.prototype, 'animate', {
      configurable: true,
      writable: true,
      value: origAnimate,
    });
    HTMLElement.prototype.getBoundingClientRect = origGetBcr;
    if (origScrollHeight) {
      Object.defineProperty(HTMLElement.prototype, 'scrollHeight', origScrollHeight);
    } else {
      // No own descriptor before the mock: remove it, or the fake scrollHeight leaks into later test files.
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollHeight');
    }
  };
}

let restoreWaapi: (() => void) | undefined;

beforeEach(() => {
  document.documentElement.setAttribute('data-reduced-motion', 'false');
  restoreWaapi = installMockWaapi(120);
});

afterEach(() => {
  cleanup();
  restoreWaapi?.();
  document.documentElement.removeAttribute('data-reduced-motion');
});

describe('Collapse and ThinkingBlock animations (repro)', () => {
  test('1. Standalone Collapse animates both open and close with non-zero height keyframes', async () => {
    const [open, setOpen] = createSignal(false);
    const view = render(() => (
      <Collapse open={open()}>
        <div>Body</div>
      </Collapse>
    ));

    const el = view.container.firstElementChild as HTMLElement;
    expect(el.hidden).toBe(true);

    // Open
    setOpen(true);
    expect(recorded.length).toBe(1);
    expect(recorded[0]?.keyframes[0]?.height).toBe('0px');
    expect(recorded[0]?.keyframes[1]?.height).toBe('120px');
    recorded[0]?.finish();
    await Promise.resolve();
    await Promise.resolve();

    // Close
    setOpen(false);
    expect(recorded.length).toBe(2);
    expect(recorded[1]?.keyframes[0]?.height).toBe('120px');
    expect(recorded[1]?.keyframes[1]?.height).toBe('0px');
    expect(recorded[1]?.cancelled).toBe(false);
    expect(view.container.firstElementChild?.hasAttribute('hidden')).toBe(false);
    recorded[1]?.finish();
    await Promise.resolve();
    await Promise.resolve();
    expect(view.container.firstElementChild?.hasAttribute('hidden')).toBe(true);
  });

  test('Collapse keeps layout-motion events paired across finish, retoggle cancel and unmount', async () => {
    const events: string[] = [];
    const onStart = (): void => void events.push('start');
    const onEnd = (): void => void events.push('end');
    document.addEventListener('ura:layoutmotionstart', onStart);
    document.addEventListener('ura:layoutmotionend', onEnd);
    try {
      const [open, setOpen] = createSignal(false);
      const view = render(() => (
        <Collapse open={open()}>
          <div>Body</div>
        </Collapse>
      ));

      setOpen(true);
      expect(events).toEqual(['start']);
      recorded[0]?.finish();
      await Promise.resolve();
      await Promise.resolve();
      expect(events).toEqual(['start', 'end']);

      const starts = (): number => events.filter((e) => e === 'start').length;
      const ends = (): number => events.filter((e) => e === 'end').length;

      // A retoggle back to the same height cancels the running animation and starts none: spans stay paired.
      setOpen(false);
      expect(starts()).toBe(ends() + 1);
      setOpen(true);
      expect(starts()).toBe(ends());

      // Unmounting mid-flight must close the span.
      setOpen(false);
      expect(starts()).toBe(ends() + 1);
      view.unmount();
      expect(starts()).toBe(ends());
    } finally {
      document.removeEventListener('ura:layoutmotionstart', onStart);
      document.removeEventListener('ura:layoutmotionend', onEnd);
    }
  });

  test('2. ThinkingBlock with tools animates closing when live transitions true -> false', async () => {
    const [live, setLive] = createSignal(true);
    const [status, setStatus] = createSignal<'in_progress' | 'completed'>('in_progress');
    const view = render(() => (
      <ThinkingBlock
        live={live()}
        activity={[
          { kind: 'thought', id: 'th-1', text: 'Let me check the files.' },
          {
            kind: 'tool',
            id: 't-1',
            toolCallId: 'tc-1',
            title: 'shell',
            toolKind: 'execute',
            status: status(),
            command: 'git status',
            exitCode: 0,
          },
        ]}
        plan={[]}
        thoughtText="Let me check the files."
      />
    ));

    const countBefore = recorded.length;
    setStatus('completed');
    setLive(false);
    const closeAnims = recorded.slice(countBefore);
    // Expect a closing animation to have started when transitioning from live -> settled
    expect(closeAnims.length).toBeGreaterThan(0);
    expect(view.container.querySelector('.ura-thinking')).toBeTruthy();
  });

  test('3. ThinkingBlock inside Timeline does not remount or cancel Collapse animation when ResizeObserver fires or turn updates', async () => {
    const baseTurn: HydratedTurn = {
      turnId: 'turn-1',
      presetId: 'builder',
      presetVersion: 1,
      route: 'openrouter',
      harnessId: null,
      model: 'test-model',
      effort: null,
      permission: null,
      prompt: 'hi',
      parts: [],
      assistantText: 'Done.',
      thoughtText: 'First thought paragraph.',
      activity: [{ kind: 'thought', id: 'th-1', text: 'First thought paragraph.' }],
      plan: [],
      tools: [],
      approvals: [],
      handoffs: [],
      status: 'completed',
      needsReview: false,
      unknownVariants: [],
      reason: '',
      lastSeq: '0',
      byteEnd: 0,
      startedAt: 1000,
      endedAt: 3000,
    };
    const [turns, setTurns] = createSignal<readonly HydratedTurn[]>([baseTurn]);
    const session = {
      ...createChatSession(createNoopChatIpc()),
      activeThread: () => ({
        threadId: 'thread-1',
        title: 'Test',
        pinned: false,
        archived: false,
        createdAt: 0,
        updatedAt: 0,
        activeTurnId: null,
        turns: turns(),
      }),
      activeThreadId: () => 'thread-1',
    };

    const view = render(() => <Timeline session={session} />);
    const toggleBtn = view.getByRole('button', { name: /Thought/i });
    const collapseId = toggleBtn.getAttribute('aria-controls') ?? '';
    const collapseElBefore = document.getElementById(collapseId);
    expect(collapseElBefore).toBeTruthy();

    // Open the thought disclosure
    fireEvent.click(toggleBtn);
    expect(recorded.length).toBe(1);
    const openAnim = recorded[0];
    expect(openAnim?.cancelled).toBe(false);

    // Simulate a poll/state refresh producing a new turn object (same turnId) mid-animation
    setTurns([{ ...baseTurn, assistantText: 'Done.' }]);
    await Promise.resolve();

    const collapseElAfter = document.getElementById(collapseId);
    expect(collapseElAfter).toBe(collapseElBefore);
    expect(openAnim?.cancelled).toBe(false);
  });

  test('4. Thought-only ThinkingBlock animates closing when live transitions true -> false', async () => {
    const [live, setLive] = createSignal(true);
    const view = render(() => (
      <ThinkingBlock
        live={live()}
        activity={[{ kind: 'thought', id: 'th-1', text: 'Reasoning through the bug.' }]}
        plan={[]}
        thoughtText="Reasoning through the bug."
      />
    ));

    const countBefore = recorded.length;
    setLive(false);
    const closeAnims = recorded.slice(countBefore);
    expect(closeAnims.length).toBe(1);
    expect(closeAnims[0]?.keyframes[0]?.height).toBe('120px');
    expect(closeAnims[0]?.keyframes[1]?.height).toBe('0px');
    expect(
      view.container.querySelector('[data-collapse-open="false"]')?.hasAttribute('hidden'),
    ).toBe(false);
    closeAnims[0]?.finish();
    await Promise.resolve();
    await Promise.resolve();
    expect(
      view.container.querySelector('[data-collapse-open="false"]')?.hasAttribute('hidden'),
    ).toBe(true);
  });
});
