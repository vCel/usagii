/*
 * Assumed S11.23 API:
 * parseAddressInput(text: string, options?: { searchEngine?: string }):
 *   { kind: 'url' | 'search'; url: string } | { kind: 'invalid'; url: null }
 * searchEngine is a URL template with a {query} placeholder for the encoded query.
 * securityIndicator(url: string): 'secure' | 'insecure' | 'none'
 * shouldOpenExternal(event: Pick<KeyboardEvent, 'key' | 'ctrlKey'>): boolean
 */
import { describe, expect, test } from 'bun:test';
import {
  parseAddressInput,
  securityIndicator,
  shouldOpenExternal,
} from '../src/lib/preview-address-bar';
import { createTauriPreviewIpc, type PreviewBrokerStatusSnapshot } from '../src/lib/preview-ipc';
import { createPreviewSession } from '../src/lib/preview-session';

describe('preview address bar', () => {
  test.each([
    ['https://example.com/docs?lang=en', 'https://example.com/docs?lang=en'],
    ['http://example.com/docs', 'http://example.com/docs'],
    ['example.com', 'https://example.com/'],
    ['localhost:3000', 'http://localhost:3000/'],
    ['127.0.0.1:3000', 'http://127.0.0.1:3000/'],
  ])('parses %s as a navigation target', (input, url) => {
    expect(parseAddressInput(input)).toEqual({ kind: 'url', url });
  });

  test.each([
    ['weather', 'weather'],
    ['cats & dogs', 'cats%20%26%20dogs'],
    ['?example.com', 'example.com'],
  ])('searches DuckDuckGo for %s', (input, encodedQuery) => {
    expect(parseAddressInput(input)).toEqual({
      kind: 'search',
      url: `https://duckduckgo.com/?q=${encodedQuery}`,
    });
  });

  test('supports a configured engine but rejects a forbidden search target', () => {
    expect(
      parseAddressInput('cats & dogs', {
        searchEngine: 'https://example.com/search?q={query}',
      }),
    ).toEqual({ kind: 'search', url: 'https://example.com/search?q=cats%20%26%20dogs' });
    expect(
      parseAddressInput('cats & dogs', {
        searchEngine: 'http://localhost:1420/?q={query}',
      }),
    ).toEqual({ kind: 'invalid', url: null });
  });

  test('passes its generated search URL through existing preview target validation', async () => {
    const status: PreviewBrokerStatusSnapshot = {
      targetId: 'preview-1',
      kind: 'isolated_webview2',
      url: 'https://example.com/',
      isolationVerdict: 'proven',
      certificationKind: 'isolated_webview2_brokered',
      isWebView2Certification: true,
      isRealDeviceCertification: false,
      attachedBy: null,
      navigationGeneration: 1,
    };
    const opened: unknown[] = [];
    const ipc = createTauriPreviewIpc(async <T>(cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'preview_broker_status') return status as T;
      if (cmd === 'preview_open') {
        opened.push(args?.url);
        return { ...status, url: args?.url, attachedBy: 'preview-ui' } as T;
      }
      throw new Error(`Unexpected command: ${cmd}`);
    });
    const session = createPreviewSession({ ipc });
    const result = parseAddressInput('cats & dogs');
    if (result.kind !== 'search') throw new Error('Expected a search URL');

    await session.loadStatus();
    expect(await session.navigateTo(result.url)).toBe(true);
    expect(opened).toEqual([result.url]);
  });

  test.each([
    'javascript:void(0)',
    'file:///index.html',
    'data:text/plain,hello',
    'tauri://localhost',
    'https://tauri.localhost/',
    'https://app.tauri.localhost/',
    'app.tauri.localhost',
    'http://localhost:1420/',
    'localhost:1420',
    'http://127.0.0.1:1420/',
  ])('rejects %s without turning it into a search', (input) => {
    expect(parseAddressInput(input)).toEqual({ kind: 'invalid', url: null });
  });

  test('reports the security indicator from the URL scheme', () => {
    expect(securityIndicator('https://example.com/')).toBe('secure');
    expect(securityIndicator('http://example.com/')).toBe('insecure');
    expect(securityIndicator('file:///index.html')).toBe('none');
    expect(securityIndicator('')).toBe('none');
  });

  test('requests external open only for Ctrl+Enter', () => {
    expect(shouldOpenExternal({ key: 'Enter', ctrlKey: true })).toBe(true);
    expect(shouldOpenExternal({ key: 'Enter', ctrlKey: false })).toBe(false);
    expect(shouldOpenExternal({ key: 'Escape', ctrlKey: true })).toBe(false);
  });
});
