import { resolve } from 'node:path';
import type { McpServerRecord } from '@usagii/shared';

function normalizeBoundaryPath(raw: string): string {
  const normalized = raw.replaceAll('/', '\\');
  const resolved = resolve(normalized);
  return resolved.toLowerCase();
}

export function isPathWithinAllowedRoots(
  targetPath: string,
  allowedRoots: readonly string[],
): boolean {
  if (allowedRoots.length === 0) return false;
  const normalizedTarget = normalizeBoundaryPath(targetPath);
  for (const root of allowedRoots) {
    const normalizedRoot = normalizeBoundaryPath(root);
    const trimmedRoot =
      normalizedRoot.endsWith('\\') && normalizedRoot.length > 3
        ? normalizedRoot.slice(0, -1)
        : normalizedRoot;
    if (normalizedTarget === trimmedRoot || normalizedTarget.startsWith(`${trimmedRoot}\\`)) {
      return true;
    }
  }
  return false;
}

/**
 * Builds an isolated stdio child environment containing ONLY explicitly allowlisted host variables
 * plus optional one-use vault variables. Ambient host credentials are never inherited.
 */
export function buildMinimalStdioEnv(
  server: Pick<McpServerRecord, 'allowedEnvVars'>,
  hostEnv: Readonly<Record<string, string | undefined>>,
  vaultEnv: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of server.allowedEnvVars) {
    const val = hostEnv[key];
    if (val !== undefined) {
      out[key] = val;
    }
  }
  for (const [k, v] of Object.entries(vaultEnv)) {
    out[k] = v;
  }
  return out;
}
