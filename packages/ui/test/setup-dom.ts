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
const SOLID_SERVER_FILE_RE = /[\\/]node_modules[\\/]solid-js[\\/]dist[\\/]server(?:\.dev)?\.js$/;
const SOLID_WEB_SERVER_FILE_RE =
  /[\\/]node_modules[\\/]@solidjs[\\/]web[\\/]dist[\\/]server(?:\.dev)?\.js$/;
const SOLID_SIGNALS_PROD_FILE_RE =
  /[\\/]node_modules[\\/]@solidjs[\\/]signals[\\/]dist[\\/]prod[\\/]index\.js$/;
const SOLID_TESTING_LIBRARY_RE =
  /[\\/]node_modules[\\/]@solidjs[\\/]testing-library[\\/]dist[\\/]index\.js$/;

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
  const solidPlugin = uiRequire.resolve('@solidjs/babel-plugin');

  Bun.plugin({
    name: 'usagii-solid-dom-test',
    setup(build) {
      // Bun 1.4 skips onResolve for Solid's exports and test conditions still select SSR.
      // Load the *dev* client builds: Solid 2.0's ownership/flush/cleanup guards only exist there,
      // so production builds would let dev-only crashes pass the suite.
      build.onLoad({ filter: SOLID_SIGNALS_PROD_FILE_RE }, () => ({
        contents: 'export * from "../dev.js";',
        loader: 'js',
      }));
      build.onLoad({ filter: SOLID_SERVER_FILE_RE }, () => ({
        contents: 'export * from "./solid.dev.js";',
        loader: 'js',
      }));
      build.onLoad({ filter: SOLID_WEB_SERVER_FILE_RE }, () => ({
        contents: 'export * from "./web.dev.js";',
        loader: 'js',
      }));
      // Solid 2.0 batches signal updates asynchronously; flush after fireEvent like RTL's act().
      build.onLoad({ filter: SOLID_TESTING_LIBRARY_RE }, async (args) => {
        const source = await Bun.file(args.path).text();
        const patched = source.replace(
          'export * from "@testing-library/dom";',
          `export * from "@testing-library/dom";
import { fireEvent as _rawFireEvent } from "@testing-library/dom";
const fireEvent = new Proxy(_rawFireEvent, {
  apply(target, thisArg, argList) {
    const res = Reflect.apply(target, thisArg, argList);
    flush();
    return res;
  },
  get(target, prop, receiver) {
    const val = Reflect.get(target, prop, receiver);
    if (typeof val !== "function") return val;
    return (...args) => {
      const res = val.apply(target, args);
      flush();
      return res;
    };
  },
});
export { fireEvent };`,
        );
        return { contents: patched, loader: 'js' };
      });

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
          presets: [presetTypescript],
          plugins: [[solidPlugin, { generate: 'dom', hydratable: false }]],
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

/**
 * Solid's dev diagnostics pass the DOM element a finding is about as an extra console argument (a browser
 * links it to the Elements panel). Bun deep-inspects happy-dom nodes, which costs seconds per test file, so
 * print nodes as a short tag summary. Every diagnostic message is still printed in full.
 */
function summarizeConsoleNodes(): void {
  const summarize = (value: unknown): unknown => {
    if (!(value instanceof Node)) return value;
    if (!(value instanceof Element)) return `[${value.nodeName}]`;
    const id = value.id ? `#${value.id}` : '';
    return `<${value.tagName.toLowerCase()}${id}>`;
  };
  for (const method of ['warn', 'error'] as const) {
    const original = console[method].bind(console);
    console[method] = (...args: unknown[]) => original(...args.map(summarize));
  }
}

installDomGlobals();
summarizeConsoleNodes();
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
