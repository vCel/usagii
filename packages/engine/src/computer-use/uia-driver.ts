import type { UiaActionKind, UiaActionResult, UiaNode, UiaSnapshot } from '@usagii/shared';

/**
 * @primitive UiaComputerUseDriver
 * @invariants
 * - Accessibility-first: always queries native UIA tree (`snapshot`) before falling back to screenshot/vision.
 * - Vision fallback is invoked ONLY when UIA returns zero interactive nodes or reports unsupported platform (`isUiaUnsupportedError`); other transport errors propagate.
 * - Any snapshot refresh updates the active `generation` and invalidates all previous `refId` tokens (`stale_ref`); an older snapshot never overwrites a newer one.
 * - Actions target interactive nodes only; `set_value` only on Edit/ComboBox/Slider with `<= MAX_UIA_SET_VALUE_CHARS`; `generation` is forwarded so the native side re-checks it.
 * @consumers `packages/engine/test/uia-driver.test.ts` (not yet wired into a production computer-use broker)
 */

export interface UiaPlatformTransport {
  snapshot(windowId?: string): Promise<UiaSnapshot>;
  /**
   * `generation` is the snapshot generation the ref came from; the native side must refuse
   * (`stale_ref`) if its own active generation differs at execution time.
   */
  invoke(input: {
    readonly refId: string;
    readonly action: UiaActionKind;
    readonly value?: string;
    readonly generation: number;
  }): Promise<UiaActionResult>;
}

/** Max chars accepted for `set_value`. */
export const MAX_UIA_SET_VALUE_CHARS = 4096;

/** Control types that accept `set_value` (mirrors the native ValuePattern-capable set). */
const VALUE_CONTROL_TYPES = new Set(['Edit', 'ComboBox', 'Slider']);

/** Transport errors that mean "no UIA here" (vision fallback is legitimate); anything else surfaces. */
export function isUiaUnsupportedError(err: unknown): boolean {
  const code =
    err !== null && typeof err === 'object' && 'code' in err
      ? String((err as { code: unknown }).code)
      : '';
  const message = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  return (
    /unsupported/i.test(code) || /accessibility_platform_unsupported|uia_unsupported/i.test(message)
  );
}

export class UiaActionRejectedError extends Error {
  readonly code: 'not_interactive' | 'action_mismatch' | 'value_too_long' | 'value_required';

  constructor(code: UiaActionRejectedError['code']) {
    super(`UIA action rejected: ${code}`);
    this.name = 'UiaActionRejectedError';
    this.code = code;
  }
}

export interface VisionFallbackResult {
  readonly usedFallback: true;
  readonly reason: string;
  readonly screenshotRef?: string;
  readonly target?: { readonly x: number; readonly y: number };
}

export interface VisionFallbackHandler {
  captureAndLocate(intent: string): Promise<VisionFallbackResult>;
}

export type ObserveOrFallbackResult =
  | {
      readonly mode: 'uia';
      readonly snapshot: UiaSnapshot;
      readonly interactiveNodes: readonly UiaNode[];
    }
  | {
      readonly mode: 'vision_fallback';
      readonly snapshot?: UiaSnapshot;
      readonly fallback: VisionFallbackResult;
    };

export class StaleUiaRefError extends Error {
  readonly code = 'stale_ref' as const;

  constructor(message = 'UIA element reference is stale or unknown; take a fresh snapshot.') {
    super(message);
    this.name = 'StaleUiaRefError';
  }
}

export class UiaComputerUseDriver {
  private activeGeneration: number | null = null;
  private activeRefs = new Map<string, UiaNode>();

  constructor(
    private readonly transport: UiaPlatformTransport,
    private readonly visionFallback: VisionFallbackHandler,
  ) {}

  /**
   * Observes the target window using native UIA accessibility nodes first, falling back to
   * screenshot/vision only when zero interactive UIA nodes are available.
   */
  async observeOrFallback(input: {
    readonly windowId?: string;
    readonly intent: string;
  }): Promise<ObserveOrFallbackResult> {
    let snapshot: UiaSnapshot | undefined;
    try {
      snapshot = await this.transport.snapshot(input.windowId);
    } catch (err) {
      // Only a genuine "unsupported platform" falls back; permission errors, bad window ids and
      // bugs must not be silently masked as vision mode.
      if (!isUiaUnsupportedError(err)) throw err;
      this.activeGeneration = null;
      this.activeRefs.clear();
      const fallback = await this.visionFallback.captureAndLocate(input.intent);
      return { mode: 'vision_fallback', fallback };
    }

    // Racing observes: never let an older snapshot overwrite a newer generation.
    if (this.activeGeneration !== null && snapshot.generation < this.activeGeneration) {
      throw new StaleUiaRefError(
        `Snapshot generation ${String(snapshot.generation)} superseded by ${String(this.activeGeneration)}.`,
      );
    }
    this.activeGeneration = snapshot.generation;
    this.activeRefs = new Map(snapshot.nodes.map((node) => [node.refId, node]));

    const interactiveNodes = snapshot.nodes.filter((node) => node.interactive);
    if (interactiveNodes.length > 0) {
      return {
        mode: 'uia',
        snapshot,
        interactiveNodes,
      };
    }

    const fallback = await this.visionFallback.captureAndLocate(input.intent);
    return {
      mode: 'vision_fallback',
      snapshot,
      fallback,
    };
  }

  /**
   * Executes a UIA accessibility action against a ref from the latest snapshot generation.
   * Throws `StaleUiaRefError` if `generation` or `refId` does not match the active snapshot.
   */
  async actOnElement(input: {
    readonly generation: number;
    readonly refId: string;
    readonly action: UiaActionKind;
    readonly value?: string;
  }): Promise<UiaActionResult> {
    if (this.activeGeneration === null || input.generation !== this.activeGeneration) {
      throw new StaleUiaRefError(
        `Snapshot generation ${String(input.generation)} is stale (active: ${String(this.activeGeneration)}).`,
      );
    }
    const node = this.activeRefs.get(input.refId);
    if (!node) {
      throw new StaleUiaRefError(
        `Unknown UIA refId "${input.refId}" in generation ${String(input.generation)}.`,
      );
    }
    if (!node.interactive) {
      throw new UiaActionRejectedError('not_interactive');
    }
    if (input.action === 'set_value') {
      if (input.value === undefined) throw new UiaActionRejectedError('value_required');
      if (!VALUE_CONTROL_TYPES.has(node.controlType)) {
        throw new UiaActionRejectedError('action_mismatch');
      }
      if (input.value.length > MAX_UIA_SET_VALUE_CHARS) {
        throw new UiaActionRejectedError('value_too_long');
      }
    }
    return this.transport.invoke({
      refId: input.refId,
      action: input.action,
      generation: input.generation,
      ...(input.action === 'set_value' && input.value !== undefined ? { value: input.value } : {}),
    });
  }
}
