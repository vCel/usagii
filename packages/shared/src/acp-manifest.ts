import { z } from 'zod';
import {
  harnessCliArgsSchema,
  harnessModelSchema,
  harnessSessionConfigSchema,
} from './model-controls';

const HARNESS_ID_RE = /^[a-z0-9][a-z0-9._-]{0,47}$/;
const CUSTOM_HARNESS_ID_RE = /^custom:[a-z0-9][a-z0-9._-]{0,47}$/;
const ENV_NAME_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
const SECRET_ENV_NAME_RE = /(?:key|token|secret|pass|auth|cookie|cred|bearer|session|priv)/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const harnessBlockerCodeSchema = z.enum([
  'binary_not_found',
  'version_unsupported',
  'uncertified_build',
  'auth_required',
  'route_undocumented',
  'custom_invalid',
]);
export type HarnessBlockerCode = z.infer<typeof harnessBlockerCodeSchema>;

export const harnessCapabilitiesSchema = z.strictObject({
  observableTurnEnd: z.boolean(),
  toolIntents: z.boolean(),
  enforceableReadOnly: z.boolean(),
  modelSelection: z.boolean(),
  systemPrefixControl: z.boolean(),
  sessionLoad: z.boolean(),
  images: z.boolean(),
  usage: z.boolean(),
  nativeApprovals: z.boolean(),
  /**
   * Whether the harness loads session `mcpServers` (ACP `session/new` / `session/load` /
   * `session/resume`) and exposes their tools to the model. Absent = `true` (every ACP harness
   * accepts session MCP servers); set `false` only for a harness known to ignore them, so GenUI
   * `guided-tools` turns degrade to `frontier-spec` instead of advertising unreachable tools.
   */
  mcpTools: z.boolean().optional(),
  /**
   * The harness's default MCP tool-call timeout in ms, when known to be short (ACP `mcpServers`
   * cannot set a per-server timeout). Absent = long/unknown (Claude Code resets on progress,
   * OpenCode 12 h, Gemini 10 min). Below {@link MIN_BLOCKING_MCP_TOOL_TIMEOUT_MS} the blocking
   * GenUI MCP tools (`ask_user_choice`, `request_user_form`) are not offered; `render_diagram`
   * still is. Native questions on those harnesses still arrive as form elicitations.
   */
  mcpToolTimeoutMs: z.int().positive().max(86_400_000).optional(),
});
export type HarnessCapabilities = z.infer<typeof harnessCapabilitiesSchema>;

/**
 * @primitive harnessSupportsMcpTools
 * @invariants Pure: `capabilities.mcpTools !== false` (absent defaults to `true` for ACP harnesses).
 * @consumers `DurableChatService` GenUI tier routing, `packages/engine/test/genui-harness-bridge.test.ts`
 */
export function harnessSupportsMcpTools(manifest: {
  readonly capabilities: Pick<HarnessCapabilities, 'mcpTools'>;
}): boolean {
  return manifest.capabilities.mcpTools !== false;
}

/** Minimum harness MCP tool timeout (10 min) for offering blocking GenUI MCP tools. */
export const MIN_BLOCKING_MCP_TOOL_TIMEOUT_MS = 600_000;

/**
 * @primitive harnessAllowsBlockingMcpTools
 * @invariants Pure: `harnessSupportsMcpTools(manifest)` and `mcpToolTimeoutMs` absent or
 * `>= MIN_BLOCKING_MCP_TOOL_TIMEOUT_MS`. False => `ask_user_choice` / `request_user_form` are not
 * offered over MCP (guided-tools degrades to `frontier-spec`); `render_diagram` may still be.
 * @consumers `DurableChatService` GenUI tier routing, `packages/engine/test/genui-harness-bridge.test.ts`
 */
export function harnessAllowsBlockingMcpTools(manifest: {
  readonly capabilities: Pick<HarnessCapabilities, 'mcpTools' | 'mcpToolTimeoutMs'>;
}): boolean {
  const timeout = manifest.capabilities.mcpToolTimeoutMs;
  return (
    harnessSupportsMcpTools(manifest) &&
    (timeout === undefined || timeout >= MIN_BLOCKING_MCP_TOOL_TIMEOUT_MS)
  );
}

export const harnessCertificationSchema = z
  .strictObject({
    state: z.enum(['available', 'unavailable']),
    blocker: harnessBlockerCodeSchema.nullable(),
    verifiedVersion: z.string().min(1).max(64).nullable(),
    capabilityTestDate: z.string().regex(DATE_RE).nullable(),
  })
  .refine(
    (c) =>
      c.state === 'available'
        ? c.blocker === null && c.verifiedVersion !== null && c.capabilityTestDate !== null
        : c.blocker !== null,
    {
      message: 'available harnesses require verifiedVersion, capabilityTestDate, and null blocker',
    },
  );
