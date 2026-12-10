import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createTrackedEffect, For, onCleanup, Show } from 'solid-js';
import { cn } from '../../lib/cn';
import { PillButton } from '../../primitives/controls/PillButton';
import { LAYOUT_MOTION_END_EVENT, layoutMotionCount } from '../../primitives/motion/animate';
import { PaneAside } from '../../primitives/split-pane/PaneAside';
import { VerticalTabList } from '../../primitives/tabs/VerticalTabList';
import { TerminalKeyRow, type TerminalViewProps, terminalIcon } from './TerminalChrome';
import type { TerminalSession } from './terminalSessions';

export {
  TerminalHeaderActions,
  TerminalKeyRow,
  type TerminalTranslate,
  type TerminalViewProps,
} from './TerminalChrome';

/** Hosts one session's screen. Attaches after mount: xterm measures its cell size when it opens. */
function SessionHost(props: {
  readonly session: TerminalSession;
  readonly active: boolean;
  readonly onAttached: () => void;
}): JSX.Element {
  let el: HTMLDivElement | undefined;
  createEffect(
    () => undefined,
    () => {
      if (!el) return;
      props.session.screen.attach(el);
      if (props.active) {
        props.onAttached();
        props.session.screen.focus();
      }
    },
  );
  return (
    <div
      ref={el}
      data-terminal-session={props.session.id}
      class={cn('absolute inset-0', { hidden: !props.active })}
    />
  );
}

/**
 * The terminal pane body: optional key row, the active session's screen, and (at 2+ sessions) a VS Code-style
 * vertical session list docked on the right through `<PaneAside />`.
 */
export function TerminalView(props: TerminalViewProps): JSX.Element {
  const s = props.sessions;
  let stackEl: HTMLDivElement | undefined;

  const listItems = createMemo(() => {
    const seen = new Map<string, number>();
    return s.sessions().map((session) => {
      const base = session.profile
        ? props.profiles.label(session.profile)
        : props.t('terminal.new');
      const n = (seen.get(base) ?? 0) + 1;
      seen.set(base, n);
      return { session, label: n > 1 ? `${base} ${n}` : base };
    });
  });
  const listRows = createMemo(() =>
    listItems().map(({ session, label }) => ({
      id: session.id,
      label,
      icon: (session.profile && props.profiles.get(session.profile)?.icon) || terminalIcon,
      detail: session.exited ? props.t('terminal.exited') : undefined,
    })),
  );

  const errorText = (): string | null => {
    switch (s.error()) {
      case 'unavailable':
        return props.t('terminal.error.unavailable');
      case 'open_failed':
        return props.t('terminal.error.openFailed');
      case 'profile_unavailable':
        return props.t('terminal.error.profileUnavailable');
      default:
        return null;
    }
  };

  let disposed = false;
  let fitRaf: number | undefined;
  let focusRaf: number | undefined;
  let resizeRaf: number | undefined;

  const scheduleFit = (): void => {
    if (disposed || props.hidden?.() || layoutMotionCount() > 0) return;
    if (typeof requestAnimationFrame === 'function') {
      if (fitRaf !== undefined && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(fitRaf);
      }
      fitRaf = requestAnimationFrame(() => {
        fitRaf = undefined;
        if (!disposed && !props.hidden?.() && layoutMotionCount() === 0) {
          s.fitActive();
        }
      });
    } else {
      s.fitActive();
    }
  };

  onCleanup(() => {
    disposed = true;
    if (typeof cancelAnimationFrame === 'function') {
      if (fitRaf !== undefined) cancelAnimationFrame(fitRaf);
      if (focusRaf !== undefined) cancelAnimationFrame(focusRaf);
      if (resizeRaf !== undefined) cancelAnimationFrame(resizeRaf);
    }
    fitRaf = undefined;
    focusRaf = undefined;
    resizeRaf = undefined;
  });

  createTrackedEffect(() => {
    const hidden = Boolean(props.hidden?.());
    if (!hidden && layoutMotionCount() === 0) {
      scheduleFit();
    }
  });

  createEffect(
    () => undefined,
    () => {
      void s.refreshProfiles();
      if (s.sessions().length === 0) void s.create(null);
      else if (!props.hidden?.() && typeof requestAnimationFrame === 'function') {
        focusRaf = requestAnimationFrame(() => {
          focusRaf = undefined;
          if (!disposed && !props.hidden?.()) s.active()?.screen.focus();
        });
      }
      if (!stackEl || typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(() => {
        if (disposed || resizeRaf !== undefined || props.hidden?.() || layoutMotionCount() > 0) {
          return;
        }
        resizeRaf = requestAnimationFrame(() => {
          resizeRaf = undefined;
          if (!disposed && !props.hidden?.() && layoutMotionCount() === 0) {
            s.fitActive();
          }
        });
      });
      observer.observe(stackEl);
      const onLayoutEnd = (): void => scheduleFit();
      if (typeof document !== 'undefined') {
        document.addEventListener(LAYOUT_MOTION_END_EVENT, onLayoutEnd);
      }
      onCleanup(() => {
        observer.disconnect();
        if (typeof document !== 'undefined') {
          document.removeEventListener(LAYOUT_MOTION_END_EVENT, onLayoutEnd);
        }
      });
    },
  );

  return (
    <div data-terminal-view="true" class="flex flex-1 min-h-0 flex-col bg-bg-surface">
      <Show when={!props.hideKeyRow}>
        <TerminalKeyRow {...props} />
      </Show>
      <PaneAside
        asideVisible={!props.singleSession && s.sessions().length >= 2}
        widthPx={s.asideWidth()}
        onResize={(width, commit) => s.setAsideWidth(width, commit)}
        onResetWidth={() => s.setAsideWidth(160, true)}
        resizeLabel={props.t('terminal.resizeList')}
        asideLabel={props.t('terminal.sessions')}
        aside={
          <VerticalTabList
            ariaLabel={props.t('terminal.sessions')}
            items={listRows()}
            activeId={s.activeId()}
            onSelect={(id) => {
              s.select(id);
              requestAnimationFrame(() => s.fitActive());
            }}
            onClose={(id) => void s.close(id)}
            closeLabel={props.t('terminal.kill')}
          />
        }
      >
        <div ref={stackEl} data-terminal-stack="true" class="relative flex-1 min-h-0">
          <For each={s.sessions()}>
            {(session) => (
              <SessionHost
                session={session}
                active={session.id === s.activeId()}
                onAttached={() => s.fitActive()}
              />
            )}
          </For>
          <Show when={s.sessions().length > 0 && errorText()}>
            {(text) => (
              <div
                role="status"
                class="absolute right-3 bottom-2 z-10 px-3 py-1 rounded-pill bg-bg-elevated text-caption text-safety-error-fg"
              >
                {text()}
              </div>
            )}
          </Show>
          <Show when={s.sessions().length === 0}>
            <div class="h-full flex flex-col items-center justify-center gap-3 p-4 text-caption text-fg-muted">
              <span>{errorText() ?? ''}</span>
              <PillButton variant="secondary" size="md" onClick={() => void s.create(null)}>
                {props.t('terminal.start')}
              </PillButton>
            </div>
          </Show>
        </div>
      </PaneAside>
    </div>
  );
}
