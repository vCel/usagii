import { describe, expect, test } from 'bun:test';
import { browserSettingsSchema } from '../src';

describe('browser settings', () => {
  test('defaults to DuckDuckGo and playwrightEnabled false when no settings have been saved', () => {
    expect(browserSettingsSchema.parse({})).toEqual({
      homepage: 'https://duckduckgo.com/',
      playwrightEnabled: false,
    });
  });

  test('normalizes a valid HTTP homepage', () => {
    expect(browserSettingsSchema.parse({ homepage: '  http://example.test  ' }).homepage).toBe(
      'http://example.test/',
    );
  });

  test.each([
    '',
    'example.test',
    'file:///tmp/page.html',
    'http://tauri.localhost/',
    'http://[::1]:1420/',
  ])('rejects a homepage the browser cannot open: %s', (homepage) =>
    expect(browserSettingsSchema.safeParse({ homepage }).success).toBe(false),
  );
});
