import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, onCleanup, Show, untrack } from 'solid-js';
import { cn } from '../../lib/cn';
import { canAnimate, motionAnimate } from '../motion/animate';
import { anchorContent, leaseStyles, pinRemainder } from '../motion/presence';

/** Props for {@link WorkspaceShell}. */
export interface WorkspaceShellProps {
  readonly rail: JSX.Element;
  readonly drawer?: JSX.Element;
  /** Optional single sidebar toggle overlay that tracks `--ura-sidebar-reveal` and docks into the topbar. */
  readonly sidebarToggle?: JSX.Element;
  /** Current resting pixel width of the left drawer (`0` when closed) for `--ura-sidebar-reveal`. */
  readonly drawerRevealPx?: number;
  readonly topBar?: JSX.Element;
  readonly main: JSX.Element;
  readonly rightSplit?: JSX.Element;
  readonly overlays?: JSX.Element;
  readonly canvasClass?: string;
  readonly stageRef?: (el: HTMLDivElement) => void;
  readonly mainClass?: string;
  readonly mainStyle?: JSX.CSSProperties;
  readonly mainDataChatPane?: boolean;
  /**
   * Focus the right split (expanded): the left drawer is pushed out and Main Chat narrows to
   * `--ura-chat-compact-width` but stays visible. Animated as one push from the split.
   */
  readonly splitFocused?: boolean;
}

/** Registered `<length>` on the canvas: how far a focusing right split has pushed the columns to its left. */
const PUSH_VAR = '--ura-shell-push';

function cssPx(el: HTMLElement, name: string, fallback: number): number {
  const value = Number.parseFloat(getComputedStyle(el).getPropertyValue(name));
  return Number.isFinite(value) ? value : fallback;
}

/**
 * Focusing the right split is a *push* from the split: it grows by `push`; Main Chat first keeps its width and
 * shoves the left drawer out (`drawer = max(0, D - push)`), then narrows to its compact width: the canvas is
 * pinned to `D + W - push` (W = canvas border-box width beside the drawer), ending at C. One spring drives both.
 * Main Chat's content reflows like a resize (it stays visible at the end, so pinning it would only defer the
 * jump); the drawer's content rides its right edge out.
 */
function createSplitFocus(
  focused: () => boolean,
  els: () => { canvas?: HTMLElement; drawer?: HTMLElement },
): () => boolean {
  const [settled, setSettled] = createSignal(untrack(focused));
  let cleanup: (() => void) | undefined;
  let generation = 0;
  let lastD = 0;
  let lastW = 0;

  const run = (
    canvas: HTMLElement,
    drawer: HTMLElement,
    from: number,
    to: number,
    onDone: () => void,
  ): void => {
    const token = ++generation;
    const D = lastD;
    const W = lastW;
    const unDrawer = anchorContent(drawer, 'width', 'end');
    drawer.style.flex = `0 0 max(0px, calc(${D}px - var(${PUSH_VAR})))`;
    // min/max instead of `flex`: Solid owns the Main Card's inline flex-grow (the chat/split ratio).
    const canvasWidth = `max(0px, calc(${D + W}px - var(${PUSH_VAR})))`;
    // Leased: a pane reveal may pin the same column at the same time; the last owner restores it.
    const unCanvas = leaseStyles(canvas, { 'min-width': canvasWidth, 'max-width': canvasWidth });
    // The sibling right split must take exactly the rest of the stage, whatever its (changing) inline flex-grow says.
    const unSplit = pinRemainder(canvas, canvasWidth);
    canvas.style.setProperty(PUSH_VAR, `${from}px`);
    const handle = motionAnimate(
      canvas,
      { [PUSH_VAR]: [`${from}px`, `${to}px`] },
      { spring: 'pane', layout: true, settle: 'keep' },
    );
    cleanup = () => {
      handle.stop();
      unSplit();
      unCanvas();
      unDrawer();
      drawer.style.removeProperty('flex');
      canvas.style.removeProperty(PUSH_VAR);
    };
    void handle.finished.then(() => {
      if (token !== generation) return;
      onDone();
      cleanup?.();
      cleanup = undefined;
    });
  };

  // Memo: react to the boolean actually flipping, not to every dependency of the accessor changing
  // (opening/closing panes re-evaluates it and would otherwise replay the un-focus push).
  const isFocusedMemo = createMemo(focused);
  (() => {
    let _ran = false;
    createEffect(isFocusedMemo, (v) => {
      if (!_ran) {
        _ran = true;
        return;
      }
      ((isFocused) => {
        const { canvas, drawer } = els();
        const interruptedAt = cleanup && canvas ? cssPx(canvas, PUSH_VAR, 0) : null;
        generation += 1;
        cleanup?.();
        cleanup = undefined;
        if (!canvas || !drawer || !canAnimate(canvas)) {
          setSettled(isFocused);
          return;
        }
        const compact = cssPx(canvas, '--ura-chat-compact-width', 360);
        // W is the canvas's border-box width beside the drawer (Main Chat + the canvas's 1px borders), so the
        // pinned canvas starts at exactly its resting width and ends at the `.ura-main-compact` width.
        const measure = (): void => {
          lastD = drawer.getBoundingClientRect().width;
          lastW = Math.max(0, canvas.getBoundingClientRect().width - lastD);
        };
        if (isFocused) {
          if (interruptedAt === null) measure();
          const to = lastD + Math.max(0, lastW - compact);
          // Settle into the compact class in the same frame the inline pins are removed: no jump.
          run(canvas, drawer, interruptedAt ?? 0, to, () => setSettled(true));
          return;
        }
        setSettled(false);
        // Measure resting widths once the columns are laid out again (a microtask still lands before paint).
        // Only the latest transition may run: a deferred restore from an earlier toggle must not start too,
        // or two runs overlap and the first one's pins are orphaned on the drawer and Main Chat.
        const token = generation;
        queueMicrotask(() => {
          if (token !== generation || isFocusedMemo()) return;
          if (interruptedAt === null) measure();
          const from = interruptedAt ?? lastD + Math.max(0, lastW - compact);
          if (from <= 0) return;
          run(canvas, drawer, from, 0, () => {});
        });
      })(v);
    });
  })();
  onCleanup(() => {
    generation += 1;
    cleanup?.();
    cleanup = undefined;
  });
  return settled;
}
/**
 * @primitive WorkspaceShell
 * @invariants
 * - Full-width recessed outer frame (`[data-workspace-shell]`, `bg-bg-surface`, `flex-col`) with an optional flush `topBar` spanning the top of the window above both the `56px` left `<ActivityRail />` and the stage row (`pr-2 pb-2` outer inset). The shell publishes the resting `--ura-sidebar-reveal`.
 * - Inside `stageRef`, the elevated flat workspace canvas card (`[data-workspace-canvas]`, `--ura-bg-canvas`, `1px` `border-border-subtle`, `16px` corners via `canvasClass` default `.ura-workspace-canvas` / `--ura-chat-corner`, zero radial gradients) rounds off directly underneath `topBar` and holds the sidebar toggle dock, the left drawer slot and `<main>`; the optional `rightSplit` (`<RightSplitHost />`) mounts as its sibling card group, so all workspace panes stay strictly underneath the frameless window controls.
 * - Global overlay slots (`<ModalHost />`, `<GlassToastHost />`) mount at the shell root.
 * - `splitFocused` (expanded split) is a push from the split: the canvas shoves the left drawer out (drawer stays
 *   mounted, then hidden), then the canvas (not `<main>`) narrows to `--ura-chat-compact-width` (`.ura-main-compact`)
 *   and Main Chat stays visible, filling it (`flex-1 min-w-0`, `data-main-compact="true"`). A single `pane`
 *   spring on the flat canvas's `--ura-shell-push` drives both. Reversals resume at the rendered push;
 *   interruption and disposal release the width pins and close the matching layout-motion event.
 * - `mainStyle` (Solid-owned chat/split `flex-grow`) applies to the canvas; the sibling `rightSplit` takes the rest of `stageRef`.
 * - Zero imports from `features/*`, `adapters/*`, or domain schemas.
 * @consumers Root app layout (`AppShell.tsx`)
 */
