import { z } from 'zod';

/**
 * @primitive AuthRoute (`OfficialBinaryRoute` | `DirectApiKeyRoute`)
 * @invariants
 * - Disjoint discriminated union enforced at adapter construction.
 * - Consumer subscriptions (`OfficialBinaryRoute`) only run official CLI binaries; never scrapes or proxies vendor OAuth tokens.
 * - `DirectApiKeyRoute` references an opaque credential handle ID and never stores raw API keys.
 * @consumers AcpAdapter, DirectApiAdapter, PiRpcAdapter
 */

export const officialBinaryRouteSchema = z.strictObject({
  kind: z.literal('official_binary'),
  harnessId: z.string().min(1).max(64),
  binaryPath: z.string().min(1).max(1024),
  subscriptionTier: z.string().min(1).max(64).optional(),
});

export type OfficialBinaryRoute = z.infer<typeof officialBinaryRouteSchema>;

export const directApiKeyRouteSchema = z.strictObject({
  kind: z.literal('direct_api_key'),
  providerId: z.string().min(1).max(64),
  credentialHandleId: z.string().min(1).max(128),
  baseUrl: z.url().max(512).optional(),
});

export type DirectApiKeyRoute = z.infer<typeof directApiKeyRouteSchema>;

export const authRouteSchema = z.discriminatedUnion('kind', [
  officialBinaryRouteSchema,
  directApiKeyRouteSchema,
]);

export type AuthRoute = z.infer<typeof authRouteSchema>;

/** Type guard for official CLI binary consumer subscription routes. */
export function isOfficialBinaryRoute(route: AuthRoute): route is OfficialBinaryRoute {
  return route.kind === 'official_binary';
}

/** Type guard for direct API key credential-handle routes. */
export function isDirectApiKeyRoute(route: AuthRoute): route is DirectApiKeyRoute {
  return route.kind === 'direct_api_key';
}
