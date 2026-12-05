import type { NormalizedUsage } from '@usagii/shared';

export interface ProviderUsageInput {
  readonly billingClass: 'subscription' | 'direct_api' | 'local';
  readonly accountingMode: 'inclusive_prompt' | 'exclusive_input' | 'unknown';
  readonly inputCount: number | null;
  readonly cacheReadCount?: number | null;
  readonly cacheWriteCount?: number | null;
  readonly outputCount: number | null;
  readonly queueMs?: number | null;
  readonly ttftMs?: number | null;
  readonly activeGenMs?: number | null;
  readonly inputRatePerMillionUsd?: number | null;
  readonly outputRatePerMillionUsd?: number | null;
  readonly cacheReadRatePerMillionUsd?: number | null;
  readonly pricingVersion?: string | null;
  readonly provenance?: 'reported' | 'estimated' | 'unavailable';
}

function validNonNegInt(n: number | null | undefined): number | null {
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : null;
}

function validNonNegNumber(n: number | null | undefined): number | null {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * Normalizes provider token accounting (inclusive OpenAI/OpenRouter vs exclusive Anthropic)
 * without ever turning missing data into zero or conflating subscription usage with API spend.
 */
export function normalizeProviderUsage(input: ProviderUsageInput): NormalizedUsage {
  const rawInput = validNonNegInt(input.inputCount);
  const cacheRead = validNonNegInt(input.cacheReadCount);
  const cacheWrite = validNonNegInt(input.cacheWriteCount);
  const output = validNonNegInt(input.outputCount);
  const queueMs = validNonNegNumber(input.queueMs);
  const ttftMs = validNonNegNumber(input.ttftMs);
  const activeGenMs = validNonNegNumber(input.activeGenMs);

  let uncachedInputCount: number | null = null;
  let totalInputCount: number | null = null;

  if (rawInput !== null) {
    if (input.accountingMode === 'inclusive_prompt') {
      totalInputCount = rawInput;
      uncachedInputCount = cacheRead !== null ? Math.max(0, rawInput - cacheRead) : rawInput;
    } else if (input.accountingMode === 'exclusive_input') {
      uncachedInputCount = rawInput;
      totalInputCount = rawInput + (cacheRead ?? 0) + (cacheWrite ?? 0);
    } else {
      uncachedInputCount = rawInput;
      totalInputCount = rawInput + (cacheRead ?? 0) + (cacheWrite ?? 0);
    }
  }

  const liveTps =
    output !== null && activeGenMs !== null && activeGenMs > 0
      ? Number((output / (activeGenMs / 1000)).toFixed(2))
      : null;

  const tpsProvenance: NormalizedUsage['tpsProvenance'] =
    liveTps === null ? 'unavailable' : (input.provenance ?? 'reported');

  let estimatedApiCostUsd: number | null = null;
  let pricingVersion: string | null = null;
  if (
    input.billingClass === 'direct_api' &&
    uncachedInputCount !== null &&
    output !== null &&
    validNonNegNumber(input.inputRatePerMillionUsd) !== null &&
    validNonNegNumber(input.outputRatePerMillionUsd) !== null
  ) {
    const inRate = input.inputRatePerMillionUsd as number;
    const outRate = input.outputRatePerMillionUsd as number;
    const cacheRate = validNonNegNumber(input.cacheReadRatePerMillionUsd) ?? inRate;
    const rawUsd =
      (uncachedInputCount * inRate + (cacheRead ?? 0) * cacheRate + output * outRate) / 1_000_000;
    estimatedApiCostUsd = Number(rawUsd.toFixed(6));
    pricingVersion = input.pricingVersion ?? 'v1';
  }

  return {
    billingClass: input.billingClass,
    uncachedInputCount,
    cacheReadCount: cacheRead,
    cacheWriteCount: cacheWrite,
    outputCount: output,
    totalInputCount,
    queueMs,
    ttftMs,
    activeGenMs,
    liveTps,
    tpsProvenance,
    estimatedApiCostUsd,
    pricingVersion,
  };
}
