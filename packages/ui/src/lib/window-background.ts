import { parseCssColor } from '@usagii/shared';

let lastApplied: string | null = null;

/**
 * Paints the native window brush with the theme's canvas color, so anything the OS shows before or
 * between WebView2 frames (resize, restore, refocus) matches the app instead of the build-time
 * `backgroundColor` in `tauri.conf.json` (dark). No-op outside Tauri.
 */
export function syncNativeWindowBackground(root: HTMLElement): void {
  if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) return;
  if (typeof getComputedStyle !== 'function') return;
  const raw = getComputedStyle(root).getPropertyValue('--ura-bg-canvas').trim();
  const color = parseCssColor(raw);
  if (color === null) return;
  const key = `${color.r},${color.g},${color.b}`;
  if (key === lastApplied) return;
  lastApplied = key;
  void import('@tauri-apps/api/window')
    .then(({ getCurrentWindow }) =>
      getCurrentWindow().setBackgroundColor([color.r, color.g, color.b, 255]),
    )
    .catch(() => {
      lastApplied = null;
    });
}
