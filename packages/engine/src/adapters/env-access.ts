/**
 * Single seam for reading environment variables inside engine adapter code (R7, Invariant I5).
 * Tests mock this module with `mock.module` to verify the fake harness makes zero env reads.
 */
export function readEnv(name: string): string | undefined {
  return process.env[name];
}

const CURRENT_ENV_PREFIX = 'USAGII_';
const LEGACY_ENV_PREFIX = 'URAURA_';

/**
 * @primitive legacyEnvName
 * @invariants Pure: maps a `USAGII_*` variable name to its pre-rename `URAURA_*` equivalent (prefix
 * swap only, case-sensitive); returns `null` for any other name. Never reads the environment.
 * @consumers `readEnvWithLegacy`, `packages/engine/test/env-access.test.ts`
 */
export function legacyEnvName(name: string): string | null {
  return name.startsWith(CURRENT_ENV_PREFIX)
    ? `${LEGACY_ENV_PREFIX}${name.slice(CURRENT_ENV_PREFIX.length)}`
    : null;
}

/**
 * @primitive readEnvWithLegacy
 * @invariants Reads `name`; when it is unset (`undefined`) and `name` starts with `USAGII_`, falls
 * back to the `URAURA_` equivalent. The new name always wins when set. Non-`USAGII_` names read as-is.
 * @consumers `main.ts` (`USAGII_PIPE_NAME`, `USAGII_LOCK_NAME`, `USAGII_SUBAGENTS`),
 * `runMcpSpawnBridge` (`USAGII_SUBAGENT_*`), `packages/engine/test/env-access.test.ts`
 */
export function readEnvWithLegacy(
  name: string,
  read: (name: string) => string | undefined = readEnv,
): string | undefined {
  const value = read(name);
  if (value !== undefined) return value;
  const legacy = legacyEnvName(name);
  return legacy ? read(legacy) : undefined;
}
