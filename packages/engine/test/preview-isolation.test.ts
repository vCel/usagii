import { describe, expect, test } from 'bun:test';
import {
  attachPreviewTarget,
  isAllowedPreviewTarget,
  PREVIEW_AUTOMATION_ENABLED,
  PreviewIsolationError,
} from '../src/spikes/preview-attach';

describe('Native preview isolation guard (R10, AC8)', () => {
  test('preview automation is disabled by default while verdict is blocked', () => {
    expect(PREVIEW_AUTOMATION_ENABLED).toBe(false);
  });

  test('attachPreviewTarget fails closed with automation_blocked when disabled', async () => {
    await expect(
      attachPreviewTarget({
        cdpEndpoint: 'http://127.0.0.1:9222',
        targetUrl: 'http://127.0.0.1:3000/',
      }),
    ).rejects.toThrow(PreviewIsolationError);

    try {
      await attachPreviewTarget({
        cdpEndpoint: 'http://127.0.0.1:9222',
        targetUrl: 'http://127.0.0.1:3000/',
      });
    } catch (error) {
      expect(error).toBeInstanceOf(PreviewIsolationError);
      if (error instanceof PreviewIsolationError) {
        expect(error.code).toBe('automation_blocked');
      }
    }
  });

  test('isAllowedPreviewTarget refuses trusted shell origins and allows ordinary preview URLs', () => {
    expect(isAllowedPreviewTarget('http://tauri.localhost/')).toBe(false);
    expect(isAllowedPreviewTarget('https://tauri.localhost/index.html')).toBe(false);
    expect(isAllowedPreviewTarget('tauri://localhost/')).toBe(false);
    expect(isAllowedPreviewTarget('http://localhost:1420/')).toBe(false);
    expect(isAllowedPreviewTarget('http://127.0.0.1:1420/')).toBe(false);
    expect(isAllowedPreviewTarget('http://127.0.0.1:3000/app')).toBe(true);
    expect(isAllowedPreviewTarget('http://localhost:5173/')).toBe(true);
  });

  test('rejects trusted-shell target URLs even when enabled override is passed in tests', async () => {
    await expect(
      attachPreviewTarget(
        {
          cdpEndpoint: 'http://127.0.0.1:9222',
          targetUrl: 'http://tauri.localhost/',
        },
        { enabledOverride: true },
      ),
    ).rejects.toMatchObject({
      name: 'PreviewIsolationError',
      code: 'forbidden_target',
    });
  });
});
