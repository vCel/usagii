import { isIMECompositionEvent } from './ime';
import type { createPreviewTabSession } from './preview-tab-session';

type PreviewTabSession = ReturnType<typeof createPreviewTabSession>;

/** A keystroke forwarded from the native preview; optional flags default to false. */
export interface BrowserShortcutKey {
  readonly key: string;
  readonly code?: string | undefined;
  readonly ctrlKey?: boolean | undefined;
  readonly shiftKey?: boolean | undefined;
  readonly altKey?: boolean | undefined;
  readonly metaKey?: boolean | undefined;
  readonly isComposing?: boolean | undefined;
}

/** Shell-owned actions the shortcut dispatcher cannot perform through the tab session. */
export interface BrowserShortcutActions {
  readonly focusAddress: () => void;
  readonly openFind: () => void;
  readonly closeFind: () => void;
  readonly isFindOpen: () => boolean;
}

/** Shell layout toggles bound to Ctrl+B, Ctrl+`, Ctrl+I and Ctrl+\. */
export interface LayoutShortcutActions {
  readonly toggleLeft: () => void;
  readonly toggleTerminal: () => void;
  readonly toggleInspector: () => void;
  readonly toggleSplit: () => void;
  /** Ctrl+Shift+F: full view for the split pane. Optional; already relayed since `f` is a primary key. */
  readonly toggleSplitExpand?: () => void;
}

export interface BrowserShortcuts {
  /** Returns true when the key was a browser shortcut, so callers may preventDefault. */
  handleKeyDown(event: KeyboardEvent): boolean;
  handleRelayedKey(key: BrowserShortcutKey): boolean;
  readonly relayScript: string;
  dispose(): void;
}

// Mirrors KEY_RELAY_SCRIPT in src-tauri/src/preview_events.rs: only the R12 chord set
// and the layout chords leave the page, never ordinary typing. Escape keeps its page
// default; layout chords stay with editable page fields, the browser set does not.
const RELAY_SCRIPT = `(() => {
  const host = (window.chrome && window.chrome.webview) || window.ipc;
  if (!host || typeof host.postMessage !== 'function') return;
  const primaryKeys = ['t', 'w', 'l', 'r', 'f', 'tab'];
  const historyKeys = ['ArrowLeft', 'ArrowRight'];
  const layoutKeys = ['b', 'i', '\\\\', '\`'];
  const isEditable = (target) => {
    if (!target) return false;
    if (target.isContentEditable) return true;
    const tag = String(target.tagName || '').toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  };
  const isShortcut = (event) => {
    if (event.isComposing || event.keyCode === 229) return false;
    const key = String(event.key);
    if (key === 'F5' || key === 'Escape') return true;
    const primary = event.ctrlKey || event.metaKey;
    if (historyKeys.includes(key)) return event.altKey && !primary;
    if (primary && layoutKeys.includes(key.toLowerCase())) {
      return !event.shiftKey && !event.altKey && !isEditable(event.target);
    }
    return primary && primaryKeys.includes(key.toLowerCase());
  };
  window.addEventListener('keydown', (event) => {
    if (!isShortcut(event)) return;
    if (event.key !== 'Escape') event.preventDefault();
    host.postMessage({
      key: String(event.key),
      ctrlKey: Boolean(event.ctrlKey),
      shiftKey: Boolean(event.shiftKey),
      altKey: Boolean(event.altKey),
      metaKey: Boolean(event.metaKey),
      isComposing: false,
    });
  }, true);
})();`;

function isMacPlatform(): boolean {
  return typeof navigator !== 'undefined' && /mac/i.test(navigator.platform ?? '');
}

function defaultIsEditableTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  );
}

