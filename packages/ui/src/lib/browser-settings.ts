import { browserSettingsSchema } from '@usagii/shared';
import { createSyncedSignal } from './sync-signal';

const STORAGE_KEY = 'usagii.browser.settings.v1';

type BrowserSettingsStorage = Pick<Storage, 'getItem' | 'setItem'>;

function loadBrowserSettings(storage: BrowserSettingsStorage) {
  try {
    const parsed = browserSettingsSchema.safeParse(
      JSON.parse(storage.getItem(STORAGE_KEY) ?? '{}'),
    );
    if (parsed.success) return parsed.data;
  } catch {
    // Missing or corrupt storage falls back to schema defaults.
  }
  return browserSettingsSchema.parse({});
}

/** App-wide browser preferences, stored independently of workspace layout. */
export function createBrowserSettings(storage: BrowserSettingsStorage) {
  const initial = loadBrowserSettings(storage);
  const [homepage, setHomepage] = createSyncedSignal(initial.homepage);
  const [playwrightEnabled, setPlaywrightEnabled] = createSyncedSignal(initial.playwrightEnabled);

  return {
    homepage,
    playwrightEnabled,
    saveHomepage(raw: string): 'saved' | 'invalid' | 'save_failed' {
      const parsed = browserSettingsSchema.safeParse({
        homepage: raw,
        playwrightEnabled: playwrightEnabled(),
      });
      if (!parsed.success) return 'invalid';
      try {
        storage.setItem(STORAGE_KEY, JSON.stringify(parsed.data));
      } catch {
        return 'save_failed';
      }
      setHomepage(parsed.data.homepage);
      return 'saved';
    },
    savePlaywrightEnabled(enabled: boolean): 'saved' | 'save_failed' {
      const parsed = browserSettingsSchema.parse({
        homepage: homepage(),
        playwrightEnabled: enabled,
      });
      try {
        storage.setItem(STORAGE_KEY, JSON.stringify(parsed));
      } catch {
        return 'save_failed';
      }
      setPlaywrightEnabled(parsed.playwrightEnabled);
      return 'saved';
    },
  };
}
