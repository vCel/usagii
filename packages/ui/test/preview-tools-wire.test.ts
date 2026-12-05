import { describe, expect, test } from 'bun:test';
import type { PreviewTabSnapshot } from '@usagii/shared';
import {
  createTauriPreviewIpc,
  PreviewIpcError,
  type PreviewRuntimeCapabilities,
  type TauriInvokeFn,
} from '../src/lib/preview-ipc';
import { createPreviewTabSession } from '../src/lib/preview-tab-session';
import { createRecordingPreviewTabIpc } from './fixtures/preview-ipc-tabs';

function snapshot(tabId: string, url = 'https://example.test/'): PreviewTabSnapshot {
  return {
    tabId,
    label: tabId,
    url,
    title: 'Example',
    faviconUrl: null,
    generation: 0,
    loading: false,
    canGoBack: false,
    canGoForward: false,
  };
}

describe('S11.35 preview tool wiring and feature-detection fail-soft', () => {
  test('maps every UI tool command to the Rust command with exact arguments', async () => {
    const calls: Array<{ cmd: string; args: Record<string, unknown> | undefined }> = [];
    const caps: PreviewRuntimeCapabilities = {
      favicon: 'supported',
      theme: 'supported',
      find: 'supported',
    };
    const invoke: TauriInvokeFn = async <T>(cmd: string, args?: Record<string, unknown>) => {
      calls.push({ cmd, args });
      if (cmd === 'tab_runtime_capabilities') {
        return caps as T;
      }
      return undefined as T;
    };
    const ipc = createTauriPreviewIpc(invoke);

    await ipc.openDevtools?.('preview-1');
    await ipc.setZoom?.('preview-1', 1.25);
    await ipc.clearData?.();
    await ipc.find?.('preview-1', 'needle', { matchCase: true, backwards: true });
    await ipc.setTheme?.('dark');
    await ipc.openExternal?.('https://example.test/docs');
    await ipc.hardReload?.('preview-1');
    expect(await ipc.getTabCapabilities?.('preview-1')).toEqual(caps);

    expect(calls).toEqual([
      { cmd: 'tab_open_devtools', args: { tabId: 'preview-1' } },
      { cmd: 'tab_set_zoom', args: { tabId: 'preview-1', factor: 1.25 } },
      { cmd: 'tab_clear_data', args: undefined },
      {
        cmd: 'tab_find',
        args: { tabId: 'preview-1', text: 'needle', opts: { matchCase: true, backwards: true } },
      },
      { cmd: 'tab_set_color_scheme', args: { scheme: 'dark' } },
      { cmd: 'open_external', args: { url: 'https://example.test/docs' } },
      { cmd: 'tab_hard_reload', args: { tabId: 'preview-1' } },
      { cmd: 'tab_runtime_capabilities', args: { tabId: 'preview-1' } },
    ]);
  });

  test('normalizes tool errors to code-only PreviewIpcError without leaking raw detail', async () => {
    const secretDetail = 'C:\\Users\\demo\\secret\\webview.dll failed with token=abc123';
    for (const code of [
      'find_unsupported',
      'favicon_unsupported',
      'theme_unsupported',
      'unsupported',
      'forbidden_target',
      'invalid_url',
      'user_action_required',
      'invalid_color_scheme',
      'unknown_target',
    ] as const) {
      const invoke: TauriInvokeFn = async () => {
        throw { code, message: secretDetail };
      };
      const ipc = createTauriPreviewIpc(invoke);
      const err = await ipc.find?.('preview-0', 'needle', { matchCase: false }).catch((e) => e);
      expect(err).toBeInstanceOf(PreviewIpcError);
      expect((err as PreviewIpcError).code).toBe(code);
      expect((err as PreviewIpcError).message).toBe(code);
      expect((err as PreviewIpcError).message).not.toContain('secret');
    }

    const invokeUnknown: TauriInvokeFn = async () => {
      throw new Error(secretDetail);
    };
    const ipcUnknown = createTauriPreviewIpc(invokeUnknown);
    const errUnknown = await ipcUnknown.setTheme?.('light').catch((e: unknown) => e);
    expect(errUnknown).toBeInstanceOf(PreviewIpcError);
    expect((errUnknown as PreviewIpcError).code).toBe('operation_failed');
    expect((errUnknown as PreviewIpcError).message).toBe('operation_failed');
  });

  test('never emits devtools or capability probe for main or non-preview labels', async () => {
    const calls: string[] = [];
    const ipc = createTauriPreviewIpc(async <T>(cmd: string) => {
      calls.push(cmd);
      return undefined as T;
    });

    for (const forbidden of ['main', 'preview', '*', '', 'preview-a', 'preview.0']) {
      const devtoolsErr = await ipc.openDevtools?.(forbidden).catch((e: unknown) => e);
      expect(devtoolsErr).toBeInstanceOf(PreviewIpcError);
      expect((devtoolsErr as PreviewIpcError).code).toBe('forbidden_target');

      const capErr = await ipc.getTabCapabilities?.(forbidden).catch((e: unknown) => e);
      expect(capErr).toBeInstanceOf(PreviewIpcError);
      expect((capErr as PreviewIpcError).code).toBe('forbidden_target');
    }

    expect(calls).toEqual([]);
  });

  test('exposes explicit unsupported runtime state for favicon/theme/find on older runtimes', async () => {
    const olderRuntime: PreviewRuntimeCapabilities = {
      favicon: 'unsupported',
      theme: 'unsupported',
      find: 'unsupported',
    };
    const ipc = createTauriPreviewIpc(async <T>(cmd: string) => {
      if (cmd === 'tab_runtime_capabilities') {
        return olderRuntime as T;
      }
      if (cmd === 'tab_find') {
        throw { code: 'find_unsupported' };
      }
      throw { code: 'unsupported' };
    });

    expect(await ipc.getTabCapabilities?.('preview-0')).toEqual(olderRuntime);
    const findErr = await ipc.find?.('preview-0', 'needle', { matchCase: false }).catch((e) => e);
    expect(findErr).toBeInstanceOf(PreviewIpcError);
    expect((findErr as PreviewIpcError).code).toBe('find_unsupported');
  });

  test('tool commands and broker status track the active tab after a switch', async () => {
    const first = snapshot('preview-0', 'https://example.test/first');
    const second = snapshot('preview-1', 'https://example.test/second');
    const { port, calls } = createRecordingPreviewTabIpc(({ cmd }) => {
      if (cmd === 'tab_list') return { tabs: [first, second], activeTabId: first.tabId };
      if (cmd === 'preview_broker_status') {
        return {
          targetId: 'preview-1',
          kind: 'isolated_webview2',
          url: second.url,
          isolationVerdict: 'proven',
          certificationKind: 'isolated_webview2_brokered',
          isWebView2Certification: false,
          isRealDeviceCertification: false,
          attachedBy: null,
          navigationGeneration: 2,
        };
      }
      return undefined;
    });
    const { listTabs, openTab, closeTab, switchTab, setZoom, setTheme, subscribeTabEvents } = port;
    if (
      !listTabs ||
      !openTab ||
      !closeTab ||
      !switchTab ||
      !setZoom ||
      !setTheme ||
      !subscribeTabEvents
    ) {
      throw new Error('Missing required PreviewIpcPort tab methods');
    }
    const session = createPreviewTabSession({
      ipc: {
        ...port,
        listTabs,
        openTab,
        closeTab,
        switchTab,
        setZoom,
        setTheme,
        subscribeTabEvents,
      },
    });
    try {
      await session.loadTabs();
      expect(await session.switchTab('preview-1')).toBe(true);
      expect(await session.openDevtools()).toBe(true);
      expect(await session.find('needle', { matchCase: false })).toBe(true);
      expect(await session.hardReload()).toBe(true);
      expect(await session.setZoom('preview-1', 1.5)).toBe(true);
      const brokerStatus = await port.getStatus();
      expect(brokerStatus.targetId).toBe('preview-1');

      expect(calls).toContainEqual({ cmd: 'tab_switch', args: { tabId: 'preview-1' } });
      expect(calls).toContainEqual({ cmd: 'tab_open_devtools', args: { tabId: 'preview-1' } });
      expect(calls).toContainEqual({
        cmd: 'tab_find',
        args: { tabId: 'preview-1', text: 'needle', opts: { matchCase: false } },
      });
      expect(calls).toContainEqual({ cmd: 'tab_hard_reload', args: { tabId: 'preview-1' } });
      expect(calls).toContainEqual({
        cmd: 'tab_set_zoom',
        args: { tabId: 'preview-1', factor: 1.5 },
      });
    } finally {
      session.dispose();
    }
  });
});
