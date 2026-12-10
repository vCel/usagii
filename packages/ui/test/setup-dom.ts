import { afterEach } from 'bun:test';
import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { transformSync } from '@babel/core';
import { Window } from 'happy-dom';

const DOM_GLOBALS = [
  'window',
  'document',
  'navigator',
  'HTMLElement',
  'customElements',
  'HTMLHeadElement',
  'HTMLBodyElement',
  'HTMLHtmlElement',
  'HTMLDivElement',
  'HTMLButtonElement',
  'HTMLStyleElement',
  'SVGElement',
  'Element',
  'Node',
  'NodeFilter',
  'TreeWalker',
  'Text',
  'Comment',
  'DocumentFragment',
  'Event',
  'CustomEvent',
  'UIEvent',
  'MouseEvent',
  'KeyboardEvent',
  'FocusEvent',
  'PointerEvent',
  'InputEvent',
  'MutationObserver',
  'ResizeObserver',
  'CSSStyleSheet',
] as const;

const BOUND_WINDOW_METHODS = [
  'getComputedStyle',
  'requestAnimationFrame',
  'cancelAnimationFrame',
] as const;

const UI_JSX_FILE_RE = /[\\/]packages[\\/]ui[\\/].*\.[tj]sx$/;
const ICON_URLS_FILE_RE =
  /[\\/]packages[\\/]ui[\\/]src[\\/]assets[\\/]provider-icons[\\/]urls\.ts$/;
const SOLID_SERVER_FILE_RE =
  /[\\/]node_modules[\\/]solid-js[\\/](?:(?:web|store)[\\/])?dist[\\/]server\.js$/;

function installDomGlobals(): void {
  const domWindow = new Window();

  for (const key of DOM_GLOBALS) {
    const value: unknown = Reflect.get(domWindow, key);
    if (value !== undefined) {
      Object.defineProperty(globalThis, key, {
        value,
        writable: true,
        configurable: true,
        enumerable: true,
      });
    }
  }

  for (const method of BOUND_WINDOW_METHODS) {
    const value: unknown = Reflect.get(domWindow, method);
    if (typeof value === 'function') {
      Object.defineProperty(globalThis, method, {
        value: value.bind(domWindow),
        writable: true,
        configurable: true,
        enumerable: true,
      });
    }
  }

  const matchMedia = domWindow.matchMedia.bind(domWindow);
  const matchMediaStub = (query: string) =>
    Object.defineProperty(matchMedia(query), 'matches', { value: false, configurable: true });
  for (const target of [domWindow, globalThis]) {
    Object.defineProperty(target, 'matchMedia', {
      value: matchMediaStub,
      writable: true,
      configurable: true,
    });
  }

  // happy-dom ships a partial Element.animate. Hide it so primitives/motion takes its deterministic
  // instant path in tests (end state applied synchronously); a test can opt in by restoring it.
  Object.defineProperty(domWindow.Element.prototype, 'animate', {
    value: undefined,
    writable: true,
    configurable: true,
  });
}

function registerSolidPlugin(): void {
  const uiRequire = createRequire(import.meta.url);
  const presetTypescript = uiRequire.resolve('@babel/preset-typescript');
  const presetSolid = uiRequire.resolve('babel-preset-solid');

  Bun.plugin({
    name: 'usagii-solid-dom-test',
    setup(build) {
      // Bun 1.4 skips onResolve for Solid's exports and test conditions still select SSR.
      build.onLoad({ filter: SOLID_SERVER_FILE_RE }, () => ({
        contents: 'export * from "./dev.js";',
        loader: 'js',
      }));

      // Bun has no Vite `import.meta.glob`: serve the icon URL map as `file://` URLs of the same
      // directory, matching what the former per-file `new URL(..., import.meta.url)` map gave tests.
      build.onLoad({ filter: ICON_URLS_FILE_RE }, (args) => {
        const dir = dirname(args.path);
        const urls = Object.fromEntries(
          readdirSync(dir)
            .filter((file) => file.endsWith('.svg'))
            .map((file) => [file, pathToFileURL(join(dir, file)).href]),
        );
        return {
          contents: `export const ICON_ASSET_URLS = Object.freeze(${JSON.stringify(urls)});`,
          loader: 'js',
        };
      });

      build.onLoad({ filter: UI_JSX_FILE_RE }, async (args) => {
        const source = await Bun.file(args.path).text();
        const transformed = transformSync(source, {
          filename: args.path,
          presets: [presetTypescript, [presetSolid, { generate: 'dom', hydratable: false }]],
          sourceMaps: 'inline',
          babelrc: false,
          configFile: false,
        });
        if (!transformed?.code) {
          throw new Error(`Failed to transform Solid JSX file: ${args.path}`);
        }
        return { contents: transformed.code, loader: 'js' };
      });
    },
  });
}

installDomGlobals();
registerSolidPlugin();

let cleanupFn: (() => void) | undefined;

afterEach(async () => {
  if (document.body.childNodes.length === 0) {
    return;
  }
  if (cleanupFn === undefined) {
    // Dynamically imported after plugin registration so testing-library binds to browser solid-js.
    const testingLibrary = await import('@solidjs/testing-library');
    cleanupFn = testingLibrary.cleanup;
  }
  cleanupFn();
});
