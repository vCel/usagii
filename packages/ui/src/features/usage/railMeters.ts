import { resolveVisibleUsageMeters, type UsageRailSettings } from '@usagii/shared';
import type { ProviderUsageMeterEntry, UsageMeterRegistration } from '../../registries';

/**
 * Meters the activity rail shows: registered sources in the user's order, minus hidden ones and minus
 * sources whose `meter()` is `null` ("no data yet"). Returns nothing until preferences are loaded, so a
 * meter the user hid never flashes in on startup. Never fabricates values.
 */
export function resolveRailUsageMeters(
  registrations: readonly UsageMeterRegistration[],
  settings: Pick<UsageRailSettings, 'order' | 'hidden'>,
  hydrated: boolean,
): readonly ProviderUsageMeterEntry[] {
  if (!hydrated) return [];
  const out: ProviderUsageMeterEntry[] = [];
  for (const registration of resolveVisibleUsageMeters(registrations, settings)) {
    const meter = registration.meter();
    if (meter) out.push({ ...meter, id: registration.id });
  }
  return out;
}
