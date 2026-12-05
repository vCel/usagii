import { z } from 'zod';

const DEFAULT_BROWSER_HOMEPAGE = 'https://duckduckgo.com/';

const browserHomepageSchema = z
  .string()
  .trim()
  .transform((value, ctx) => {
    const url = URL.canParse(value) ? new URL(value) : null;
    const host = url?.hostname;
    if (
      !url ||
      !host ||
      (url.protocol !== 'http:' && url.protocol !== 'https:') ||
      host === 'tauri.localhost' ||
      host.endsWith('.tauri.localhost') ||
      (url.port === '1420' && ['localhost', '127.0.0.1', '[::1]'].includes(host))
    ) {
      ctx.addIssue({ code: 'custom', message: 'Expected an HTTP or HTTPS browser homepage' });
      return z.NEVER;
    }
    return url.href;
  });

/**
 * @primitive Persisted browser settings contract.
 * @invariants Missing homepages use DuckDuckGo; saved homepages are canonical HTTP(S) URLs outside app origins.
 * @consumers Browser settings storage, Settings form, and browser tab session.
 */
export const browserSettingsSchema = z.strictObject({
  homepage: browserHomepageSchema.default(DEFAULT_BROWSER_HOMEPAGE),
  playwrightEnabled: z.boolean().default(false),
});
