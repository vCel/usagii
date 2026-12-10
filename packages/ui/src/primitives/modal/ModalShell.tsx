import { Dialog } from '@kobalte/core/dialog';
import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, onCleanup, Show, untrack } from 'solid-js';
import { X } from '../icon';
import {
  animateOriginBloom,
  type BloomRect,
  canAnimate,
  leaseStyles,
  type MotionHandle,
  motionAnimate,
  stopMotion,
} from '../motion';
import { setModalOverlayActive } from './modal-overlay-bridge';

export type ModalShellSize = 'sm' | 'md' | 'lg' | 'xl' | 'palette';
export type ModalShellLayout = 'default' | 'split';

/** Props for {@link ModalShell}. */
export interface ModalShellProps {
  readonly id?: string;
  readonly open: boolean;
  readonly title: JSX.Element;
  readonly description?: JSX.Element;
  readonly size?: ModalShellSize;
  readonly layout?: ModalShellLayout;
  readonly dismissible?: boolean;
  readonly modal?: boolean;
  readonly portalMount?: Element | ShadowRoot;
  readonly closeLabel?: string;
  readonly onClose: () => void;
  /** Trigger the modal blooms out of. Prefer an Element: its rect is read when each bloom starts, so an exit aims where the trigger is now; a BloomRect is a fixed snapshot. */
  readonly origin?: Element | BloomRect;
  /** Fires once the retained exit has settled (synchronously when motion cannot run). */
  readonly onExitComplete?: () => void;
  readonly footer?: JSX.Element;
  readonly children: JSX.Element;
}

const SPLIT_FRAME_CLASS =
  'ura-modal-shell pointer-events-auto relative w-full flex flex-col gap-0 p-0 rounded-floating bg-glass-floating-bg backdrop-blur-glass-floating backdrop-saturate-glass-floating border-glass-hairline border-solid border-border-subtle shadow-floating text-fg-primary font-ui overflow-hidden focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring';

const DEFAULT_FRAME_CLASS =
  'ura-modal-shell pointer-events-auto relative w-full flex flex-col gap-3 p-5 rounded-floating bg-glass-floating-bg backdrop-blur-glass-floating backdrop-saturate-glass-floating border-glass-hairline border-solid border-border-subtle shadow-floating text-fg-primary font-ui overflow-hidden focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring';

// Inline, not a class: `.ura-modal-shell[data-size]` caps lg/xl and would win over a utility class.
// Caps live in tokens.css and share `--ura-modal-gutter` with `.ura-modal-positioner` on both axes.
const SPLIT_FRAME_STYLE: JSX.CSSProperties = {
  'max-width': 'var(--ura-modal-split-frame-width)',
  height: 'var(--ura-modal-split-frame-height)',
};

/**
 * @primitive ModalShell
 * @invariants
 * - Built on `@kobalte/core/dialog` with focus management, ARIA labelling, and portal mounting.
 * - Automatically signals `setModalOverlayActive(true)` while visible, including its retained exit (and `false` once the exit settles or on unmount). The bridge registers an element-less `kind: 'modal'` overlay in `OverlayBoundsRegistry`; a `WebView2` preview tab it handles stays uncovered and shows a live CDP-screencast `<canvas>` under the backdrop while its native HWND is parked off-screen. Tabs the bridge does not handle fall back to a one-shot snapshot and hide. Invariant: native panes never clip over an open modal.
 * - Retained exit: `open={false}` closes the Kobalte dialog at once (focus trap, `aria-hidden` outside, outside-pointer blocking and dismissal all release), while `forceMount` keeps the same backdrop and frame mounted, inert and non hit-testable, until `animateOriginBloom` (frame) and the backdrop fade settle. Reopening mid-exit reverses on the same elements; a generation guard stops a stale exit from unmounting them. Without WAAPI or under instant motion the exit settles synchronously.
 * - Closing never leaves a visual overlay after the native-view bridge releases.
 * - Enforces `size` (`sm | md | lg | xl | palette`) and `dismissible` guard via CSS classes (zero raw literals).
 * - `layout: 'split'` keeps the dialog title for assistive tech only (visually hidden), floats the single close at the frame's top-right over the body's own page header, bounds the split frame via `--ura-modal-split-frame-width` / `--ura-modal-split-frame-height` (while `.ura-modal-positioner` uses `--ura-modal-gutter`), and gives the body the whole frame edge to edge (it owns padding, headings and scrolling); `default` keeps the visible header and padded, scrollable wrapper.
 * @consumers `<ModalHost />`, `ModalRegistry` (`Command Palette`, `Settings Hub`, `Confirm Gate`, `Mods Disclaimer`, `Custom Provider Wizard`, `Onboarding`)
 */
