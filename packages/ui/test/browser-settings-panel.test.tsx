import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import type { OptionalToolSpec } from '@usagii/shared';
import { createBrowserSettings } from '../src/lib/browser-settings';
import { BrowserSettingsPanel } from '../src/pages/BrowserSettingsPanel';

function createMemoryStorage(): Pick<Storage, 'getItem' | 'setItem'> {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

describe('BrowserSettingsPanel lazy Playwright probe, install & toggle', () => {
  afterEach(() => {
    cleanup();
  });

  test('probes lazily on mount, installs playwright-core, and persists playwrightEnabled toggle', async () => {
    const storage = createMemoryStorage();
    const settings = createBrowserSettings(storage);
    const probed: string[] = [];
    const installed: string[] = [];

    const notInstalledSpec: OptionalToolSpec = {
      id: 'playwright-core',
      displayName: 'Playwright Core',
      description: 'Optional CDP runner',
      status: 'not_installed',
      sizeEstimateMb: 13,
      capabilities: ['browser.playwright.run_test_suite'],
    };
    const readySpec: OptionalToolSpec = {
      ...notInstalledSpec,
      status: 'ready',
      version: '1.63.0',
      installDir: 'C:/tmp/tools/playwright-core',
      entryPath: 'C:/tmp/tools/playwright-core/node_modules/playwright-core/index.js',
    };

    const { getByRole, getByText } = render(() => (
      <BrowserSettingsPanel
        settings={settings}
        locale="en"
        optionalTools={{
          probeOptionalTool: async (toolId) => {
            probed.push(toolId);
            return notInstalledSpec;
          },
          installOptionalTool: async (toolId) => {
            installed.push(toolId);
            return readySpec;
          },
        }}
      />
    ));

    await waitFor(() => {
      expect(probed).toEqual(['playwright-core']);
      expect(getByRole('status').textContent).toBe('Not installed');
    });

    const toggle = getByRole('switch', { name: /Expose Playwright tools to agent prompts/i });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(toggle);
    expect(settings.playwrightEnabled()).toBe(true);
    expect(toggle.getAttribute('aria-checked')).toBe('true');

    fireEvent.click(getByRole('button', { name: /Install \(~13 MB\)/i }));
    await waitFor(() => {
      expect(installed).toEqual(['playwright-core']);
      expect(getByRole('status').textContent).toBe('Ready');
      expect(getByText('v1.63.0')).toBeTruthy();
    });
  });
});
