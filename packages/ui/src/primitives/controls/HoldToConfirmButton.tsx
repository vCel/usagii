import type { JSX } from '@solidjs/web';
import { createSignal, flush, onCleanup, Show } from 'solid-js';
import { cn } from '../../lib/cn';
import { Check } from '../icon';

/** Visual variant of {@link HoldToConfirmButton}. */
export type HoldToConfirmVariant = 'destructive' | 'secondary';

/** Props for {@link HoldToConfirmButton}. */
export interface HoldToConfirmButtonProps {
  /** Resting button label (e.g. "Hold to delete"). */
  readonly label: string;
  /** Optional label displayed while holding (defaults to `label`). */
  readonly holdingLabel?: string;
  /** Optional label displayed briefly after confirmation (defaults to `label`). */
  readonly confirmedLabel?: string;
  /** Leading icon for resting/holding states. */
  readonly icon?: JSX.Element;
  /** Icon for confirmed state (defaults to `<Check />`). */
  readonly confirmedIcon?: JSX.Element;
  /** Visual variant (`destructive` = safety error sweep; `secondary` = accent sweep). */
  readonly variant?: HoldToConfirmVariant;
  /** Hold duration in milliseconds before `onConfirm` fires (default `1150`). */
  readonly durationMs?: number;
  /** When set, returns from confirmed state back to idle after this delay (ms). */
  readonly resetAfterMs?: number;
  readonly disabled?: boolean;
  readonly ariaLabel?: string;
  readonly title?: string;
  readonly class?: string;
  /**
   * Called once hold completes. Return `false` (or a Promise resolving to `false` / rejecting)
   * to signal failure and immediately reset the button back to idle.
   */
  readonly onConfirm: () => unknown;
  readonly onCancel?: () => void;
}

const DEFAULT_DURATION_MS = 1150;
const UNWIND_DURATION_MS = 240;

/**
 * @primitive HoldToConfirmButton
 * @invariants
 * - `9999px` pill button (`32px` standard `md` height) guarding destructive or irreversible actions
 *   via continuous press-and-hold (`pointerdown` with `setPointerCapture`, plus keyboard `Space` / `Enter`
 *   hold and `Escape` cancel).
 * - Zero layout shift: renders invisible CSS Grid sizers for resting, holding, and confirmed states
 *   with identical font weight so button width never changes during hold, unwind, or completion.
 * - Interruptible progress sweep driven by `requestAnimationFrame` (`--ura-hold-progress` `0..1`) with
 *   dual-layer `clip-path` fill inversion so text contrast stays WCAG AA across every frame. Releasing
 *   early smoothly unwinds progress back to `0` from the live presentation value without firing `onConfirm`.
 * - Domain-free: zero `features/*`, `adapters/*`, or raw color/px literals.
 * @consumers `SubagentsSettingsPanel` (Hold to delete, Hold to restore defaults), future `ProvidersPanel`
 *   key revocation and permanent thread deletion
 */
