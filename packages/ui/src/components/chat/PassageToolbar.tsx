import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, createTrackedEffect, onCleanup } from 'solid-js';
import type { ChatSession } from '../../lib/chat-session';
import {
  capturePassageAnchorFromSelection,
  getPassageText,
  type PassageAnchor,
  passageContentRevision,
} from '../../lib/passage-anchor';
import {
  BookmarkPlus,
  MessageSquarePlus,
  MessageSquareQuote,
  ThumbsUp,
} from '../../primitives/icon';
import {
  notifyOverlayBoundsChanged,
  registerOverlayBounds,
} from '../../primitives/overlay/OverlayBoundsRegistry';
import { PopoverPortal } from '../../primitives/overlay/PopoverPortal';
import { usePrimitiveTranslate } from '../primitives/shared';

const VIEWPORT_GAP_PX = 6;
const VIEWPORT_MARGIN_PX = 8;

/**
 * Floating passage-selection action bar portaled via `<PopoverPortal />` so its bounds
 * coordinate with `OverlayBoundsRegistry` / `<WebView2Surface />` cutouts cleanly.
 */
export function PassageToolbar(props: {
  readonly session: ChatSession;
  readonly viewport: () => HTMLElement | undefined;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [anchor, setAnchor] = createSignal<PassageAnchor | null>(null);
  let toolbar: HTMLDivElement | undefined;
  let body: HTMLElement | undefined;

  const dismiss = (clearSelection = false): void => {
    setAnchor(null);
    if (clearSelection) window.getSelection()?.removeAllRanges();
    notifyOverlayBoundsChanged();
  };

  const place = (range: Range): boolean => {
    const viewport = props.viewport();
    if (!viewport) return false;
    const bounds = viewport.getBoundingClientRect();
    // Synthetic DOMs do not necessarily implement range geometry.
    const rect = range.getBoundingClientRect?.() ?? body?.getBoundingClientRect();
    if (!rect || (bounds.height > 0 && (rect.bottom <= bounds.top || rect.top >= bounds.bottom))) {
      return false;
    }
    if (!toolbar?.isConnected) return true;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 0;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 0;
    const toolW = toolbar.offsetWidth;
    const toolH = toolbar.offsetHeight;
    const center = rect.left + rect.width / 2;
    let left = center - toolW / 2;
    if (vw > 0) {
      left = Math.max(
        VIEWPORT_MARGIN_PX,
        Math.min(Math.max(VIEWPORT_MARGIN_PX, vw - toolW - VIEWPORT_MARGIN_PX), left),
      );
    } else {
      left = Math.max(VIEWPORT_GAP_PX, left);
    }

    const above = rect.top - toolH - VIEWPORT_GAP_PX;
    const below = rect.bottom + VIEWPORT_GAP_PX;
    const minTop =
      bounds.height > 0 ? Math.max(VIEWPORT_MARGIN_PX, bounds.top) : VIEWPORT_MARGIN_PX;
    let top = above >= minTop ? above : below;
    if (vh > 0) {
      top = Math.max(
        VIEWPORT_MARGIN_PX,
        Math.min(Math.max(VIEWPORT_MARGIN_PX, vh - toolH - VIEWPORT_MARGIN_PX), top),
      );
    }
    toolbar.style.left = `${Math.round(left)}px`;
    toolbar.style.top = `${Math.round(top)}px`;
    notifyOverlayBoundsChanged();
    return true;
  };

  const refresh = (): void => {
    const selection = window.getSelection();
    if (selection?.rangeCount !== 1 || selection.isCollapsed) {
      dismiss();
      return;
    }
    const range = selection.getRangeAt(0);
    const start = range.startContainer;
    const element = start instanceof Element ? start : start.parentElement;
    body = element?.closest<HTMLElement>('[data-passage-message]') ?? undefined;
    const messageId = body?.dataset.passageMessage;
    if (!body || !messageId || !props.viewport()?.contains(body) || !place(range)) {
      dismiss();
      return;
    }
    setAnchor(
      capturePassageAnchorFromSelection(
        body,
        { messageId, revision: passageContentRevision(getPassageText(body)), partOrdinal: 0 },
        selection,
      ),
    );
  };

  createEffect(
    () => undefined,
    () => {
      const reposition = () => {
        if (anchor()) refresh();
      };
      const outside = (event: PointerEvent) => {
        if (event.target instanceof Node && !toolbar?.contains(event.target)) dismiss();
      };
      const keydown = (event: KeyboardEvent) => {
        if (event.defaultPrevented || !anchor()) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          if (toolbar?.contains(document.activeElement)) body?.focus({ preventScroll: true });
          dismiss(true);
        } else if (
          event.key === 'Tab' &&
          !event.shiftKey &&
          (document.activeElement === document.body || body?.contains(document.activeElement))
        ) {
          event.preventDefault();
          toolbar?.querySelector('button')?.focus({ preventScroll: true });
        }
      };
      const viewport = props.viewport();
      document.addEventListener('selectionchange', refresh);
      document.addEventListener('pointerdown', outside);
      document.addEventListener('keydown', keydown);
      viewport?.addEventListener('scroll', reposition, { passive: true });
      window.addEventListener('resize', reposition);
      onCleanup(() => {
        document.removeEventListener('selectionchange', refresh);
        document.removeEventListener('pointerdown', outside);
        document.removeEventListener('keydown', keydown);
        viewport?.removeEventListener('scroll', reposition);
        window.removeEventListener('resize', reposition);
      });
    },
  );

  createTrackedEffect(() => {
    if (!anchor() || !toolbar) return;
    const dispose = registerOverlayBounds({ kind: 'popover', element: toolbar });
    onCleanup(dispose);
  });

  const act = (action: (passage: PassageAnchor) => void): void => {
    const passage = anchor();
    if (!passage) return;
    if (toolbar?.contains(document.activeElement)) body?.focus({ preventScroll: true });
    dismiss(true);
    action(passage);
  };

  return (
    <PopoverPortal open={Boolean(anchor())} panelEl={() => toolbar}>
      <div
        ref={(element) => {
          toolbar = element;
          queueMicrotask(() => {
            const selection = window.getSelection();
            if (element.isConnected && selection?.rangeCount && !place(selection.getRangeAt(0))) {
              dismiss();
            }
          });
        }}
        data-floating-passage-toolbar
        role="toolbar"
        aria-label={t('chat.passage.toolbarLabel')}
        class="ura-passage-toolbar ura-popover-portal-surface bg-glass-floating-bg backdrop-blur-glass-floating backdrop-saturate-glass-floating shadow-floating"
        onMouseDown={(event) => event.preventDefault()}
      >
        <button
          type="button"
          class="ura-chat-quiet-action ura-passage-action"
          onClick={() => act(props.session.commentOnPassage)}
        >
          <MessageSquareQuote class="w-4 h-4 shrink-0" aria-hidden="true" />
          {t('chat.passage.comment')}
        </button>
        <button
          type="button"
          class="ura-chat-quiet-action ura-passage-action"
          onClick={() => act(props.session.openSideChat)}
        >
          <MessageSquarePlus class="w-4 h-4 shrink-0" aria-hidden="true" />
          {t('chat.passage.byTheWay')}
        </button>
        <button
          type="button"
          class="ura-chat-quiet-action ura-passage-action"
          onClick={() => act(props.session.addPassageToNotes)}
        >
          <BookmarkPlus class="w-4 h-4 shrink-0" aria-hidden="true" />
          {t('chat.passage.addToNotes')}
        </button>
        <button
          type="button"
          class="ura-chat-quiet-action ura-passage-action"
          aria-pressed={(() => {
            const p = anchor();
            return p && props.session.thumbsUp()[p.messageId] ? 'true' : 'false';
          })()}
          onClick={() => {
            const passage = anchor();
            if (!passage) return;
            props.session.togglePassageThumbsUp(passage.messageId);
          }}
        >
          <ThumbsUp class="w-4 h-4 shrink-0" aria-hidden="true" />
          {t('chat.passage.thumbsUp')}
        </button>
      </div>
    </PopoverPortal>
  );
}
