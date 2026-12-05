import { describe, expect, test } from 'bun:test';
import type { UiaSnapshot } from '@usagii/shared';
import {
  StaleUiaRefError,
  UiaComputerUseDriver,
  type UiaPlatformTransport,
  type VisionFallbackHandler,
} from '../src/computer-use/uia-driver';

describe('UiaComputerUseDriver accessibility-first & vision fallback', () => {
  test('uses UIA accessibility tree first and skips vision fallback when interactive nodes exist', async () => {
    let visionCalls = 0;
    const snapshot: UiaSnapshot = {
      generation: 1,
      windowTitle: 'Settings',
      windowId: '0x1234',
      truncated: false,
      nodes: [
        {
          refId: 'uia-0',
          name: 'Settings',
          controlType: 'Element',
          depth: 0,
          interactive: false,
          bounds: { x: 0, y: 0, width: 1, height: 1 },
        },
        {
          refId: 'uia-1',
          name: 'Save',
          controlType: 'Button',
          automationId: 'save-btn',
          depth: 1,
          interactive: true,
          bounds: { x: 0.8, y: 0.9, width: 0.1, height: 0.05 },
        },
      ],
    };

    const transport: UiaPlatformTransport = {
      snapshot: async () => snapshot,
      invoke: async (input) => ({
        ok: true,
        route: 'accessibility',
        refId: input.refId,
        detail: input.action,
      }),
    };
    const vision: VisionFallbackHandler = {
      captureAndLocate: async () => {
        visionCalls += 1;
        return { usedFallback: true, reason: 'no_uia_nodes' };
      },
    };

    const driver = new UiaComputerUseDriver(transport, vision);
    const obs = await driver.observeOrFallback({ intent: 'Click Save' });
    expect(obs.mode).toBe('uia');
    if (obs.mode === 'uia') {
      expect(obs.interactiveNodes.map((n) => n.refId)).toEqual(['uia-1']);
    }
    expect(visionCalls).toBe(0);

    const acted = await driver.actOnElement({
      generation: 1,
      refId: 'uia-1',
      action: 'invoke',
    });
    expect(acted).toEqual({
      ok: true,
      route: 'accessibility',
      refId: 'uia-1',
      detail: 'invoke',
    });

    await expect(
      driver.actOnElement({ generation: 99, refId: 'uia-1', action: 'invoke' }),
    ).rejects.toBeInstanceOf(StaleUiaRefError);
  });

  test('falls back to screenshot/vision only when UIA returns zero interactive nodes', async () => {
    let visionCalls = 0;
    const emptySnapshot: UiaSnapshot = {
      generation: 2,
      windowTitle: 'Canvas App',
      windowId: '0x5678',
      truncated: false,
      nodes: [
        {
          refId: 'uia-0',
          name: 'Canvas',
          controlType: 'Element',
          depth: 0,
          interactive: false,
          bounds: { x: 0, y: 0, width: 1, height: 1 },
        },
      ],
    };

    const driver = new UiaComputerUseDriver(
      {
        snapshot: async () => emptySnapshot,
        invoke: async () => ({ ok: false, route: 'accessibility' }),
      },
      {
        captureAndLocate: async (intent) => {
          visionCalls += 1;
          return {
            usedFallback: true,
            reason: `vision:${intent}`,
            target: { x: 0.5, y: 0.5 },
          };
        },
      },
    );

    const obs = await driver.observeOrFallback({ intent: 'Click canvas button' });
    expect(visionCalls).toBe(1);
    expect(obs.mode).toBe('vision_fallback');
    if (obs.mode === 'vision_fallback') {
      expect(obs.fallback.reason).toBe('vision:Click canvas button');
    }
  });

  const node = (refId: string, controlType: string, interactive: boolean) => ({
    refId,
    name: refId,
    controlType,
    depth: 1,
    interactive,
    bounds: { x: 0, y: 0, width: 0.1, height: 0.1 },
  });

  test('only unsupported-platform errors fall back; other transport errors surface', async () => {
    let visionCalls = 0;
    const vision: VisionFallbackHandler = {
      captureAndLocate: async () => {
        visionCalls += 1;
        return { usedFallback: true, reason: 'x' };
      },
    };
    const unsupported = new UiaComputerUseDriver(
      {
        snapshot: async () => {
          throw new Error('accessibility_platform_unsupported_on_os');
        },
        invoke: async () => ({ ok: false, route: 'accessibility' }),
      },
      vision,
    );
    expect((await unsupported.observeOrFallback({ intent: 'i' })).mode).toBe('vision_fallback');

    const broken = new UiaComputerUseDriver(
      {
        snapshot: async () => {
          throw new Error('invalid_window_id: 42 is not a visible window');
        },
        invoke: async () => ({ ok: false, route: 'accessibility' }),
      },
      vision,
    );
    await expect(broken.observeOrFallback({ intent: 'i' })).rejects.toThrow('invalid_window_id');
    expect(visionCalls).toBe(1);
  });

  test('rejects non-interactive refs, set_value on non-editable/oversized values, forwards generation', async () => {
    const invoked: Array<Record<string, unknown>> = [];
    const snapshot: UiaSnapshot = {
      generation: 7,
      windowTitle: 'W',
      windowId: '0x1',
      truncated: false,
      nodes: [
        node('root', 'Element', false),
        node('btn', 'Button', true),
        node('edit', 'Edit', true),
      ],
    };
    const driver = new UiaComputerUseDriver(
      {
        snapshot: async () => snapshot,
        invoke: async (input) => {
          invoked.push({ ...input });
          return { ok: true, route: 'accessibility', refId: input.refId };
        },
      },
      { captureAndLocate: async () => ({ usedFallback: true, reason: 'x' }) },
    );
    await driver.observeOrFallback({ intent: 'i' });

    await expect(
      driver.actOnElement({ generation: 7, refId: 'root', action: 'invoke' }),
    ).rejects.toThrow('not_interactive');
    await expect(
      driver.actOnElement({ generation: 7, refId: 'btn', action: 'set_value', value: 'x' }),
    ).rejects.toThrow('action_mismatch');
    await expect(
      driver.actOnElement({
        generation: 7,
        refId: 'edit',
        action: 'set_value',
        value: 'x'.repeat(5000),
      }),
    ).rejects.toThrow('value_too_long');
    await driver.actOnElement({ generation: 7, refId: 'edit', action: 'set_value', value: 'hi' });
    expect(invoked).toEqual([{ refId: 'edit', action: 'set_value', value: 'hi', generation: 7 }]);
  });

  test('an older racing snapshot never overwrites a newer generation', async () => {
    let gen = 10;
    const driver = new UiaComputerUseDriver(
      {
        snapshot: async () => ({
          generation: gen,
          windowTitle: 'W',
          windowId: '0x1',
          truncated: false,
          nodes: [node('btn', 'Button', true)],
        }),
        invoke: async () => ({ ok: true, route: 'accessibility' }),
      },
      { captureAndLocate: async () => ({ usedFallback: true, reason: 'x' }) },
    );
    await driver.observeOrFallback({ intent: 'i' });
    gen = 9;
    await expect(driver.observeOrFallback({ intent: 'i' })).rejects.toBeInstanceOf(
      StaleUiaRefError,
    );
    await driver.actOnElement({ generation: 10, refId: 'btn', action: 'invoke' });
  });
});