/** One dispatcher for browser shortcuts typed in the shell or relayed from the native preview. */
export function createBrowserShortcuts(options: {
  /** The tab session chords act on; a getter is read per key (split panes each own a session). */
  readonly session: PreviewTabSession | (() => PreviewTabSession);
  readonly actions: BrowserShortcutActions;
  readonly isEditableTarget?: (target: EventTarget | null) => boolean;
  readonly layout?: LayoutShortcutActions;
  /** Gates browser chords typed in the shell; relayed keys always belong to the preview. */
  readonly isBrowserActive?: () => boolean;
  /**
   * Ctrl+T typed in the shell opens a tab only when this returns true for the event target
   * (the composer's effort popover owns Ctrl+T elsewhere). Relayed keys are unaffected.
   */
  readonly ownsNewTabKey?: (target: EventTarget | null) => boolean;
}): BrowserShortcuts {
  const { actions, layout } = options;
  const sessionOption = options.session;
  const currentSession = (): PreviewTabSession =>
    typeof sessionOption === 'function' ? sessionOption() : sessionOption;
  const isEditableTarget = options.isEditableTarget ?? defaultIsEditableTarget;
  const isBrowserActive = options.isBrowserActive ?? (() => true);
  let disposed = false;

  function layoutToggle(name: string): (() => void) | undefined {
    if (!layout) return undefined;
    switch (name) {
      case 'b':
        return layout.toggleLeft;
      case '`':
        return layout.toggleTerminal;
      case 'i':
        return layout.toggleInspector;
      case '\\':
        return layout.toggleSplit;
      default:
        return undefined;
    }
  }

  function dispatchLayout(key: BrowserShortcutKey, inEditable: boolean): boolean {
    if (disposed || key.isComposing || inEditable || key.shiftKey || key.altKey) return false;
    const ctrl = Boolean(key.ctrlKey) || (Boolean(key.metaKey) && isMacPlatform());
    if (!ctrl) return false;
    const toggle = layoutToggle(key.key.length === 1 ? key.key.toLowerCase() : key.key);
    if (!toggle) return false;
    toggle();
    return true;
  }

  function dispatchExpand(key: BrowserShortcutKey): boolean {
    const toggle = layout?.toggleSplitExpand;
    if (disposed || key.isComposing || !toggle || !key.shiftKey || key.altKey) return false;
    const ctrl = Boolean(key.ctrlKey) || (Boolean(key.metaKey) && isMacPlatform());
    if (!ctrl || key.key.toLowerCase() !== 'f') return false;
    toggle();
    return true;
  }

  function cycleTab(session: PreviewTabSession, delta: number): void {
    const tabs = session.tabs();
    if (tabs.length === 0) return;
    const index = tabs.findIndex((tab) => tab.tabId === session.activeTabId());
    const next = tabs[(index + delta + tabs.length) % tabs.length];
    if (next) void session.switchTab(next.tabId);
  }

  function dispatch(key: BrowserShortcutKey, inEditable: boolean): boolean {
    if (disposed || key.isComposing) return false;
    const session = currentSession();
    const ctrl = Boolean(key.ctrlKey) || (Boolean(key.metaKey) && isMacPlatform());
    const shift = Boolean(key.shiftKey);
    const alt = Boolean(key.altKey);
    const name = key.key.length === 1 ? key.key.toLowerCase() : key.key;

    if (ctrl && !alt) {
      switch (name) {
        case 't':
          if (shift) void session.reopenClosedTab();
          else void session.openTab();
          return true;
        case 'w': {
          if (shift) return false;
          const id = session.activeTabId();
          if (id !== null) void session.closeTab(id);
          return true;
        }
        case 'l':
          if (shift) return false;
          actions.focusAddress();
          return true;
        case 'f':
          if (shift) return false;
          actions.openFind();
          return true;
        case 'r':
          void (shift ? session.hardReload() : session.reload());
          return true;
        case 'Tab':
          cycleTab(session, shift ? -1 : 1);
          return true;
        default:
          return false;
      }
    }
    if (ctrl || key.metaKey) return false;
    if (alt && !shift && (name === 'ArrowLeft' || name === 'ArrowRight')) {
      if (inEditable) return false;
      void (name === 'ArrowLeft' ? session.back() : session.forward());
      return true;
    }
    if (alt || shift) return false;
    if (name === 'F5') {
      void session.reload();
      return true;
    }
    if (name === 'Escape' && !inEditable) {
      if (session.activeTab()?.loading) {
        void session.stop();
        return true;
      }
      if (actions.isFindOpen()) {
        actions.closeFind();
        return true;
      }
    }
    return false;
  }

  return {
    handleKeyDown(event) {
      if (isIMECompositionEvent(event)) return false;
      const inEditable = isEditableTarget(event.target);
      if (dispatchLayout(event, inEditable) || dispatchExpand(event)) return true;
      const plainNewTab =
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === 't';
      if (plainNewTab && options.ownsNewTabKey && !options.ownsNewTabKey(event.target)) {
        return false;
      }
      return isBrowserActive() && dispatch(event, inEditable);
    },
    handleRelayedKey(key) {
      return dispatchLayout(key, false) || dispatchExpand(key) || dispatch(key, false);
    },
    relayScript: RELAY_SCRIPT,
    dispose() {
      disposed = true;
    },
  };
}
