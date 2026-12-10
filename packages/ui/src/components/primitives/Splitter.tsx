import type { JSX } from '@solidjs/web';
import { createSignal, onCleanup } from 'solid-js';
import { cn } from '../../lib/cn';

export interface SplitterProps {
  readonly orientation: 'vertical' | 'horizontal';
  readonly ariaLabel: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step?: number;
  readonly shiftStep?: number;
  readonly onChange: (next: number, commit: boolean) => void;
  readonly onReset: () => void;
  readonly onDragStateChange?: (dragging: boolean) => void;
  /** Computes a new value from a pointer clientX/clientY coordinate during drag. */
  readonly resolvePointerValue?: (clientX: number, clientY: number) => number;
  /** Zero-width seam between joined panes: the grab area overlaps both neighbours instead of opening a gap. */
  readonly seam?: boolean;
  /** 8px recessed gutter between separate rounded cards with a centered hover pill. */
  readonly gutter?: boolean;
}

/**
 * @primitive Splitter
 * @invariants
 * - Lives in `components/primitives/` (outside `src/primitives/`) but is the only resize divider used by layout hosts;
 *   zero `features/*` imports. Focusable native `<hr>` (implicit separator role, `aria-value*`) with keyboard steps
 *   (`step` / `shiftStep`), double-click reset (`onReset`), pointer drag (`resolvePointerValue`) and `onChange(next, commit)`; `data-dragging` while dragging.
 * - Three closed modes: default (`w-1` / `h-1` strip lit by `--element-fill-*` on hover/focus), `seam` (zero-width:
 *   `8px` grab area overlapping both neighbours via `-mx-1` / `-my-1`), and `gutter` (`8px` `w-2` / `h-2` recessed gap
 *   between separate rounded cards, no overlap). `seam` and `gutter` draw only the centered `ura-seam` hover/focus/drag
 *   pill (`--ura-seam-thickness` `2px` x `--ura-seam-length` `40px`, `text-border-strong` currentColor) instead of
 *   lighting the whole strip.
 * @consumers `<RightSplitHost />` (gutter / seam), `<BottomDrawerHost />`, `<SecondaryDrawerHost />` (seam), `<PaneAside />` (seam)
 */
export function Splitter(props: SplitterProps): JSX.Element {
  let cleanUpDrag: (() => void) | null = null;
  const [dragging, setDragging] = createSignal(false);

  onCleanup(() => {
    cleanUpDrag?.();
  });

  const handleKeyDown = (event: KeyboardEvent): void => {
    const isVertical = props.orientation === 'vertical';
    const step = event.shiftKey ? (props.shiftStep ?? (props.step ?? 16) * 4) : (props.step ?? 16);

    // Horizontal splitters sit above the panel they size (pointer drag up grows it), so ArrowUp grows too.
    if ((isVertical && event.key === 'ArrowRight') || (!isVertical && event.key === 'ArrowUp')) {
      event.preventDefault();
      props.onChange(Math.min(props.max, props.value + step), true);
      return;
    }
    if ((isVertical && event.key === 'ArrowLeft') || (!isVertical && event.key === 'ArrowDown')) {
      event.preventDefault();
      props.onChange(Math.max(props.min, props.value - step), true);
      return;
    }
    if (event.key === 'Home') {
      event.preventDefault();
      props.onChange(props.min, true);
      return;
    }
    if (event.key === 'End') {
      event.preventDefault();
      props.onChange(props.max, true);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      props.onReset();
    }
  };

  const handlePointerDown = (event: PointerEvent): void => {
    if (event.button !== 0 || typeof window === 'undefined') return;
    event.preventDefault();
    const startX = event.clientX;
    const startY = event.clientY;
    const startVal = props.value;
    let latestVal = startVal;
    setDragging(true);
    props.onDragStateChange?.(true);

    const onMove = (moveEvent: PointerEvent): void => {
      if (props.resolvePointerValue) {
        latestVal = props.resolvePointerValue(moveEvent.clientX, moveEvent.clientY);
      } else {
        const delta =
          props.orientation === 'vertical'
            ? moveEvent.clientX - startX
            : startY - moveEvent.clientY;
        latestVal = startVal + delta;
      }
      props.onChange(latestVal, false);
    };

    const stop = (): void => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      cleanUpDrag = null;
      setDragging(false);
      props.onDragStateChange?.(false);
    };

    const onUp = (): void => {
      stop();
      props.onChange(latestVal, true);
    };

    cleanUpDrag = stop;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  return (
    <hr
      tabindex={0}
      aria-label={props.ariaLabel}
      aria-orientation={props.orientation}
      data-dragging={dragging() ? 'true' : undefined}
      aria-valuenow={Math.round(props.value * 100) / 100}
      aria-valuemin={props.min}
      aria-valuemax={props.max}
      onKeyDown={handleKeyDown}
      onDblClick={() => props.onReset()}
      onPointerDown={handlePointerDown}
      class={cn(
        'm-0 border-0 rounded-pill bg-transparent shrink-0 select-none transition-colors duration-fast',
        // Seams and gutters draw their own short pill (ura-seam) instead of lighting up the whole grab strip.
        !props.seam &&
          !props.gutter &&
          'hover:bg-element-fill-hover focus-visible:bg-element-fill-selected focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring',
        (props.seam === true || props.gutter === true) &&
          'text-border-strong focus-visible:outline-none',
        props.orientation === 'vertical' ? 'h-full cursor-col-resize' : 'w-full cursor-row-resize',
        props.orientation === 'vertical' && !props.seam && !props.gutter && 'w-1',
        props.orientation === 'horizontal' && !props.seam && !props.gutter && 'h-1',
        props.orientation === 'vertical' &&
          props.seam === true &&
          'ura-seam relative z-10 w-2 -mx-1',
        props.orientation === 'horizontal' &&
          props.seam === true &&
          'ura-seam relative z-10 h-2 -my-1',
        props.orientation === 'vertical' && props.gutter === true && 'ura-seam relative z-10 w-2',
        props.orientation === 'horizontal' && props.gutter === true && 'ura-seam relative z-10 h-2',
      )}
    />
  );
}