export function ModalShell(props: ModalShellProps): JSX.Element {
  const dismissible = (): boolean => props.dismissible !== false;
  const size = (): ModalShellSize => props.size ?? 'md';
  const isModal = (): boolean => props.modal !== false;
  const isSplit = (): boolean => props.layout === 'split';

  const [retained, setRetained] = createSignal(untrack(() => props.open));
  const [exitingState, setExitingState] = createSignal(false);
  const [backdropEl, setBackdropEl] = createSignal<HTMLElement | undefined>(undefined);
  const [frameEl, setFrameEl] = createSignal<HTMLElement | undefined>(undefined);
  let generation = 0;
  let releaseInert: (() => void) | undefined;

  createEffect(
    () => retained(),
    (isRetained) => {
      if (!isRetained) return undefined;
      setModalOverlayActive(true);
      return () => {
        setModalOverlayActive(false);
      };
    },
  );

  const setExiting = (exiting: boolean): void => {
    setExitingState(exiting);
    releaseInert?.();
    releaseInert = undefined;
    if (!exiting) return;
    const releases = [untrack(backdropEl), untrack(frameEl)]
      .filter((el): el is HTMLElement => el !== undefined)
      .map((el) => {
        el.setAttribute('inert', '');
        const release = leaseStyles(el, { 'pointer-events': 'none' });
        return () => {
          el.removeAttribute('inert');
          release();
        };
      });
    releaseInert = () => {
      for (const release of releases) release();
    };
  };

  const enterBackdrop = (el: HTMLElement): MotionHandle =>
    motionAnimate(el, { opacity: [0, 1] }, { spring: 'soft', interruptFromCurrent: true });
  const enterFrame = (el: HTMLElement): MotionHandle =>
    animateOriginBloom(el, { open: true, trigger: props.origin });

  const finishExit = (): void => {
    setExiting(false);
    setRetained(false);
    props.onExitComplete?.();
  };

  const runExit = (): void => {
    const id = generation;
    setExiting(true);
    const frame = untrack(frameEl);
    if (!frame || !canAnimate(frame)) {
      finishExit();
      return;
    }
    const handles = [animateOriginBloom(frame, { open: false, trigger: props.origin })];
    const backdrop = untrack(backdropEl);
    if (backdrop) {
      handles.push(
        motionAnimate(
          backdrop,
          { opacity: [1, 0] },
          { spring: 'soft', settle: 'keep', interruptFromCurrent: true },
        ),
      );
    }
    void Promise.all(handles.map((handle) => handle.finished)).then(() => {
      if (id === generation) finishExit();
    });
  };

  let hasInitialized = false;
  createEffect(
    () => props.open,
    (open) => {
      if (!hasInitialized) {
        hasInitialized = true;
        return;
      }
      generation += 1;
      if (!open) {
        if (retained()) runExit();
        return;
      }
      if (!untrack(retained)) {
        setRetained(true);
        return;
      }
      setExiting(false);
      const backdrop = untrack(backdropEl);
      const frame = untrack(frameEl);
      if (backdrop) enterBackdrop(backdrop);
      if (frame) enterFrame(frame);
    },
  );

  createEffect(
    () => backdropEl(),
    (el) => {
      if (!el) return undefined;
      if (untrack(() => props.open)) enterBackdrop(el);
      return () => {
        stopMotion(el);
      };
    },
  );

  createEffect(
    () => frameEl(),
    (el) => {
      if (!el) return undefined;
      if (untrack(() => props.open)) enterFrame(el);
      return () => {
        stopMotion(el);
      };
    },
  );

  const bindBackdrop = (el: HTMLElement): void => {
    setBackdropEl(el);
  };

  const bindFrame = (el: HTMLElement): void => {
    setFrameEl(el);
  };

  onCleanup(() => {
    releaseInert?.();
    releaseInert = undefined;
  });

  const handleOpenChange = (nextOpen: boolean): void => {
    if (!nextOpen && props.open && dismissible()) {
      props.onClose();
    }
  };

  const titleBlock = (): JSX.Element => (
    <div
      class={
        isSplit() ? 'min-w-0 flex-1 flex flex-col gap-1 pr-8' : 'min-w-0 flex-1 flex flex-col gap-1'
      }
    >
      <Dialog.Title class="m-0 text-body font-heading text-fg-primary">{props.title}</Dialog.Title>
      <Show when={props.description !== undefined}>
        <Dialog.Description class="m-0 text-caption text-fg-secondary">
          {props.description}
        </Dialog.Description>
      </Show>
    </div>
  );

  const closeButton = (placement: string): JSX.Element => (
    <Dialog.CloseButton
      aria-label={props.closeLabel ?? 'Close'}
      title={props.closeLabel ?? 'Close'}
      class={`w-8 h-8 inline-flex items-center justify-center rounded-pill border-0 bg-element-fill-rest text-fg-secondary hover:text-fg-primary hover:bg-element-fill-hover transition-colors duration-fast cursor-pointer focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring ${placement}`}
    >
      <X class="w-4 h-4 stroke-icon shrink-0" aria-hidden="true" />
    </Dialog.CloseButton>
  );

  return (
    <Dialog
      id={props.id}
      open={props.open}
      forceMount={retained()}
      modal={isModal()}
      onOpenChange={handleOpenChange}
    >
      <Dialog.Portal mount={props.portalMount}>
        <Dialog.Overlay
          ref={bindBackdrop}
          data-modal-backdrop="true"
          onClick={() => {
            if (props.open && dismissible()) {
              props.onClose();
            }
          }}
          class="ura-modal-backdrop fixed inset-0 z-50 backdrop-blur-surface"
        />
        <div class="ura-modal-positioner fixed inset-0 z-50 flex items-center justify-center pointer-events-none">
          <Dialog.Content
            ref={bindFrame}
            data-modal-shell="true"
            data-size={size()}
            data-layout={isSplit() ? 'split' : 'default'}
            style={
              exitingState()
                ? { ...(isSplit() ? SPLIT_FRAME_STYLE : {}), 'pointer-events': 'none' }
                : isSplit()
                  ? SPLIT_FRAME_STYLE
                  : undefined
            }
            // An exiting frame stays Kobalte's top dismissable layer until it unmounts; it must never re-close.
            onEscapeKeyDown={(event) => {
              if (!props.open || !dismissible()) {
                event.preventDefault();
              }
            }}
            onPointerDownOutside={(event) => {
              if (!props.open || !dismissible() || !isModal()) {
                event.preventDefault();
              }
            }}
            onInteractOutside={(event) => {
              if (!props.open || !dismissible() || !isModal()) {
                event.preventDefault();
              }
            }}
            class={isSplit() ? SPLIT_FRAME_CLASS : DEFAULT_FRAME_CLASS}
          >
            <Show
              when={isSplit()}
              fallback={
                <>
                  <div class="flex items-start justify-between gap-3">
                    {titleBlock()}
                    <Show when={dismissible()}>{closeButton('shrink-0')}</Show>
                  </div>
                  <div class="min-h-0 flex-1 overflow-y-auto scrollbar-ura">{props.children}</div>
                </>
              }
            >
              {/* Split: the body draws its own visible headings (sidebar title, page header), so the dialog
                  title stays for assistive tech only and the single close floats over the page header. */}
              <div data-modal-header="true" class="sr-only">
                {titleBlock()}
              </div>
              <Show when={dismissible()}>{closeButton('absolute top-3 right-4 z-10')}</Show>
              <div data-modal-body="true" class="min-h-0 flex-1 flex flex-col">
                <div class="min-h-0 flex-1 flex flex-col">{props.children}</div>
              </div>
            </Show>

            <Show when={props.footer !== undefined}>
              <div
                class={`flex flex-wrap items-center justify-end gap-2 ura-divider-t ${isSplit() ? 'px-5 py-3' : 'pt-2'}`}
              >
                {props.footer}
              </div>
            </Show>
          </Dialog.Content>
        </div>
      </Dialog.Portal>
    </Dialog>
  );
}
