/**
 * Hosted URL of every SVG in this directory, keyed by file name (`'anthropic.svg'`).
 *
 * Vite expands the glob at build time and emits each SVG as a local asset (or inlines it under
 * `assetsInlineLimit`), exactly as the former per-file `new URL(..., import.meta.url)` map did.
 * Bun has no `import.meta.glob`, so `test/setup-dom.ts` replaces this module in tests with an
 * equivalent `file://` map built from the same directory.
 */
const modules = import.meta.glob<string>('./*.svg', {
  eager: true,
  query: '?url',
  import: 'default',
});

export const ICON_ASSET_URLS: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(modules).map(([path, url]) => [path.slice(path.lastIndexOf('/') + 1), url]),
);