export type HarnessCertification = z.infer<typeof harnessCertificationSchema>;

export const envAllowlistEntrySchema = z
  .string()
  .regex(ENV_NAME_RE)
  .refine((name) => !SECRET_ENV_NAME_RE.test(name), {
    message: 'env allowlist must never forward secret or credential variables',
  });

/** Wire style an endpoint speaks; a harness declares which styles it accepts (D2/D3). */
export const providerApiStyleSchema = z.enum(['openai', 'anthropic']);
export type ProviderApiStyle = z.infer<typeof providerApiStyleSchema>;

/**
 * Declarative recipe for pointing a harness CLI at a user endpoint (D3). Applied only to the
 * launched process for a turn whose model belongs to the endpoint (D4); it is never merged into
 * `envAllowlist`, so the secret-name guard on forwarded environment stays intact. Only mappings
 * verified against the installed CLI or its official docs may be declared.
 */
const endpointStyles = z.array(providerApiStyleSchema).min(1).max(2);
export const customEndpointSchema = z.union([
  z.strictObject({
    styles: endpointStyles,
    env: z.strictObject({
      baseUrl: z.string().regex(ENV_NAME_RE).optional(),
      apiKey: z.string().regex(ENV_NAME_RE),
      model: z.string().regex(ENV_NAME_RE).optional(),
      clear: z.array(z.string().regex(ENV_NAME_RE)).max(8).optional(),
    }),
    /** Extra CLI args; `{baseUrl}` is replaced with the endpoint URL. */
    args: z
      .strictObject({
        baseUrl: z.array(z.string().min(1).max(128)).min(1).max(8).optional(),
      })
      .optional(),
    /**
     * For adapters that read their config as one JSON object from an environment variable and
     * ignore CLI config flags (codex-acp's `CODEX_CONFIG`): the launch sets `env` to
     * `{ [baseUrlKey]: <endpoint URL> }` for that process only.
     */
    configJson: z
      .strictObject({
        env: z.string().regex(ENV_NAME_RE),
        baseUrlKey: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
      })
      .optional(),
  }),
  z.strictObject({
    styles: endpointStyles,
    configContent: z.strictObject({ kind: z.literal('opencode') }),
  }),
]);
export type CustomEndpointMapping = z.infer<typeof customEndpointSchema>;

export const harnessManifestSchema = z.strictObject({
  manifestVersion: z.literal(1),
  harnessId: z.union([z.string().regex(HARNESS_ID_RE), z.string().regex(CUSTOM_HARNESS_ID_RE)]),
  displayName: z.string().min(1).max(64),
  vendorDocsUrl: z.string().url(),
  productIdentity: z.string().min(1).max(128),
  minimumVersion: z.string().min(1).max(32).nullable(),
  /**
   * How the probe reads the installed version. `cli` (default) runs `<binary> --version`.
   * `acpInitialize` sends one ACP `initialize` request and reads `agentInfo.version`, for adapters
   * with no version flag whose entrypoint always starts the ACP server (`pi-acp`).
   */
  versionProbe: z.enum(['cli', 'acpInitialize']).optional(),
  executableCandidates: z.strictObject({
    win32: z.array(z.string().min(1).max(256)).min(1).max(8),
    wsl: z.array(z.string().min(1).max(256)).min(1).max(8),
  }),
  /**
   * Args that start the ACP (or vendor dialect) server. May be empty for dedicated ACP adapter
   * binaries that take no arguments (e.g. `vibe-acp`, `amp-acp`).
   */
  acpArgs: z.array(z.string().min(1).max(128)).max(16),
  envAllowlist: z.array(envAllowlistEntrySchema).max(16),
  authOwner: z.literal('officialBinary'),
  /**
   * Set for ACP adapters that drive a vendor CLI which owns the subscription login
   * (`claude-agent-acp`, `codex-acp`). The probe certifies such a harness only when the vendor
   * CLI's own non-interactive login status reports signed in; an unknown or failed check keeps
   * it unavailable (`auth_required`) instead of granting the official-binary route on version alone.
   */
  requiresVendorLogin: z.boolean().optional(),
  capabilities: harnessCapabilitiesSchema,
  certification: harnessCertificationSchema,
  /** Declarative per-turn model/effort/read-only CLI args (Q2). Absent = ignored. */
  cliArgs: harnessCliArgsSchema.optional(),
  /**
   * Composer controls sent as ACP session config options (`session/set_config_option`) after the
   * session opens, for adapters that ignore vendor CLI flags (`claude-agent-acp`, `codex-acp`).
   */
  sessionConfig: harnessSessionConfigSchema.optional(),
  /** Built-in model catalog shown on this harness's picker tab (Q1). */
  models: z.array(harnessModelSchema).max(64).optional(),
  /** How to route this harness through a user endpoint (D3). Absent = not offered. */
  customEndpoint: customEndpointSchema.optional(),
  /**
   * One-shot headless prompt args (e.g. Antigravity `agy -p {prompt}`), used only as a read-only
   * subagent fallback when the ACP route fails to start. Must contain `{prompt}` exactly once as its
   * own token. Absent = no headless fallback.
   */
  headlessPromptArgs: z
    .array(z.string().min(1).max(128))
    .min(1)
    .max(8)
    .refine((tokens) => tokens.filter((t) => t === '{prompt}').length === 1, {
      message: 'headlessPromptArgs must contain the {prompt} token exactly once',
    })
    .optional(),
});
export type HarnessManifest = z.infer<typeof harnessManifestSchema>;

