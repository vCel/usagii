import { isSubagentProfileEnabled, type SubagentOrchestrationSettings } from '@usagii/shared';
import type { AcpMcpServerEntry } from '../context/mcp-gate';
import {
  type BridgeToolName,
  buildSpawnBridgeMcpEntry,
  GENUI_BRIDGE_MCP_TOOL_NAMES,
  type GenUiBridgeToolName,
} from './mcp-spawn-bridge';

/** Dev-only force-on env var for the subagent spawn bridge (`USAGII_SUBAGENTS=1`). */
export const SUBAGENTS_ENV_OVERRIDE_VAR = 'USAGII_SUBAGENTS';
/** Pre-rename spelling of {@link SUBAGENTS_ENV_OVERRIDE_VAR}; read only when the new name is unset. */
export const LEGACY_SUBAGENTS_ENV_OVERRIDE_VAR = 'URAURA_SUBAGENTS';

/**
 * True when the `USAGII_SUBAGENTS=1` dev override is set (read silently; never surfaced in UI).
 * Falls back to the legacy `URAURA_SUBAGENTS` when the new name is unset.
 */
export function readSubagentsEnvOverride(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return (env[SUBAGENTS_ENV_OVERRIDE_VAR] ?? env[LEGACY_SUBAGENTS_ENV_OVERRIDE_VAR]) === '1';
}

/**
 * @primitive resolveSubagentsEnabled
 * @invariants `USAGII_SUBAGENTS === '1' || (settings.enableSubagents && <some profile enabled>)`.
 * Missing settings (a failed read) count as disabled unless the dev override is on. When `profiles`
 * is given and every profile is switched off (`isSubagentProfileEnabled` false for all), subagents
 * count as off so the turn is offered no `spawn_subagent` tool that could only be refused.
 * @consumers `DurableChatService.resolveSubagentGate`, `packages/engine/test/subagents.test.ts`
 */
export function resolveSubagentsEnabled(
  settings:
    | (Pick<SubagentOrchestrationSettings, 'enableSubagents'> &
        Partial<Pick<SubagentOrchestrationSettings, 'profiles'>>)
    | null
    | undefined,
  envOverride: boolean,
): boolean {
  if (envOverride) return true;
  if (settings?.enableSubagents !== true) return false;
  return settings.profiles === undefined || settings.profiles.some(isSubagentProfileEnabled);
}

/**
 * @primitive isTurnBridgeAvailable
 * @invariants Pure: the `usagii-subagents` MCP bridge can be injected only when the engine pipe
 * exists and the turn is not a WSL `distro` turn (the bridge talks to a Windows named pipe).
 * GenUI tier routing uses the same predicate, so a turn that cannot get the bridge degrades
 * `guided-tools` to `frontier-spec` (`acp_guided_tools_unbridged`).
 * @consumers `buildTurnMcpServersWithSubagentBridge`, `DurableChatService` GenUI tier routing
 */
export function isTurnBridgeAvailable(input: {
  readonly pipeName: string | undefined;
  readonly distro: string | undefined;
}): boolean {
  return Boolean(input.pipeName) && !input.distro;
}

/**
 * @primitive buildTurnMcpServersWithSubagentBridge
 * @invariants The ONLY place a parent turn's MCP list gains the `usagii-subagents` bridge.
 * Injected when subagents are enabled (`enabled`) OR GenUI MCP tools are wanted for this turn
 * (`genUiTools`, from `resolveTurnGenUiRouting`: all three on a bridged `guided-tools` turn, only
 * `render_diagram` when the harness MCP timeout is too short for blocking calls);
 * otherwise, or with no engine pipe, or on a WSL `distro` turn, returns `base` unchanged and mints
 * no token. The entry's tool set is exactly `spawn_subagent` (only when `enabled`) plus the three
 * requested GenUI tools: zero schema tokens for a disabled family. Returns the
 * minted token and the listed tool names so the engine scopes the token session to the same set.
 * @consumers `DurableChatService` ACP turn launch, `packages/engine/test/subagents.test.ts`,
 * `packages/engine/test/genui-harness-bridge.test.ts`
 */
export function buildTurnMcpServersWithSubagentBridge(input: {
  readonly enabled: boolean;
  /** GenUI tools wanted on the bridge this turn (from `resolveTurnGenUiRouting`); empty = none. */
  readonly genUiTools?: readonly GenUiBridgeToolName[];
  readonly pipeName: string | undefined;
  readonly distro: string | undefined;
  readonly base: readonly AcpMcpServerEntry[];
  readonly maxParallel: number;
  readonly mintToken: () => string;
}): {
  readonly servers: readonly AcpMcpServerEntry[];
  readonly token?: string;
  readonly tools?: readonly BridgeToolName[];
} {
  const wantedGenUi = new Set<string>(input.genUiTools ?? []);
  const genUiTools = GENUI_BRIDGE_MCP_TOOL_NAMES.filter((name) => wantedGenUi.has(name));
  if ((!input.enabled && genUiTools.length === 0) || !isTurnBridgeAvailable(input)) {
    return { servers: input.base };
  }
  const pipeName = input.pipeName as string;
  const tools: BridgeToolName[] = [
    ...(input.enabled ? (['spawn_subagent'] as const) : []),
    ...genUiTools,
  ];
  const token = input.mintToken();
  return {
    servers: [
      ...input.base,
      buildSpawnBridgeMcpEntry({
        pipeName,
        token,
        maxParallel: input.maxParallel,
        tools,
      }),
    ],
    token,
    tools,
  };
}
