import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { lazy, Suspense } from 'solid-js';
import { render } from 'solid-js/web';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import '@fontsource/jetbrains-mono/600.css';
import { AppShell } from './AppShell';
import { resolveLocale } from './i18n/catalog';
import { shouldShowDiagnostics } from './lib/diagnostics-gate';
import { createEngineIpc } from './lib/engine-ipc';
import { createDirectoryPicker, createFilePicker } from './lib/file-picker';
import { migrateLegacyLocalStorageKeys } from './lib/legacy-storage-migration';
import { createTauriPreviewIpc } from './lib/preview-ipc';
import { installSpringTokens } from './primitives/motion/springs';
import './styles/index.css';

const root = document.getElementById('root');
if (root === null) {
  throw new Error('missing #root element');
}

try {
  migrateLegacyLocalStorageKeys(localStorage);
  const cachedMode = localStorage.getItem('usagii.theme.mode.v1');
  if (cachedMode === 'light' || cachedMode === 'dark' || cachedMode === 'hc') {
    document.documentElement.setAttribute('data-mode', cachedMode);
  }
} catch {
  // Ignore unavailable storage during bootstrap.
}

// One spring model for CSS and motion/mini: publish --ura-spring-* easings before first paint.
installSpringTokens(document.documentElement);

const showDiagnostics = shouldShowDiagnostics({
  DEV: import.meta.env.DEV,
});

const inTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

const isComponentKitFixture =
  import.meta.env.DEV &&
  typeof window !== 'undefined' &&
  (new URLSearchParams(window.location.search).get('dev') === 'kit' ||
    window.location.href.startsWith('usagii://fixture/component-kit') ||
    window.location.pathname === '/fixture/component-kit');

const LazyComponentKitShowcase = isComponentKitFixture
  ? lazy(() =>
      import('./dev/ComponentKitShowcase').then((mod) => ({ default: mod.ComponentKitShowcase })),
    )
  : undefined;

const dispose = render(
  () =>
    LazyComponentKitShowcase ? (
      <Suspense fallback={null}>
        <LazyComponentKitShowcase />
      </Suspense>
    ) : (
      <AppShell
        showDiagnostics={showDiagnostics}
        ipc={createEngineIpc(
          (cmd, args) => invoke(cmd, args),
          inTauri
            ? (event, handler) => listen<unknown>(event, (e) => handler(e.payload))
            : undefined,
        )}
        ahpPort={
          inTauri
            ? {
                invoke: (cmd, args) => invoke(cmd, args),
                listen: (event, handler) => listen<unknown>(event, (e) => handler(e.payload)),
              }
            : undefined
        }
        previewIpc={createTauriPreviewIpc((cmd, args) => invoke(cmd, args))}
        pickFile={createFilePicker()}
        pickDirectory={createDirectoryPicker()}
        mediaPort={window}
        themeRoot={document.documentElement}
        locale={resolveLocale(navigator.language)}
      />
    ),
  root,
);

if (inTauri) {
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      // The shell reveals the window only once the engine is attached too ("no engine = no shell").
      void invoke('shell_ready').catch(() => undefined);
    });
  });
}

if (import.meta.hot) {
  import.meta.hot.dispose(dispose);
}