export function WorkspaceShell(props: WorkspaceShellProps): JSX.Element {
  let canvasRef: HTMLDivElement | undefined;
  let drawerRef: HTMLDivElement | undefined;
  const focused = createSplitFocus(
    () => Boolean(props.splitFocused),
    () => ({ canvas: canvasRef, drawer: drawerRef }),
  );
  return (
    <div
      data-workspace-shell="true"
      style={{
        '--ura-sidebar-reveal': `${focused() ? 0 : (props.drawerRevealPx ?? 0)}px`,
      }}
      class="w-full h-full flex flex-col bg-bg-surface text-fg-primary font-ui overflow-hidden"
    >
      <Show when={props.topBar}>{(barSlot) => barSlot()}</Show>

      <div class="flex-1 min-h-0 flex pr-2 pb-2 overflow-hidden">
        {props.rail}

        <div ref={props.stageRef} class="relative flex-1 min-w-0 min-h-0 flex overflow-hidden">
          <div
            ref={canvasRef}
            data-workspace-canvas="true"
            style={props.mainStyle}
            class={cn(
              'relative flex-1 flex min-w-0 min-h-0 bg-bg-canvas border border-solid border-border-subtle overflow-hidden',
              props.canvasClass ?? 'ura-workspace-canvas',
              focused() && 'ura-main-compact',
            )}
          >
            <Show when={props.sidebarToggle}>
              {(toggleSlot) => (
                <div data-sidebar-toggle-dock="true" class="ura-sidebar-toggle-dock">
                  {toggleSlot()}
                </div>
              )}
            </Show>

            {/* Drawer slot stays mounted (state kept) while the split is focused; it is pushed out, then hidden. */}
            <div
              ref={drawerRef}
              data-shell-drawer-slot="true"
              class={cn('flex shrink-0 min-h-0', focused() && 'hidden')}
            >
              <Show when={props.drawer}>{(drawerSlot) => drawerSlot()}</Show>
            </div>

            <main
              data-chat-pane={props.mainDataChatPane ? 'true' : undefined}
              data-main-compact={focused() ? 'true' : undefined}
              // No `ura-main-compact` here: the canvas owns the compact width; main just fills it (inside its 1px border).
              class={cn(
                'flex-1 min-w-0 min-h-0 flex flex-col bg-bg-canvas overflow-hidden',
                props.mainClass,
              )}
            >
              {props.main}
            </main>
          </div>

          <Show when={props.rightSplit}>{(rightSlot) => rightSlot()}</Show>
        </div>
      </div>

      <Show when={props.overlays}>{(overlaySlot) => overlaySlot()}</Show>
    </div>
  );
}
