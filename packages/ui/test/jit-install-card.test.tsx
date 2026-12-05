import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import type { JitInstallBlockPayload } from '@usagii/shared';
import { registerJitInstallBlock } from '../src/features/tools/JitInstallCard';
import { InlineBlockHost } from '../src/primitives/inline-block/InlineBlockHost';
import { createInlineBlockRegistry } from '../src/registries/inlineBlockRegistry';

describe('JitInstallCard & InlineBlockRegistry jit-tool-install', () => {
  afterEach(() => {
    cleanup();
  });

  test('renders JIT install card inside InlineBlockHost, handles error failure honestly, and settles to Ready on success', async () => {
    const registry = createInlineBlockRegistry();
    const installed: Array<{ toolId: string; blockId: string }> = [];
    const cancelled: Array<{ toolId: string; blockId: string }> = [];
    let shouldFailNext = true;

    const unreg = registerJitInstallBlock(registry, {
      onInstallAndContinue: async (toolId, blockId) => {
        if (shouldFailNext) {
          throw new Error('Bun binary missing');
        }
        installed.push({ toolId, blockId });
      },
      onCancel: (toolId, blockId) => {
        cancelled.push({ toolId, blockId });
      },
    });

    const payload: JitInstallBlockPayload = {
      toolId: 'playwright-core',
      displayName: 'Playwright Core',
      description: 'Optional CDP runner for .spec.ts E2E verification.',
      requestedCapability: 'browser.playwright.run_test_suite',
      sizeEstimateMb: 13,
      status: 'not_installed',
    };

    const { getByText, getByRole, queryByRole } = render(() => (
      <InlineBlockHost
        id="block-jit-1"
        kind="jit-tool-install"
        payload={payload}
        registry={registry}
      />
    ));

    expect(getByText('Playwright Core')).toBeTruthy();
    expect(getByText('Optional ~13 MB')).toBeTruthy();
    expect(getByText(/0 MB browser binaries/)).toBeTruthy();

    fireEvent.click(getByRole('button', { name: 'Cancel' }));
    expect(cancelled).toEqual([{ toolId: 'playwright-core', blockId: 'block-jit-1' }]);

    // Failed install throws instead of flipping to Ready (H3).
    fireEvent.click(getByRole('button', { name: /Install & Continue/i }));
    await waitFor(() => {
      expect(getByRole('alert').textContent).toContain('Bun binary missing');
    });
    expect(getByRole('status').textContent).toBe('Optional ~13 MB');
    expect(getByRole('button', { name: /Install & Continue/i })).toBeTruthy();

    shouldFailNext = false;
    fireEvent.click(getByRole('button', { name: /Install & Continue/i }));
    await waitFor(() => {
      expect(getByRole('status').textContent).toBe('Ready');
    });
    expect(installed).toEqual([{ toolId: 'playwright-core', blockId: 'block-jit-1' }]);
    expect(queryByRole('button', { name: /Install & Continue/i })).toBeNull();

    // Alias `'jit_install'` resolves the same registered `<JitInstallCard />`.
    expect(registry.resolve('jit_install')?.kind).toBe('jit_install');
    const aliasRender = render(() => (
      <InlineBlockHost id="block-jit-2" kind="jit_install" payload={payload} registry={registry} />
    ));
    expect(aliasRender.getByText('Playwright Core')).toBeTruthy();

    unreg();
  });
});
