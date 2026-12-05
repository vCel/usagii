import { validateTargetUrl } from './preview-session';

type AddressInputResult = { kind: 'url' | 'search'; url: string } | { kind: 'invalid'; url: null };

const DEFAULT_SEARCH_ENGINE = 'https://duckduckgo.com/?q={query}';
const SCHEME = /^[a-z][a-z\d+.-]*:/i;
const HOST = /^(?:localhost|\[[\da-f:.]+\]|[a-z\d-]+(?:\.[a-z\d-]+)+)(?::\d+)?(?:[/?#]|$)/i;
const LOCAL_HOST = /^(?:localhost|\[::1\]|127(?:\.\d{1,3}){3})(?:[:/?#]|$)/i;

export function parseAddressInput(
  text: string,
  options?: { searchEngine?: string },
): AddressInputResult {
  const input = text.trim();
  const invalid = { kind: 'invalid', url: null } as const;
  if (!input) return invalid;

  try {
    if (!input.startsWith('?')) {
      if (HOST.test(input)) {
        const scheme = LOCAL_HOST.test(input) ? 'http' : 'https';
        return { kind: 'url', url: validateTargetUrl(`${scheme}://${input}`) };
      }
      if (SCHEME.test(input)) {
        return { kind: 'url', url: validateTargetUrl(input) };
      }
    }

    const query = input.startsWith('?') ? input.slice(1).trim() : input;
    if (!query) return invalid;
    const engine = options?.searchEngine ?? DEFAULT_SEARCH_ENGINE;
    const url = engine.replaceAll('{query}', encodeURIComponent(query));
    return { kind: 'search', url: validateTargetUrl(url) };
  } catch {
    return invalid;
  }
}

export function securityIndicator(url: string): 'secure' | 'insecure' | 'none' {
  try {
    const { protocol } = new URL(url);
    if (protocol === 'https:') return 'secure';
    if (protocol === 'http:') return 'insecure';
    return 'none';
  } catch {
    return 'none';
  }
}

export function shouldOpenExternal(event: {
  readonly key: string;
  readonly ctrlKey?: boolean;
}): boolean {
  return event.key === 'Enter' && event.ctrlKey === true;
}
