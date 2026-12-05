import { AdapterConfigError, parseRouteConfig, type RouteConfig } from './config';
import type { AdapterContract } from './contract';

export type RegisteredAdapter = (config: RouteConfig) => AdapterContract;

/** Never invokes a builder when the config is invalid or mixed. */
export function createAdapter(
  rawConfig: unknown,
  registry: Readonly<Record<string, RegisteredAdapter>>,
): AdapterContract {
  const config = parseRouteConfig(rawConfig);
  const key =
    config.kind === 'officialBinary' ? config.harnessId : `${config.kind}:${config.providerId}`;
  const builder = registry[key];
  if (!builder) {
    throw new AdapterConfigError('unsupported_route', `no adapter registered for "${key}"`);
  }
  return builder(config);
}
