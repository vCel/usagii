import { describe, expect, test } from 'bun:test';

interface PreviewTargetInfo {
  readonly targetId: string;
  readonly kind: 'isolated_webview2' | 'pinned_chromium_independent';
  readonly url: string;
  readonly isolationVerdict: 'proven' | 'blocked';
  readonly certificationKind: 'isolated_webview2_brokered' | 'independent_chromium_fidelity';
  readonly isWebView2Certification: boolean;
  readonly isRealDeviceCertification: boolean;
  readonly disposableProfile: boolean;
  readonly attachedBy: string | null;
}

interface RegistryModule {
  PreviewRegistryError: new (code: string, message: string) => Error & { code: string };
  isAllowedPreviewOrigin(targetUrl: string): boolean;
  isLoopbackDebugEndpoint(endpoint: string): boolean;
  PreviewTargetRegistry: new () => {
    registerIsolatedWebView2(input: {
      targetId: string;
      label: string;
      url: string;
      isolationVerdict: 'proven' | 'blocked';
      pipeName: string;
      attachNonce: string;
      blockingReasons?: readonly string[];
    }): PreviewTargetInfo;
    registerIndependentChromium(input: {
      targetId: string;
      label: string;
      url: string;
      profileDir: string;
      disposableProfile: boolean;
      browserBuild: string;
      isWebView2Certification?: boolean;
      isRealDeviceCertification?: boolean;
    }): PreviewTargetInfo;
    attachExclusive(targetId: string, ownerId: string): { targetId: string; ownerId: string };
    detach(targetId: string, ownerId: string): void;
    getTarget(targetId: string): PreviewTargetInfo | undefined;
    listTargets(): readonly PreviewTargetInfo[];
    unregister(targetId: string): void;
  };
}

const registryModulePath = '../src/preview/target-registry';

async function loadRegistry(): Promise<RegistryModule> {
  return (await import(registryModulePath)) as RegistryModule;
}

function errorCode(fn: () => unknown): string | undefined {
  try {
    fn();
    return undefined;
  } catch (err) {
    if (err instanceof Error && 'code' in err && typeof err.code === 'string') {
      return err.code;
    }
    throw err;
  }
}

