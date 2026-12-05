import { z } from 'zod';

/** Thrown when a route config violates the disjoint auth-route boundary (R7). */
export class AdapterConfigError extends Error {
  readonly code: 'invalid_route' | 'mixed_route' | 'unsupported_route';

  constructor(code: 'invalid_route' | 'mixed_route' | 'unsupported_route', message: string) {
    super(message);
    this.name = 'AdapterConfigError';
    this.code = code;
  }
}

const officialBinarySchema = z
  .object({
    kind: z.literal('officialBinary'),
    harnessId: z.string().min(1),
    binaryPath: z.string().min(1),
    loginOwner: z.literal('vendor-cli'),
  })
  .strict();

const directKeySchema = z
  .object({
    kind: z.literal('directKey'),
    providerId: z.string().min(1),
    endpoint: z.string().url(),
    modelId: z.string().min(1),
    vaultRef: z.string().min(1),
  })
  .strict();

const localRouteSchema = z
  .object({
    kind: z.literal('local'),
    providerId: z.string().min(1),
    endpoint: z.string().url(),
    modelId: z.string().min(1),
  })
  .strict();

const routeConfigSchema = z.discriminatedUnion('kind', [
  officialBinarySchema,
  directKeySchema,
  localRouteSchema,
]);

export type OfficialBinaryRouteConfig = z.infer<typeof officialBinarySchema>;
export type DirectKeyRouteConfig = z.infer<typeof directKeySchema>;
export type LocalRouteConfig = z.infer<typeof localRouteSchema>;
export type RouteConfig = z.infer<typeof routeConfigSchema>;

const FORBIDDEN_MIXED_KEYS = new Set([
  'apiKey',
  'secret',
  'token',
  'cookie',
  'authorization',
  'headers',
]);

/** Enforces disjoint auth routes without raw secrets or custom header passthrough. */
export function parseRouteConfig(input: unknown): RouteConfig {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new AdapterConfigError('invalid_route', 'route config must be an object');
  }
  for (const key of Object.keys(input)) {
    if (FORBIDDEN_MIXED_KEYS.has(key)) {
      throw new AdapterConfigError('mixed_route', `forbidden field "${key}" in route config`);
    }
  }
  const result = routeConfigSchema.safeParse(input);
  if (!result.success) {
    const hasUnrecognized = result.error.issues.some((i) => i.code === 'unrecognized_keys');
    throw new AdapterConfigError(
      hasUnrecognized ? 'mixed_route' : 'invalid_route',
      hasUnrecognized
        ? 'route config mixes fields from another auth route'
        : 'invalid route config',
    );
  }
  return result.data;
}
