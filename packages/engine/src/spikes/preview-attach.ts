/**
 * Master switch for native WebView2 preview automation (R10, AC8).
 * Kept `false` (fail-closed) while the M1 spike verdict is `blocked`:
 * WebView2 `--remote-debugging-port` binds an unauthenticated loopback TCP port
 * reachable by other same-user local processes, violating blueprint §6.
 */
export const PREVIEW_AUTOMATION_ENABLED = false;

export type PreviewIsolationErrorCode = 'automation_blocked' | 'forbidden_target' | 'attach_failed';

export class PreviewIsolationError extends Error {
  readonly code: PreviewIsolationErrorCode;

  constructor(code: PreviewIsolationErrorCode, message: string) {
    super(message);
    this.name = 'PreviewIsolationError';
    this.code = code;
  }
}

export interface PreviewAttachRequest {
  readonly cdpEndpoint: string;
  readonly targetUrl: string;
}

const TRUSTED_SHELL_HOSTS = new Set(['tauri.localhost']);
const TRUSTED_DEV_ORIGIN_PORT = '1420';

/**
 * Returns false for any URL belonging to the trusted Tauri shell (`tauri.localhost`,
 * `tauri://`, or the Vite dev shell on port 1420), preventing automation from touching the shell.
 */
export function isAllowedPreviewTarget(targetUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }
  if (TRUSTED_SHELL_HOSTS.has(parsed.hostname.toLowerCase())) {
    return false;
  }
  if (
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') &&
    parsed.port === TRUSTED_DEV_ORIGIN_PORT
  ) {
    return false;
  }
  return true;
}

/**
 * Guarded entry point for attaching automation to a native preview target.
 * Fails closed while `PREVIEW_AUTOMATION_ENABLED` is false, and always refuses trusted-shell URLs.
 */
export async function attachPreviewTarget(
  request: PreviewAttachRequest,
  options?: { enabledOverride?: boolean },
): Promise<never> {
  const enabled = options?.enabledOverride ?? PREVIEW_AUTOMATION_ENABLED;
  if (!enabled) {
    throw new PreviewIsolationError(
      'automation_blocked',
      'native preview automation is disabled: packaged loopback-port isolation is blocked (see docs/spikes/preview-isolation.md)',
    );
  }
  if (!isAllowedPreviewTarget(request.targetUrl)) {
    throw new PreviewIsolationError(
      'forbidden_target',
      `refusing to attach automation to trusted shell or invalid URL: ${request.targetUrl}`,
    );
  }
  throw new PreviewIsolationError(
    'attach_failed',
    'brokered CDP transport is not implemented in M1 (planned for M5)',
  );
}