describe('S5.3 PreviewTargetRegistry isolation and exclusivity (RED until S5.7)', () => {
  test('fails closed when WebView2 isolation verdict is blocked', async () => {
    const { PreviewTargetRegistry } = await loadRegistry();
    const registry = new PreviewTargetRegistry();
    expect(
      errorCode(() =>
        registry.registerIsolatedWebView2({
          targetId: 'preview-1',
          label: 'Preview',
          url: 'http://127.0.0.1:4173/',
          isolationVerdict: 'blocked',
          pipeName: '\\\\.\\pipe\\usagii-preview-test',
          attachNonce: 'nonce-12345678',
          blockingReasons: ['no_debug_port_false'],
        }),
      ),
    ).toBe('automation_blocked');
  });

  test('rejects unauthenticated loopback CDP endpoints and trusted-shell origins', async () => {
    const { PreviewTargetRegistry, isAllowedPreviewOrigin, isLoopbackDebugEndpoint } =
      await loadRegistry();

    for (const forbidden of [
      'http://tauri.localhost/',
      'https://tauri.localhost/settings',
      'tauri://localhost/',
      'http://localhost:1420/',
      'http://127.0.0.1:1420/',
      'file:///C:/Windows/System32/cmd.exe',
      'javascript:alert(1)',
    ]) {
      expect(isAllowedPreviewOrigin(forbidden)).toBe(false);
    }
    expect(isAllowedPreviewOrigin('http://127.0.0.1:4173/')).toBe(true);
    expect(isAllowedPreviewOrigin('http://localhost:5173/app')).toBe(true);

    expect(isLoopbackDebugEndpoint('http://127.0.0.1:9222')).toBe(true);
    expect(isLoopbackDebugEndpoint('ws://localhost:9222/devtools/browser/1')).toBe(true);
    expect(isLoopbackDebugEndpoint('\\\\.\\pipe\\usagii-preview-broker-1')).toBe(false);

    const registry = new PreviewTargetRegistry();
    expect(
      errorCode(() =>
        registry.registerIsolatedWebView2({
          targetId: 'preview-bad-pipe',
          label: 'Preview',
          url: 'http://127.0.0.1:4173/',
          isolationVerdict: 'proven',
          pipeName: 'http://127.0.0.1:9222',
          attachNonce: 'nonce-12345678',
        }),
      ),
    ).toBe('unauthenticated_endpoint');

    expect(
      errorCode(() =>
        registry.registerIsolatedWebView2({
          targetId: 'preview-bad-url',
          label: 'Preview',
          url: 'http://tauri.localhost/',
          isolationVerdict: 'proven',
          pipeName: '\\\\.\\pipe\\usagii-preview-broker-1',
          attachNonce: 'nonce-12345678',
        }),
      ),
    ).toBe('forbidden_target');
  });

  test('enforces single exclusive attachment and releases on detach', async () => {
    const { PreviewTargetRegistry } = await loadRegistry();
    const registry = new PreviewTargetRegistry();
    registry.registerIsolatedWebView2({
      targetId: 'preview-1',
      label: 'Preview',
      url: 'http://127.0.0.1:4173/',
      isolationVerdict: 'proven',
      pipeName: '\\\\.\\pipe\\usagii-preview-broker-1',
      attachNonce: 'nonce-12345678',
    });

    const first = registry.attachExclusive('preview-1', 'playwright-runner-1');
    expect(first.targetId).toBe('preview-1');
    expect(first.ownerId).toBe('playwright-runner-1');

    expect(errorCode(() => registry.attachExclusive('preview-1', 'playwright-runner-2'))).toBe(
      'already_attached',
    );

    registry.detach('preview-1', 'playwright-runner-1');
    const second = registry.attachExclusive('preview-1', 'playwright-runner-2');
    expect(second.ownerId).toBe('playwright-runner-2');
    expect(registry.getTarget('preview-1')?.attachedBy).toBe('playwright-runner-2');
    expect(registry.listTargets()).toHaveLength(1);
    expect(errorCode(() => registry.detach('preview-1', 'other-owner'))).toBe('detach_denied');
    expect(errorCode(() => registry.attachExclusive('missing-id', 'owner'))).toBe('unknown_target');
    expect(errorCode(() => registry.detach('missing-id', 'owner'))).toBe('unknown_target');

    registry.unregister('preview-1');
    expect(registry.getTarget('preview-1')).toBeUndefined();
    expect(registry.listTargets()).toHaveLength(0);
  });

  test('pinned Chromium independent target uses disposable profile and refuses WebView2/real-device certification claims', async () => {
    const { PreviewTargetRegistry } = await loadRegistry();
    const registry = new PreviewTargetRegistry();

    expect(
      errorCode(() =>
        registry.registerIndependentChromium({
          targetId: 'chromium-1',
          label: 'Chromium fidelity',
          url: 'http://127.0.0.1:4173/',
          profileDir: 'C:\\temp\\usagii-m5-chromium-1',
          disposableProfile: false,
          browserBuild: '153.0.8010.12',
        }),
      ),
    ).toBe('non_disposable_profile');

    expect(
      errorCode(() =>
        registry.registerIndependentChromium({
          targetId: 'chromium-2',
          label: 'Chromium fidelity',
          url: 'http://127.0.0.1:4173/',
          profileDir: 'C:\\temp\\usagii-m5-chromium-2',
          disposableProfile: true,
          browserBuild: '153.0.8010.12',
          isWebView2Certification: true,
        }),
      ),
    ).toBe('invalid_certification_claim');

    const registered = registry.registerIndependentChromium({
      targetId: 'chromium-3',
      label: 'Chromium fidelity',
      url: 'http://127.0.0.1:4173/',
      profileDir: 'C:\\temp\\usagii-m5-chromium-3',
      disposableProfile: true,
      browserBuild: '153.0.8010.12',
    });
    expect(registered.certificationKind).toBe('independent_chromium_fidelity');
    expect(registered.isWebView2Certification).toBe(false);
    expect(registered.isRealDeviceCertification).toBe(false);
    expect(registered.disposableProfile).toBe(true);
  });
});
