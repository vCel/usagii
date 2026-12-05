import type { ModelRouteRecord } from '@usagii/shared';

export type FallbackFailureKind =
  | 'rate_limited'
  | 'transient_outage'
  | 'model_unavailable'
  | 'permission_denied'
  | 'cancelled'
  | 'budget_exhausted'
  | 'unresolved_side_effect';

export interface FallbackCandidate {
  readonly route: ModelRouteRecord;
  readonly billingClass: 'subscription' | 'direct_api' | 'local';
  readonly accountAlias: string;
  readonly providerEnabled: boolean;
  readonly providerAvailable: boolean;
}

export interface EvaluateFallbackInput {
  readonly failureKind: FallbackFailureKind;
  readonly current: FallbackCandidate;
  readonly orderedFallbacks: readonly FallbackCandidate[];
  readonly requiresImages?: boolean;
  readonly requiresTools?: boolean;
  readonly requiredContextTokens?: number;
  readonly preauthorizedEdges?: ReadonlySet<string>;
}

export interface FallbackDecision {
  readonly allowed: boolean;
  readonly nextRouteKey: string | null;
  readonly skipped: ReadonlyArray<{ readonly routeId: string; readonly reason: string }>;
  readonly blockerReason: string | null;
}

const RETRYABLE_FAILURES = new Set<FallbackFailureKind>([
  'rate_limited',
  'transient_outage',
  'model_unavailable',
]);

export function makeFallbackEdgeKey(fromRouteId: string, toRouteId: string): string {
  return `${fromRouteId}->${toRouteId}`;
}

/**
 * Evaluates ordered per-agent fallbacks with strict billing/egress boundary gating and
 * refusal around permission denials, cancellations, exhausted budgets, or unresolved effects.
 */
export function evaluateFallbackTransition(input: EvaluateFallbackInput): FallbackDecision {
  if (!RETRYABLE_FAILURES.has(input.failureKind)) {
    return {
      allowed: false,
      nextRouteKey: null,
      skipped: [],
      blockerReason: input.failureKind,
    };
  }

  const skipped: Array<{ routeId: string; reason: string }> = [];
  for (const candidate of input.orderedFallbacks) {
    const r = candidate.route;
    if (!candidate.providerEnabled || !candidate.providerAvailable || r.hidden || r.retired) {
      skipped.push({ routeId: r.routeId, reason: 'route_disabled_or_unavailable' });
      continue;
    }
    if (input.requiresImages && r.capabilities.images !== 'supported') {
      skipped.push({ routeId: r.routeId, reason: 'incompatible_images' });
      continue;
    }
    if (input.requiresTools && r.capabilities.tools === 'unsupported') {
      skipped.push({ routeId: r.routeId, reason: 'incompatible_tools' });
      continue;
    }
    if (
      input.requiredContextTokens &&
      r.contextWindow !== null &&
      r.contextWindow < input.requiredContextTokens
    ) {
      skipped.push({ routeId: r.routeId, reason: 'insufficient_context_window' });
      continue;
    }

    const crossesBoundary =
      candidate.billingClass !== input.current.billingClass ||
      r.providerId !== input.current.route.providerId ||
      candidate.accountAlias !== input.current.accountAlias;
    if (crossesBoundary) {
      const edge = makeFallbackEdgeKey(input.current.route.routeId, r.routeId);
      if (!input.preauthorizedEdges?.has(edge)) {
        skipped.push({ routeId: r.routeId, reason: 'billing_or_egress_consent_required' });
        continue;
      }
    }

    return {
      allowed: true,
      nextRouteKey: r.routeId,
      skipped,
      blockerReason: null,
    };
  }

  return {
    allowed: false,
    nextRouteKey: null,
    skipped,
    blockerReason: skipped.some((s) => s.reason === 'billing_or_egress_consent_required')
      ? 'consent_required'
      : 'no_eligible_fallback',
  };
}
