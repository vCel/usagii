/** Parsed engine startup flags. */
export interface EngineCliArgs {
  readonly pipeName: string | undefined;
  readonly lockName: string | undefined;
  readonly profileDb?: string | undefined;
  readonly version: boolean;
  /** Runs the local stdio MCP bridge for `spawn_subagent` without acquiring the engine lock (R7). */
  readonly mcpSpawnBridge?: boolean;
}

/** Parses CLI flags for the Usagii per-user engine binary. */
export function parseEngineArgs(argv: readonly string[]): EngineCliArgs {
  let pipeName: string | undefined;
  let lockName: string | undefined;
  let profileDb: string | undefined;
  let version = false;
  let mcpSpawnBridge = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--version') {
      version = true;
    } else if (arg === '--mcp-spawn-bridge') {
      mcpSpawnBridge = true;
    } else if (arg === '--pipe') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('--pipe requires a pipe name');
      }
      pipeName = next;
      i++;
    } else if (arg === '--lock') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('--lock requires a lock name');
      }
      lockName = next;
      i++;
    } else if (arg === '--profile-db') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('--profile-db requires a database path');
      }
      profileDb = next;
      i++;
    }
  }

  return {
    pipeName,
    lockName,
    ...(profileDb === undefined ? {} : { profileDb }),
    version,
    ...(mcpSpawnBridge ? { mcpSpawnBridge: true } : {}),
  };
}