// User-entered custom harness args may carry absolute script paths; Windows command line caps at 32767.
const CUSTOM_HARNESS_ARG_MAX = 4096;

export const customAcpHarnessSchema = z.strictObject({
  harnessId: z.string().regex(CUSTOM_HARNESS_ID_RE),
  displayName: z.string().min(1).max(64),
  command: z
    .string()
    .min(1)
    .max(256)
    .refine((c) => !c.includes('\0') && !/[;&|`$<>]/.test(c), {
      message: 'custom binary path cannot contain shell metacharacters',
    }),
  /** May be empty for no-arg ACP adapter binaries, matching built-in `acpArgs`. */
  args: z.array(z.string().min(1).max(CUSTOM_HARNESS_ARG_MAX)).max(16),
  envAllowlist: z.array(envAllowlistEntrySchema).max(16),
});
export type CustomAcpHarness = z.infer<typeof customAcpHarnessSchema>;

export const approvalDecisionSchema = z.enum(['reject_once', 'allow_once', 'allow_tool_in_thread']);
export type ApprovalDecision = z.infer<typeof approvalDecisionSchema>;

export const usageProvenanceSchema = z.enum(['reported', 'estimated', 'unavailable']);
export type UsageProvenance = z.infer<typeof usageProvenanceSchema>;

export const ACP_CERTIFIABLE_HARNESS_IDS: ReadonlySet<string> = new Set([
  'gemini-cli',
  'opencode',
  'claude-code',
  'codex',
  'cursor-agent',
  'goose',
  'hermes',
  'pi',
  // Google Antigravity (`agy --acp`): first-class OfficialBinaryRoute; the probe certifies it from
  // the installed binary's version. Its login stays with the vendor CLI (no OAuth file reads).
  'antigravity',
]);

export const BUILTIN_HARNESS_MANIFESTS: readonly HarnessManifest[] = [
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'gemini-cli',
    displayName: 'Gemini CLI',
    vendorDocsUrl: 'https://github.com/google-gemini/gemini-cli',
    productIdentity: 'Google Gemini CLI Official Binary (ACP stdio)',
    minimumVersion: '0.68.0',
    executableCandidates: {
      win32: ['gemini.cmd', 'gemini.exe', 'gemini'],
      wsl: ['gemini'],
    },
    acpArgs: ['--acp', '--approval-mode', 'default'],
    envAllowlist: ['NO_BROWSER'],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: false,
      modelSelection: false,
      systemPrefixControl: false,
      sessionLoad: true,
      images: false,
      usage: true,
      nativeApprovals: true,
      // Gemini CLI default MCP tool timeout 10 min.
      mcpToolTimeoutMs: 600000,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    cliArgs: { model: ['--model', '{model}'] },
    models: [
      {
        modelId: 'gemini-2.5-pro',
        displayName: 'Gemini 2.5 Pro',
        provider: 'Google',
        contextWindow: '1M',
        default: true,
      },
      {
        modelId: 'gemini-2.5-flash',
        displayName: 'Gemini 2.5 Flash',
        provider: 'Google',
        contextWindow: '1M',
        tag: 'fast',
      },
    ],
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'opencode',
    displayName: 'OpenCode',
    vendorDocsUrl: 'https://opencode.ai/docs',
    productIdentity: 'OpenCode Official CLI (ACP stdio)',
    minimumVersion: '2.0.0',
    executableCandidates: {
      win32: ['opencode.exe', 'opencode'],
      wsl: ['opencode'],
    },
    acpArgs: ['acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: true,
      modelSelection: false,
      systemPrefixControl: false,
      sessionLoad: true,
      images: false,
      usage: true,
      nativeApprovals: true,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    // OpenCode 2.3.2 ACP verified with https://opencode.ai/docs/providers/.
    customEndpoint: {
      styles: ['openai', 'anthropic'],
      configContent: { kind: 'opencode' },
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'claude-code',
    displayName: 'Claude Code',
    vendorDocsUrl: 'https://github.com/agentclientprotocol/claude-agent-acp',
    productIdentity: 'Anthropic Claude Code Official ACP Agent (claude-agent-acp)',
    minimumVersion: '0.1.0',
    executableCandidates: {
      win32: ['claude-agent-acp.cmd', 'claude-agent-acp.exe', 'claude-agent-acp'],
      wsl: ['claude-agent-acp'],
    },
    acpArgs: [],
    envAllowlist: [],
    authOwner: 'officialBinary',
    requiresVendorLogin: true,
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: true,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: true,
      images: false,
      usage: true,
      nativeApprovals: true,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    // `claude-agent-acp` starts the ACP server and ignores CLI flags such as `--model`, so the
    // composer controls go through its ACP session config options (verified: 0.117.1 source).
    sessionConfig: {
      model: 'model',
      effort: {
        configId: 'effort',
        values: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
      },
      readOnly: { configId: 'mode', value: 'plan' },
    },
    // Verified: Claude Code 2.1.323 + https://code.claude.com/docs/en/env-vars (2026-11-24).
    customEndpoint: {
      styles: ['anthropic'],
      env: {
        baseUrl: 'ANTHROPIC_BASE_URL',
        apiKey: 'ANTHROPIC_AUTH_TOKEN',
        model: 'ANTHROPIC_MODEL',
        clear: ['ANTHROPIC_API_KEY'],
      },
    },
    models: [
      {
        modelId: 'opus',
        displayName: 'Claude Opus',
        provider: 'Anthropic',
        contextWindow: '200K',
      },
      {
        modelId: 'sonnet',
        displayName: 'Claude Sonnet',
        provider: 'Anthropic',
        contextWindow: '200K',
        default: true,
      },
      {
        modelId: 'haiku',
        displayName: 'Claude Haiku',
        provider: 'Anthropic',
        contextWindow: '200K',
        tag: 'fast',
      },
    ],
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'codex',
    displayName: 'OpenAI Codex',
    vendorDocsUrl: 'https://github.com/agentclientprotocol/codex-acp',
    productIdentity: 'OpenAI Codex Official ACP Agent (codex-acp)',
    minimumVersion: '0.1.0',
    executableCandidates: {
      win32: ['codex-acp.cmd', 'codex-acp.exe', 'codex-acp'],
      wsl: ['codex-acp'],
    },
    acpArgs: [],
    envAllowlist: [],
    authOwner: 'officialBinary',
    requiresVendorLogin: true,
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: true,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: true,
      images: false,
      usage: true,
      nativeApprovals: true,
      // Codex default MCP tool timeout is 60 s: no blocking GenUI MCP tools (native questions arrive as form elicitations).
      mcpToolTimeoutMs: 60000,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
    // `codex-acp` ignores vendor CLI flags (`--model`, `-c`) at ACP startup, so the composer
    // controls go through its ACP session config options (verified: 2.14.0 source).
    sessionConfig: {
      model: 'model',
      effort: {
        configId: 'reasoning_effort',
        values: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh' },
      },
      readOnly: { configId: 'mode', value: 'read-only' },
    },
    // The built-in `openai` provider reads OPENAI_API_KEY and its base URL is overridden by the
    // `openai_base_url` config key. codex-acp ignores `-c` at ACP startup and instead merges the
    // `CODEX_CONFIG` JSON into the session config (verified: 2.14.0 source), so the URL goes there.
    // The model goes through the `model` session config option above.
    customEndpoint: {
      styles: ['openai'],
      env: { apiKey: 'OPENAI_API_KEY' },
      configJson: { env: 'CODEX_CONFIG', baseUrlKey: 'openai_base_url' },
    },
    models: [
      {
        modelId: 'gpt-5-codex',
        displayName: 'GPT-5 Codex',
        provider: 'OpenAI',
        contextWindow: '400K',
        default: true,
      },
      {
        modelId: 'gpt-5',
        displayName: 'GPT-5',
        provider: 'OpenAI',
        contextWindow: '400K',
      },
    ],
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'pi',
    displayName: 'Pi Coding Agent',
    vendorDocsUrl: 'https://github.com/svkozak/pi-acp',
    productIdentity: 'Pi Coding Agent ACP Adapter (pi-acp)',
    // pi-acp has no `--version` handler (its bin always starts ACP); it reports its own package
    // version as `agentInfo.version` on `initialize` (verified: 0.0.36 source).
    minimumVersion: '0.0.36',
    versionProbe: 'acpInitialize',
    executableCandidates: {
      win32: ['pi-acp.cmd', 'pi-acp.exe', 'pi-acp'],
      wsl: ['pi-acp'],
    },
    acpArgs: [],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: false,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: true,
      images: false,
      usage: true,
      nativeApprovals: true,
      // pi-acp accepts session mcpServers but ignores them: no GenUI MCP tools.
      mcpTools: false,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'oh-my-pi',
    displayName: 'oh-my-pi',
    vendorDocsUrl: 'https://github.com/can1357/oh-my-pi',
    productIdentity: 'oh-my-pi Official CLI (ACP stdio)',
    minimumVersion: '0.1.0',
    executableCandidates: {
      win32: ['omp.cmd', 'omp.exe', 'omp'],
      wsl: ['omp'],
    },
    acpArgs: ['--acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: false,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: false,
      images: false,
      usage: true,
      nativeApprovals: false,
    },
    certification: {
      state: 'unavailable',
      blocker: 'route_undocumented',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'hermes',
    displayName: 'Nous Hermes Agent',
    vendorDocsUrl: 'https://hermes-agent.nousresearch.com',
    productIdentity: 'Nous Hermes Agent Official CLI (ACP stdio)',
    minimumVersion: '0.1.0',
    executableCandidates: {
      win32: ['hermes.exe', 'hermes'],
      wsl: ['hermes'],
    },
    acpArgs: ['acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: false,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: false,
      images: false,
      usage: false,
      nativeApprovals: false,
      // Hermes MCP tool timeout 300 s: no blocking GenUI MCP tools.
      mcpToolTimeoutMs: 300000,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'antigravity',
    displayName: 'Google Antigravity',
    vendorDocsUrl: 'https://antigravity.google',
    productIdentity: 'Google Antigravity Official Binary',
    minimumVersion: '1.0.0',
    executableCandidates: {
      win32: ['agy.cmd', 'agy.exe', 'antigravity'],
      wsl: ['agy', 'antigravity'],
    },
    acpArgs: ['--acp'],
    headlessPromptArgs: ['-p', '{prompt}'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: true,
      modelSelection: false,
      systemPrefixControl: false,
      sessionLoad: true,
      images: false,
      usage: true,
      nativeApprovals: true,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'command-code',
    displayName: 'CommandCode',
    vendorDocsUrl: 'https://commandcode.ai/docs',
    productIdentity: 'CommandCode Official CLI',
    minimumVersion: '0.1.0',
    executableCandidates: {
      win32: ['command-code.cmd', 'command-code.exe', 'command-code'],
      wsl: ['command-code'],
    },
    acpArgs: ['--acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: false,
      toolIntents: false,
      enforceableReadOnly: false,
      modelSelection: false,
      systemPrefixControl: false,
      sessionLoad: false,
      images: false,
      usage: false,
      nativeApprovals: false,
    },
    certification: {
      state: 'unavailable',
      blocker: 'route_undocumented',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'cursor-agent',
    displayName: 'Cursor Agent',
    vendorDocsUrl: 'https://docs.cursor.com/cli',
    productIdentity: 'Cursor Agent Official CLI',
    minimumVersion: '0.1.0',
    executableCandidates: {
      win32: ['cursor-agent.cmd', 'cursor-agent.exe', 'agent.exe'],
      wsl: ['cursor-agent', 'agent'],
    },
    acpArgs: ['acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: false,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: true,
      images: false,
      usage: false,
      nativeApprovals: true,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'copilot-cli',
    displayName: 'GitHub Copilot CLI',
    vendorDocsUrl: 'https://docs.github.com/en/copilot/how-tos/copilot-cli',
    productIdentity: 'GitHub Copilot Official CLI',
    minimumVersion: '0.1.0',
    executableCandidates: {
      win32: ['copilot.exe', 'copilot.cmd', 'copilot'],
      wsl: ['copilot'],
    },
    acpArgs: ['--acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: false,
      toolIntents: false,
      enforceableReadOnly: false,
      modelSelection: false,
      systemPrefixControl: false,
      sessionLoad: false,
      images: false,
      usage: false,
      nativeApprovals: false,
    },
    certification: {
      state: 'unavailable',
      blocker: 'route_undocumented',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'grok-build',
    displayName: 'xAI Grok Build',
    vendorDocsUrl: 'https://docs.x.ai',
    productIdentity: 'xAI Grok Official CLI',
    minimumVersion: '0.1.0',
    executableCandidates: {
      win32: ['grok.exe', 'grok'],
      wsl: ['grok'],
    },
    acpArgs: ['--acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: false,
      toolIntents: false,
      enforceableReadOnly: false,
      modelSelection: false,
      systemPrefixControl: false,
      sessionLoad: false,
      images: false,
      usage: false,
      nativeApprovals: false,
      // Grok Build MCP tool timeout 60 s: no blocking GenUI MCP tools.
      mcpToolTimeoutMs: 60000,
    },
    certification: {
      state: 'unavailable',
      blocker: 'route_undocumented',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'kimi-code',
    displayName: 'Kimi Code',
    vendorDocsUrl: 'https://kimi.moonshot.cn/docs',
    productIdentity: 'Kimi Code Official CLI',
    minimumVersion: '0.1.0',
    executableCandidates: {
      win32: ['kimi.exe', 'kimi'],
      wsl: ['kimi'],
    },
    acpArgs: ['--acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: false,
      toolIntents: false,
      enforceableReadOnly: false,
      modelSelection: false,
      systemPrefixControl: false,
      sessionLoad: false,
      images: false,
      usage: false,
      nativeApprovals: false,
    },
    certification: {
      state: 'unavailable',
      blocker: 'route_undocumented',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'qwen-code',
    displayName: 'Qwen Code',
    vendorDocsUrl: 'https://github.com/QwenLM/qwen-code',
    productIdentity: 'Qwen Code Official CLI',
    minimumVersion: '0.1.0',
    executableCandidates: {
      win32: ['qwen.cmd', 'qwen.exe', 'qwen'],
      wsl: ['qwen'],
    },
    acpArgs: ['--acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: false,
      toolIntents: false,
      enforceableReadOnly: false,
      modelSelection: false,
      systemPrefixControl: false,
      sessionLoad: false,
      images: false,
      usage: false,
      nativeApprovals: false,
      // Qwen Code MCP tool timeout 10 min (unverified; Gemini CLI lineage).
      mcpToolTimeoutMs: 600000,
    },
    certification: {
      state: 'unavailable',
      blocker: 'route_undocumented',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'goose',
    displayName: 'Goose',
    vendorDocsUrl: 'https://block.github.io/goose',
    productIdentity: 'Block Goose Official CLI',
    minimumVersion: '1.0.0',
    executableCandidates: {
      win32: ['goose.exe', 'goose'],
      wsl: ['goose'],
    },
    acpArgs: ['acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: false,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: true,
      images: false,
      usage: false,
      nativeApprovals: true,
      // Goose default MCP tool timeout is 300 s: no blocking GenUI MCP tools (elicitations still work).
      mcpToolTimeoutMs: 300000,
    },
    certification: {
      state: 'unavailable',
      blocker: 'uncertified_build',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'aider',
    displayName: 'Aider',
    vendorDocsUrl: 'https://aider.chat/docs',
    productIdentity: 'Aider Official CLI (ACP stdio)',
    minimumVersion: '0.80.0',
    executableCandidates: {
      win32: ['aider.exe', 'aider'],
      wsl: ['aider'],
    },
    acpArgs: ['--acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: true,
      toolIntents: false,
      enforceableReadOnly: false,
      modelSelection: true,
      systemPrefixControl: false,
      sessionLoad: false,
      images: false,
      usage: true,
      nativeApprovals: false,
    },
    certification: {
      state: 'unavailable',
      blocker: 'route_undocumented',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
  }),
  // ACP registry roster additions (launch commands from https://agentclientprotocol.com/registry
  // and each vendor's docs, 2026-12-06). All start route_undocumented with conservative capability
  // flags until probed; no per-harness code is needed for standard `elicitation/create`.
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'codebuddy-code',
    displayName: 'CodeBuddy Code',
    vendorDocsUrl: 'https://www.codebuddy.cn/cli/',
    productIdentity: 'Tencent CodeBuddy Code Official CLI (ACP stdio)',
    minimumVersion: '0.1.0',
    executableCandidates: {
      win32: ['codebuddy.cmd', 'codebuddy.exe', 'codebuddy'],
      wsl: ['codebuddy'],
    },
    // npm `@tencent-ai/codebuddy-code` (bins `codebuddy`, `cbc`); ACP registry: `--acp`.
    acpArgs: ['--acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: false,
      toolIntents: false,
      enforceableReadOnly: false,
      modelSelection: false,
      systemPrefixControl: false,
      sessionLoad: false,
      images: false,
      usage: false,
      nativeApprovals: false,
      // TODO(verify): CodeBuddy Code session mcpServers support and its MCP tool timeout.
    },
    certification: {
      state: 'unavailable',
      blocker: 'route_undocumented',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'factory-droid',
    displayName: 'Factory Droid',
    vendorDocsUrl: 'https://docs.factory.ai/droid-cli/cli-reference',
    productIdentity: 'Factory Droid Official CLI (ACP stdio)',
    minimumVersion: '0.1.0',
    executableCandidates: {
      win32: ['droid.cmd', 'droid.exe', 'droid'],
      wsl: ['droid'],
    },
    // Factory docs (https://docs.factory.com/ide-integrations): `droid exec --output-format acp`.
    acpArgs: ['exec', '--output-format', 'acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: false,
      toolIntents: false,
      enforceableReadOnly: false,
      modelSelection: false,
      systemPrefixControl: false,
      sessionLoad: false,
      images: false,
      usage: false,
      nativeApprovals: false,
      // TODO(verify): Droid MCP tool timeout.
    },
    certification: {
      state: 'unavailable',
      blocker: 'route_undocumented',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'mistral-vibe',
    displayName: 'Mistral Vibe',
    vendorDocsUrl: 'https://docs.mistral.ai/vibe/code/use-vibe-in-other-ides',
    productIdentity: 'Mistral Vibe Official ACP Binary (vibe-acp)',
    minimumVersion: '0.1.0',
    executableCandidates: {
      win32: ['vibe-acp.exe', 'vibe-acp'],
      wsl: ['vibe-acp'],
    },
    // `vibe-acp` (installed next to `vibe` by `uv tool install mistral-vibe`) speaks ACP with no args.
    acpArgs: [],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: false,
      toolIntents: false,
      enforceableReadOnly: false,
      modelSelection: false,
      systemPrefixControl: false,
      sessionLoad: false,
      images: false,
      usage: false,
      nativeApprovals: false,
      // TODO(verify): Vibe MCP tool timeout.
    },
    certification: {
      state: 'unavailable',
      blocker: 'route_undocumented',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'kilo',
    displayName: 'Kilo',
    vendorDocsUrl: 'https://kilo.ai/docs/code-with-ai/platforms/cli-reference',
    productIdentity: 'Kilo Code Official CLI (ACP stdio)',
    minimumVersion: '0.1.0',
    executableCandidates: {
      win32: ['kilo.cmd', 'kilo.exe', 'kilo'],
      wsl: ['kilo'],
    },
    acpArgs: ['acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: false,
      toolIntents: false,
      enforceableReadOnly: false,
      modelSelection: false,
      systemPrefixControl: false,
      sessionLoad: false,
      images: false,
      usage: false,
      nativeApprovals: false,
    },
    certification: {
      state: 'unavailable',
      blocker: 'route_undocumented',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'cline',
    displayName: 'Cline',
    vendorDocsUrl: 'https://docs.cline.bot/usage/acp',
    productIdentity: 'Cline Official CLI (ACP stdio)',
    minimumVersion: '0.1.0',
    executableCandidates: {
      win32: ['cline.cmd', 'cline.exe', 'cline'],
      wsl: ['cline'],
    },
    acpArgs: ['--acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: false,
      toolIntents: false,
      enforceableReadOnly: false,
      modelSelection: false,
      systemPrefixControl: false,
      sessionLoad: false,
      images: false,
      usage: false,
      nativeApprovals: false,
      // TODO(verify): Cline session mcpServers support and its MCP tool timeout.
    },
    certification: {
      state: 'unavailable',
      blocker: 'route_undocumented',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'kiro-cli',
    displayName: 'Kiro CLI',
    vendorDocsUrl: 'https://kiro.dev/docs/cli/acp/',
    productIdentity: 'Kiro CLI Official Binary (ACP stdio)',
    minimumVersion: '0.1.0',
    executableCandidates: {
      // TODO(verify): the ACP registry ships no native Windows build; `kiro-cli.exe` is a guess.
      win32: ['kiro-cli.exe', 'kiro-cli'],
      wsl: ['kiro-cli'],
    },
    acpArgs: ['acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: false,
      toolIntents: false,
      enforceableReadOnly: false,
      modelSelection: false,
      systemPrefixControl: false,
      sessionLoad: false,
      images: false,
      usage: false,
      nativeApprovals: false,
    },
    certification: {
      state: 'unavailable',
      blocker: 'route_undocumented',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'amp',
    displayName: 'Amp',
    vendorDocsUrl: 'https://github.com/tao12345666333/amp-acp',
    productIdentity: 'Amp via amp-acp adapter (ACP stdio)',
    minimumVersion: '0.1.0',
    executableCandidates: {
      win32: ['amp-acp.cmd', 'amp-acp.exe', 'amp-acp'],
      wsl: ['amp-acp'],
    },
    // Amp has no native ACP; the `amp-acp` adapter (ACP registry) drives the signed-in Amp CLI and
    // takes no args.
    acpArgs: [],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: false,
      toolIntents: false,
      enforceableReadOnly: false,
      modelSelection: false,
      systemPrefixControl: false,
      sessionLoad: false,
      images: false,
      usage: false,
      nativeApprovals: false,
    },
    certification: {
      state: 'unavailable',
      blocker: 'route_undocumented',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'qoder',
    displayName: 'Qoder CLI',
    vendorDocsUrl: 'https://qoder.com/cli',
    productIdentity: 'Qoder Official CLI (ACP stdio)',
    minimumVersion: '0.1.0',
    executableCandidates: {
      win32: ['qodercli.cmd', 'qodercli.exe', 'qodercli'],
      wsl: ['qodercli'],
    },
    acpArgs: ['--acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: false,
      toolIntents: false,
      enforceableReadOnly: false,
      modelSelection: false,
      systemPrefixControl: false,
      sessionLoad: false,
      images: false,
      usage: false,
      nativeApprovals: false,
      // TODO(verify): Qoder session mcpServers support and its MCP tool timeout.
    },
    certification: {
      state: 'unavailable',
      blocker: 'route_undocumented',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'devin',
    displayName: 'Devin',
    vendorDocsUrl: 'https://docs.devin.ai/cli/reference/commands',
    productIdentity: 'Cognition Devin Official CLI (ACP stdio)',
    minimumVersion: '0.1.0',
    executableCandidates: {
      win32: ['devin.exe', 'devin'],
      wsl: ['devin'],
    },
    acpArgs: ['acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: false,
      toolIntents: false,
      enforceableReadOnly: false,
      modelSelection: false,
      systemPrefixControl: false,
      sessionLoad: false,
      images: false,
      usage: false,
      nativeApprovals: false,
    },
    certification: {
      state: 'unavailable',
      blocker: 'route_undocumented',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'auggie',
    displayName: 'Augment Auggie',
    vendorDocsUrl: 'https://docs.augmentcode.com/cli/overview',
    productIdentity: 'Augment Auggie Official CLI (ACP stdio)',
    minimumVersion: '0.1.0',
    executableCandidates: {
      // TODO(verify): Augment documents macOS, Linux and Windows WSL only; native win32 is untested.
      win32: ['auggie.cmd', 'auggie'],
      wsl: ['auggie'],
    },
    acpArgs: ['--acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: false,
      toolIntents: false,
      enforceableReadOnly: false,
      modelSelection: false,
      systemPrefixControl: false,
      sessionLoad: false,
      images: false,
      usage: false,
      nativeApprovals: false,
      // Auggie's ACP server ignores session/new mcpServers (1.2.2, per stablyai/orca's Auggie launch
      // spec): no GenUI MCP tools. TODO(verify) against a current Auggie build.
      mcpTools: false,
    },
    certification: {
      state: 'unavailable',
      blocker: 'route_undocumented',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'junie',
    displayName: 'JetBrains Junie',
    vendorDocsUrl: 'https://junie.jetbrains.com/docs/junie-cli.html',
    productIdentity: 'JetBrains Junie Official CLI (ACP stdio)',
    minimumVersion: '0.1.0',
    executableCandidates: {
      win32: ['junie.cmd', 'junie.exe', 'junie'],
      wsl: ['junie'],
    },
    acpArgs: ['--acp=true'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: false,
      toolIntents: false,
      enforceableReadOnly: false,
      modelSelection: false,
      systemPrefixControl: false,
      sessionLoad: false,
      images: false,
      usage: false,
      nativeApprovals: false,
    },
    certification: {
      state: 'unavailable',
      blocker: 'route_undocumented',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'blackbox',
    displayName: 'Blackbox CLI',
    vendorDocsUrl: 'https://docs.blackbox.ai/features/blackbox-cli/acp-integration',
    productIdentity: 'BLACKBOX AI Official CLI (ACP stdio)',
    minimumVersion: '0.1.0',
    executableCandidates: {
      // TODO(verify): Windows executable name from the PowerShell installer (`blackbox.exe` assumed).
      win32: ['blackbox.exe', 'blackbox.cmd', 'blackbox'],
      wsl: ['blackbox'],
    },
    acpArgs: ['--experimental-acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: false,
      toolIntents: false,
      enforceableReadOnly: false,
      modelSelection: false,
      systemPrefixControl: false,
      sessionLoad: false,
      images: false,
      usage: false,
      nativeApprovals: false,
      // TODO(verify): Blackbox session mcpServers support and its MCP tool timeout.
    },
    certification: {
      state: 'unavailable',
      blocker: 'route_undocumented',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
  }),
  harnessManifestSchema.parse({
    manifestVersion: 1,
    harnessId: 'deepseek-harness',
    displayName: 'DeepSeek Harness',
    vendorDocsUrl: 'https://github.com/deepseek-ai/deepseek-harness',
    productIdentity: 'DeepSeek Harness Official CLI (dsh, ACP stdio)',
    minimumVersion: '0.1.0',
    executableCandidates: {
      win32: ['dsh.cmd', 'dsh.exe', 'dsh'],
      wsl: ['dsh'],
    },
    // npm `@deepseek-ai/dsh` (pre-release 0.2.x): `dsh --profile acp` serves the shipped ACP profile.
    acpArgs: ['--profile', 'acp'],
    envAllowlist: [],
    authOwner: 'officialBinary',
    capabilities: {
      observableTurnEnd: false,
      toolIntents: false,
      enforceableReadOnly: false,
      modelSelection: false,
      systemPrefixControl: false,
      sessionLoad: false,
      images: false,
      usage: false,
      nativeApprovals: false,
      // dsh-acp documents MCP server attachment; it has no elicitation (no native question path).
      // TODO(verify): dsh MCP tool timeout.
    },
    certification: {
      state: 'unavailable',
      blocker: 'route_undocumented',
      verifiedVersion: null,
      capabilityTestDate: null,
    },
  }),
];
