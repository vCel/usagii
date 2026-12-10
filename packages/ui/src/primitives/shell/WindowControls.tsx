import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, onCleanup, Show } from 'solid-js';
import { Copy, Minus, Square, X } from '../icon';

export interface WindowControlsLabels {
  readonly minimize: string;
  readonly maximize: string;
  readonly restore: string;
  readonly close: string;
}

export interface WindowControlsProps {
  readonly labels: WindowControlsLabels;
}

interface AppWindow {
  minimize(): Promise<void>;
  toggleMaximize(): Promise<void>;
  close(): Promise<void>;
  isMaximized(): Promise<boolean>;
  onResized(handler: () => void): Promise<() => void>;
}

/** Loaded lazily so tests and plain-browser dev never touch Tauri internals until needed. */
async function currentWindow(): Promise<AppWindow | null> {
  try {
    const mod = await import('@tauri-apps/api/window');
    return mod.getCurrentWindow() as unknown as AppWindow;
  } catch {
    return null;
  }
}

const BUTTON_CLASS =
  'w-control-height h-control-height inline-flex items-center justify-center rounded-control border-0 bg-transparent text-fg-secondary hover:text-fg-primary hover:bg-element-fill-hover cursor-pointer focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring';

const CLOSE_CLASS = `${BUTTON_CLASS} hover:bg-safety-error-solid hover:text-safety-error-on-solid`;

/**
 * @primitive WindowControls
 * @invariants
 * - Frameless desktop window chrome controls (minimize, maximize/restore, close) sized to the standard `md` (`32px`) square chrome metric (`w-control-height h-control-height`, `rounded-control`).
 * - Lazily loads `@tauri-apps/api/window` so web dev and tests run without Tauri runtime dependencies.
 * - Zero `features/*`, `adapters/*`, or domain-schema imports.
 * @consumers `AppShell.tsx` titlebar trailing chrome
 */
export function WindowControls(props: WindowControlsProps): JSX.Element {
  const [maximized, setMaximized] = createSignal(false);
  let unlisten: (() => void) | undefined;
  let disposed = false;

  const run = (action: (win: AppWindow) => Promise<void>) => {
    void currentWindow().then(async (win) => {
      if (win) {
        try {
          await action(win);
        } catch {
          // Missing capability or non-Tauri host: nothing to do.
        }
      }
    });
  };

  createEffect(
    () => undefined,
    () => {
      void currentWindow().then(async (win) => {
        if (!win || disposed) return;
        try {
          const sync = async () => setMaximized(await win.isMaximized());
          await sync();
          const off = await win.onResized(() => void sync());
          if (disposed) off();
          else unlisten = off;
        } catch {
          // Non-Tauri host.
        }
      });
    },
  );

  onCleanup(() => {
    disposed = true;
    unlisten?.();
  });

  return (
    <div class="flex items-center gap-1 shrink-0" data-window-controls="true">
      <button
        type="button"
        aria-label={props.labels.minimize}
        title={props.labels.minimize}
        class={BUTTON_CLASS}
        onClick={() => run((w) => w.minimize())}
      >
        <Minus class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
      </button>
      <button
        type="button"
        aria-label={maximized() ? props.labels.restore : props.labels.maximize}
        title={maximized() ? props.labels.restore : props.labels.maximize}
        class={BUTTON_CLASS}
        onClick={() => run((w) => w.toggleMaximize())}
      >
        <Show
          when={maximized()}
          fallback={<Square class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />}
        >
          <Copy class="stroke-icon w-3 h-3 shrink-0 -scale-x-100" aria-hidden="true" />
        </Show>
      </button>
      <button
        type="button"
        aria-label={props.labels.close}
        title={props.labels.close}
        class={CLOSE_CLASS}
        onClick={() => run((w) => w.close())}
      >
        <X class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
      </button>
    </div>
  );
}