export function HoldToConfirmButton(props: HoldToConfirmButtonProps): JSX.Element {
  const [progress, setProgress] = createSignal(0);
  const [holding, setHolding] = createSignal(false);
  const [confirmed, setConfirmed] = createSignal(false);

  let rafId: number | null = null;
  let lastTs: number | null = null;
  let resetTimer: ReturnType<typeof setTimeout> | undefined;
  let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  const durationMs = (): number => Math.max(0, props.durationMs ?? DEFAULT_DURATION_MS);
  const variant = (): HoldToConfirmVariant => props.variant ?? 'destructive';
  const holdingText = (): string => props.holdingLabel ?? props.label;
  const confirmedText = (): string => props.confirmedLabel ?? props.label;

  const stopLoop = (): void => {
    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
    }
    rafId = null;
    lastTs = null;
    if (fallbackTimer !== undefined) {
      clearTimeout(fallbackTimer);
      fallbackTimer = undefined;
    }
  };

  const resetToIdle = (): void => {
    if (resetTimer !== undefined) {
      clearTimeout(resetTimer);
      resetTimer = undefined;
    }
    flush(() => {
      setConfirmed(false);
      setProgress(0);
    });
  };

  const complete = (): void => {
    stopLoop();
    flush(() => {
      setProgress(1);
      setHolding(false);
      setConfirmed(true);
    });
    let result: unknown;
    try {
      result = props.onConfirm();
    } catch {
      resetToIdle();
      return;
    }
    if (result === false) {
      resetToIdle();
      return;
    }
    const scheduleReset = (): void => {
      const resetMs = props.resetAfterMs;
      if (resetMs !== undefined && resetMs > 0) {
        resetTimer = setTimeout(() => {
          resetTimer = undefined;
          setConfirmed(false);
          setProgress(0);
        }, resetMs);
      }
    };
    if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
      void Promise.resolve(result).then(
        (resolved) => {
          // The button may unmount while `onConfirm` is pending (e.g. after a delete).
          if (disposed) return;
          if (resolved === false) {
            resetToIdle();
            return;
          }
          scheduleReset();
        },
        () => {
          if (!disposed) resetToIdle();
        },
      );
      return;
    }
    scheduleReset();
  };

  const tick = (ts: number): void => {
    if (lastTs === null) lastTs = ts;
    const dt = Math.max(0, ts - lastTs);
    lastTs = ts;

    if (holding() && !confirmed()) {
      const dur = durationMs();
      const next = dur <= 0 ? 1 : Math.min(1, progress() + dt / dur);
      flush(() => setProgress(next));
      if (next >= 1) {
        complete();
        return;
      }
      rafId = requestAnimationFrame(tick);
      return;
    }

    if (!confirmed() && progress() > 0) {
      const next = Math.max(0, progress() - dt / UNWIND_DURATION_MS);
      flush(() => setProgress(next));
      if (next > 0) {
        rafId = requestAnimationFrame(tick);
        return;
      }
    }
    rafId = null;
    lastTs = null;
  };

  const startHold = (): void => {
    if (props.disabled || confirmed() || holding()) return;
    if (resetTimer !== undefined) {
      clearTimeout(resetTimer);
      resetTimer = undefined;
    }
    setProgress(0);
    setHolding(true);
    const dur = durationMs();
    if (dur <= 0) {
      complete();
      return;
    }
    if (typeof requestAnimationFrame === 'function') {
      lastTs = null;
      if (rafId === null) rafId = requestAnimationFrame(tick);
    } else {
      fallbackTimer = setTimeout(complete, dur);
    }
  };

  const cancelHold = (): void => {
    if (!holding() || confirmed()) return;
    setHolding(false);
    props.onCancel?.();
    if (fallbackTimer !== undefined) {
      clearTimeout(fallbackTimer);
      fallbackTimer = undefined;
      setProgress(0);
      return;
    }
    if (typeof requestAnimationFrame === 'function') {
      lastTs = null;
      if (rafId === null && progress() > 0) rafId = requestAnimationFrame(tick);
    } else {
      setProgress(0);
    }
  };

  onCleanup(() => {
    disposed = true;
    stopLoop();
    if (resetTimer !== undefined) clearTimeout(resetTimer);
  });

  const activeText = (): string =>
    confirmed() ? confirmedText() : holding() ? holdingText() : props.label;

  const activeIcon = (): JSX.Element =>
    confirmed()
      ? (props.confirmedIcon ?? (
          <Check class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        ))
      : props.icon;

  return (
    <button
      type="button"
      disabled={props.disabled}
      aria-label={props.ariaLabel ?? props.label}
      title={props.title}
      data-hold-to-confirm="true"
      data-variant={variant()}
      data-holding={holding() ? 'true' : 'false'}
      data-confirmed={confirmed() ? 'true' : 'false'}
      style={{ '--ura-hold-progress': String(progress()) }}
      class={cn('ura-hold-btn', props.class)}
      onPointerDown={(event) => {
        if (props.disabled || event.button !== 0) return;
        event.currentTarget.setPointerCapture?.(event.pointerId);
        startHold();
      }}
      onPointerUp={cancelHold}
      onPointerCancel={cancelHold}
      onLostPointerCapture={cancelHold}
      onKeyDown={(event) => {
        if (props.disabled) return;
        if ((event.key === ' ' || event.key === 'Enter') && !event.repeat) {
          event.preventDefault();
          startHold();
        } else if (event.key === 'Escape') {
          cancelHold();
        }
      }}
      onKeyUp={(event) => {
        if (event.key === ' ' || event.key === 'Enter') {
          cancelHold();
        }
      }}
      onBlur={cancelHold}
    >
      {/* Invisible sizers lock button width to the widest label state — zero layout shift. */}
      <span class="ura-hold-sizer" aria-hidden="true">
        <Show when={props.icon}>{(icon) => <span class="ura-hold-icon">{icon()}</span>}</Show>
        <span>{props.label}</span>
      </span>
      <Show when={props.holdingLabel && props.holdingLabel !== props.label}>
        <span class="ura-hold-sizer" aria-hidden="true">
          <Show when={props.icon}>{(icon) => <span class="ura-hold-icon">{icon()}</span>}</Show>
          <span>{props.holdingLabel}</span>
        </span>
      </Show>
      <Show when={props.confirmedLabel && props.confirmedLabel !== props.label}>
        <span class="ura-hold-sizer" aria-hidden="true">
          <span class="ura-hold-icon">
            {props.confirmedIcon ?? <Check class="stroke-icon w-3.5 h-3.5 shrink-0" />}
          </span>
          <span>{props.confirmedLabel}</span>
        </span>
      </Show>

      {/* Resting / active foreground layer */}
      <span class="ura-hold-layer">
        <Show when={activeIcon()}>{(icon) => <span class="ura-hold-icon">{icon()}</span>}</Show>
        <span>{activeText()}</span>
      </span>

      {/* Sweeping fill + pixel-matched inverted label layer via clip-path */}
      <span class="ura-hold-fill-layer" aria-hidden="true">
        <Show when={activeIcon()}>{(icon) => <span class="ura-hold-icon">{icon()}</span>}</Show>
        <span>{activeText()}</span>
      </span>
    </button>
  );
}
