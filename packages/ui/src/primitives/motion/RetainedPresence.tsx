import type { JSX } from '@solidjs/web';
import {
  createEffect,
  createSignal,
  onCleanup,
  children as resolveChildren,
  Show,
  untrack,
} from 'solid-js';
import { type MotionHandle, stopMotion } from './animate';
import { animateOriginBloom, type BloomRect } from './bloom';

/** Props for {@link Presence}. */
export interface PresenceProps {
  readonly when: boolean;
  /** Run the enter motion when mounted already open (default `false`: restored surfaces just appear). */
  readonly appear?: boolean;
  /** Trigger the default origin bloom grows out of. */
  readonly origin?: Element | BloomRect;
  /** Replaces the default origin bloom-in. Runs on the same retained element on every (re)open. */
  readonly enter?: (el: HTMLElement) => MotionHandle | undefined;
  /** Replaces the default origin bloom-out. The element stays mounted until its handle finishes. */
  readonly exit?: (el: HTMLElement) => MotionHandle | undefined;
  /** A single element root. */
  readonly children: JSX.Element;
}

const PRESENCE_STATE_ATTR = 'data-presence';

function setExiting(el: HTMLElement, exiting: boolean): void {
  el.setAttribute(PRESENCE_STATE_ATTR, exiting ? 'exit' : 'enter');
  if (exiting) {
    el.setAttribute('inert', '');
    el.style.pointerEvents = 'none';
  } else {
    el.removeAttribute('inert');
    el.style.removeProperty('pointer-events');
  }
}

function PresenceChild(props: {
  readonly children: JSX.Element;
  readonly onElement: (el: HTMLElement | undefined) => void;
  readonly onMounted: (el: HTMLElement) => void;
}): JSX.Element {
  const resolved = resolveChildren(() => props.children);
  const el = resolved.toArray().find((node): node is HTMLElement => node instanceof HTMLElement);
  props.onElement(el);
  createEffect(
    () => undefined,
    () => {
      if (el) props.onMounted(el);
    },
  );
  onCleanup(() => {
    // After a finished exit nothing is running; on disposal mid-motion this keeps layout events paired.
    if (el) stopMotion(el);
    props.onElement(undefined);
  });
  return resolved();
}

/**
 * @primitive Presence
 * @invariants
 * - Retained DOM: closing keeps the same element mounted (inert, `pointer-events: none`) until its exit
 *   handle finishes; reopening mid-exit reverses on that element instead of remounting it.
 * - Every toggle bumps a generation; only the exit of the current generation may unmount, so a stale exit
 *   callback never removes a reopened element.
 * - Motion runs through `motionAnimate` (default: `animateOriginBloom`), so reversals cancel and continue from
 *   the rendered value, and instant motion settles and unmounts on the next microtask.
 * - Disposal stops the element's running motions, keeping layout-motion events paired.
 * @consumers Declarative open/close surfaces that need a retained, inert exit. No host mounts it yet: `GlassPopover`/`GlassMenu` use `createPopoverBloom` and the drawer/split hosts use `createPresence`; covered by `motion.test.tsx`.
 */
export function Presence(props: PresenceProps): JSX.Element {
  const [mounted, setMounted] = createSignal(untrack(() => Boolean(props.when)));
  let el: HTMLElement | undefined;
  let generation = 0;
  let enterOnMount = untrack(() => Boolean(props.when && props.appear));

  const runEnter = (node: HTMLElement): void => {
    setExiting(node, false);
    if (props.enter) props.enter(node);
    else animateOriginBloom(node, { open: true, trigger: props.origin });
  };

  const runExit = (node: HTMLElement): void => {
    const id = generation;
    setExiting(node, true);
    const handle = props.exit
      ? props.exit(node)
      : animateOriginBloom(node, { open: false, trigger: props.origin });
    if (!handle) {
      setMounted(false);
      return;
    }
    void handle.finished.then(() => {
      if (id === generation) setMounted(false);
    });
  };

  let hasInitialized = false;
  createEffect(
    () => Boolean(props.when),
    (show) => {
      if (!hasInitialized) {
        hasInitialized = true;
        return;
      }
      generation += 1;
      if (show) {
        if (mounted() && el) runEnter(el);
        else {
          enterOnMount = true;
          setMounted(true);
        }
      } else if (mounted() && el) {
        runExit(el);
      } else {
        setMounted(false);
      }
    },
  );

  return (
    <Show when={mounted()}>
      <PresenceChild
        onElement={(node) => {
          el = node;
        }}
        onMounted={(node) => {
          if (!enterOnMount) return;
          enterOnMount = false;
          runEnter(node);
        }}
      >
        {props.children}
      </PresenceChild>
    </Show>
  );
}
