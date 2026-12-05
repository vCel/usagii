import type { PreviewTargetInfo } from '@usagii/shared';

export type PreviewRegistryErrorCode =
  | 'automation_blocked'
  | 'already_attached'
  | 'forbidden_target'
  | 'unauthenticated_endpoint'
  | 'unknown_target'
  | 'non_disposable_profile'
  | 'invalid_certification_claim'
  | 'detach_denied';

export class PreviewRegistryError extends Error {
  readonly code: PreviewRegistryErrorCode;

  constructor(code: PreviewRegistryErrorCode, message: string) {
    super(message);
    this.name = 'PreviewRegistryError';
    this.code = code;
  }
}

const TRUSTED_SHELL_HOSTS = new Set(['tauri.localhost']);
const TRUSTED_DEV_PORT = '1420';

/** Returns false for any trusted Tauri shell URL or non-HTTP(S) scheme. */
export function isAllowedPreviewOrigin(targetUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (TRUSTED_SHELL_HOSTS.has(host)) {
    return false;
  }
  if ((host === 'localhost' || host === '127.0.0.1') && parsed.port === TRUSTED_DEV_PORT) {
    return false;
  }
  return true;
}

/** Detects unauthenticated TCP/WS loopback debug endpoints forbidden by R2. */
export function isLoopbackDebugEndpoint(endpoint: string): boolean {
  const trimmed = endpoint.trim();
  if (/^\\\\\.\\pipe\\/i.test(trimmed)) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return (
      parsed.protocol === 'http:' ||
      parsed.protocol === 'https:' ||
      parsed.protocol === 'ws:' ||
      parsed.protocol === 'wss:'
    );
  } catch {
    return true;
  }
}

export interface RegisterWebView2Input {
  readonly targetId: string;
  readonly label: string;
  readonly url: string;
  readonly isolationVerdict: 'proven' | 'blocked';
  readonly pipeName: string;
  readonly attachNonce: string;
  readonly blockingReasons?: readonly string[];
}

export interface RegisterChromiumInput {
  readonly targetId: string;
  readonly label: string;
  readonly url: string;
  readonly profileDir: string;
  readonly disposableProfile: boolean;
  readonly browserBuild: string;
  readonly isWebView2Certification?: boolean;
  readonly isRealDeviceCertification?: boolean;
}

export interface PreviewAttachment {
  readonly targetId: string;
  readonly ownerId: string;
  readonly attachedAt: number;
}

interface InternalTarget {
  info: PreviewTargetInfo;
  pipeName?: string;
  attachNonce?: string;
  profileDir?: string;
  browserBuild?: string;
}

/**
 * Engine-owned preview target registry enforcing fail-closed isolation,
 * brokered non-loopback endpoints, exclusive attachment, and honest labeling.
 */
export class PreviewTargetRegistry {
  private readonly targets = new Map<string, InternalTarget>();

  registerIsolatedWebView2(input: RegisterWebView2Input): PreviewTargetInfo {
    if (input.isolationVerdict !== 'proven') {
      const reason = input.blockingReasons?.join(', ') ?? 'isolation_unproven';
      throw new PreviewRegistryError(
        'automation_blocked',
        `isolated WebView2 preview automation is blocked (${reason})`,
      );
    }
    if (isLoopbackDebugEndpoint(input.pipeName)) {
      throw new PreviewRegistryError(
        'unauthenticated_endpoint',
        'refusing unauthenticated loopback debug endpoint for isolated preview',
      );
    }
    if (!isAllowedPreviewOrigin(input.url)) {
      throw new PreviewRegistryError(
        'forbidden_target',
        `refusing trusted-shell or invalid target URL: ${input.url}`,
      );
    }
    const info: PreviewTargetInfo = {
      targetId: input.targetId,
      kind: 'isolated_webview2',
      label: input.label,
      url: input.url,
      isolationVerdict: 'proven',
      certificationKind: 'isolated_webview2_brokered',
      isWebView2Certification: false,
      isRealDeviceCertification: false,
      disposableProfile: false,
      attachedBy: null,
    };
    this.targets.set(input.targetId, {
      info,
      pipeName: input.pipeName,
      attachNonce: input.attachNonce,
    });
    return info;
  }

  registerIndependentChromium(input: RegisterChromiumInput): PreviewTargetInfo {
    if (!input.disposableProfile || !input.profileDir) {
      throw new PreviewRegistryError(
        'non_disposable_profile',
        'independent Chromium target requires a disposable profile directory',
      );
    }
    if (input.isWebView2Certification || input.isRealDeviceCertification) {
      throw new PreviewRegistryError(
        'invalid_certification_claim',
        'pinned Chromium cannot be claimed as WebView2 or real-device certification',
      );
    }
    if (!isAllowedPreviewOrigin(input.url)) {
      throw new PreviewRegistryError(
        'forbidden_target',
        `refusing trusted-shell or invalid target URL: ${input.url}`,
      );
    }
    const info: PreviewTargetInfo = {
      targetId: input.targetId,
      kind: 'pinned_chromium_independent',
      label: input.label,
      url: input.url,
      isolationVerdict: 'proven',
      certificationKind: 'independent_chromium_fidelity',
      isWebView2Certification: false,
      isRealDeviceCertification: false,
      disposableProfile: true,
      attachedBy: null,
    };
    this.targets.set(input.targetId, {
      info,
      profileDir: input.profileDir,
      browserBuild: input.browserBuild,
    });
    return info;
  }

  attachExclusive(targetId: string, ownerId: string): PreviewAttachment {
    const entry = this.targets.get(targetId);
    if (!entry) {
      throw new PreviewRegistryError('unknown_target', `unknown preview target: ${targetId}`);
    }
    if (entry.info.isolationVerdict !== 'proven') {
      throw new PreviewRegistryError('automation_blocked', 'preview target isolation is blocked');
    }
    if (entry.info.attachedBy !== null) {
      throw new PreviewRegistryError(
        'already_attached',
        `preview target ${targetId} is already attached`,
      );
    }
    entry.info = { ...entry.info, attachedBy: ownerId };
    return { targetId, ownerId, attachedAt: Date.now() };
  }

  detach(targetId: string, ownerId: string): void {
    const entry = this.targets.get(targetId);
    if (!entry) {
      throw new PreviewRegistryError('unknown_target', `unknown preview target: ${targetId}`);
    }
    if (entry.info.attachedBy !== ownerId) {
      throw new PreviewRegistryError('detach_denied', `owner ${ownerId} does not hold target`);
    }
    entry.info = { ...entry.info, attachedBy: null };
  }

  getTarget(targetId: string): PreviewTargetInfo | undefined {
    return this.targets.get(targetId)?.info;
  }

  listTargets(): readonly PreviewTargetInfo[] {
    return [...this.targets.values()].map((entry) => entry.info);
  }

  unregister(targetId: string): void {
    this.targets.delete(targetId);
  }
}
