import { z } from 'zod';

/**
 * @primitive OptionalToolSpec & optionalToolSpecSchema
 * @invariants
 * - Gates LLM tool schemas and JIT installation cards by explicit lifecycle status (`not_installed | installing | ready | error`).
 * - Strict schema rejecting arbitrary unverified fields; defines canonical built-in optional tool specs (`playwright-core`, `sizeEstimateMb: 13`, pinned version `1.63.0`) and BrowserAutomationDriver contracts without leaking runtime library types.
 * @consumers ToolManager, JitInstallCard, BrowserCdpClient, PlaywrightCdpDriver, AgentBrowserDriver, schema-gating
 */

export const optionalToolStatusSchema = z.enum(['not_installed', 'installing', 'ready', 'error']);
export type OptionalToolStatus = z.infer<typeof optionalToolStatusSchema>;

export const optionalToolIdSchema = z.string().min(1).max(64);
export type OptionalToolId = z.infer<typeof optionalToolIdSchema>;

export const optionalToolSpecSchema = z.strictObject({
  id: optionalToolIdSchema,
  displayName: z.string().min(1).max(80),
  description: z.string().max(512),
  status: optionalToolStatusSchema,
  sizeEstimateMb: z.number().nonnegative().max(10_000).optional(),
  installDir: z.string().max(2048).optional(),
  entryPath: z.string().max(2048).optional(),
  version: z.string().max(64).optional(),
  errorMessage: z.string().max(512).optional(),
  capabilities: z.array(z.string().min(1).max(128)).max(64),
});

export type OptionalToolSpec = z.infer<typeof optionalToolSpecSchema>;

/** Canonical built-in optional tool catalog (default status `not_installed`; never probed on boot). */
export const BUILTIN_OPTIONAL_TOOLS = {
  'playwright-core': optionalToolSpecSchema.parse({
    id: 'playwright-core',
    displayName: 'Playwright Core',
    description:
      'Optional CDP automation driver for deterministic .spec.ts E2E runs and page.route network mocking (attaches to isolated WebView2; 0 MB browser binaries downloaded).',
    status: 'not_installed',
    version: '1.63.0',
    sizeEstimateMb: 13,
    capabilities: ['browser.playwright.run_test_suite', 'browser.playwright.mock_route'],
  }),
} as const satisfies Record<string, OptionalToolSpec>;

export type BuiltinOptionalToolId = keyof typeof BUILTIN_OPTIONAL_TOOLS;

/** Discriminator for the split browser automation architecture. */
export const browserAutomationDriverKindSchema = z.enum([
  'cdp',
  'agent-browser',
  'playwright-core',
]);
export type BrowserAutomationDriverKind = z.infer<typeof browserAutomationDriverKindSchema>;

const safeNoLeadingFlag = (value: string): boolean => !value.trimStart().startsWith('-');

const safeHttpTargetUrl = (raw: string): boolean => {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (host === 'tauri.localhost') return false;
    if ((host === 'localhost' || host === '127.0.0.1') && parsed.port === '1420') return false;
    return true;
  } catch {
    return false;
  }
};

/** Emulation metrics sent over CDP `Emulation.setDeviceMetricsOverride`. */
export const cdpDeviceMetricsSchema = z.strictObject({
  width: z.number().int().positive().max(8192),
  height: z.number().int().positive().max(8192),
  deviceScaleFactor: z.number().positive().max(8).default(1),
  mobile: z.boolean().default(false),
  scale: z.number().positive().max(4).default(1),
  screenWidth: z.number().int().positive().max(8192).optional(),
  screenHeight: z.number().int().positive().max(8192).optional(),
  positionX: z.number().int().min(0).max(8192).optional(),
  positionY: z.number().int().min(0).max(8192).optional(),
});
export type CdpDeviceMetrics = z.infer<typeof cdpDeviceMetricsSchema>;

/** Parameters sent over CDP `Page.startScreencast`. */
export const cdpScreencastConfigSchema = z.strictObject({
  format: z.enum(['jpeg', 'png']).default('jpeg'),
  quality: z.number().int().min(1).max(100).default(60),
  maxWidth: z.number().int().min(64).max(4096),
  maxHeight: z.number().int().min(64).max(4096),
  everyNthFrame: z.number().int().min(1).max(60).default(2),
});
export type CdpScreencastConfig = z.infer<typeof cdpScreencastConfigSchema>;

/** Wheel scroll input sent over CDP `Input.dispatchMouseEvent`. */
export const cdpWheelInputSchema = z.strictObject({
  x: z.number().finite().min(0),
  y: z.number().finite().min(0),
  deltaX: z.number().finite(),
  deltaY: z.number().finite(),
});
export type CdpWheelInput = z.infer<typeof cdpWheelInputSchema>;

/** Request payload for `BrowserAutomationDriver.runTestSuite()`. */
export const browserTestSuiteRequestSchema = z.strictObject({
  suitePath: z
    .string()
    .min(1)
    .max(512)
    .refine(safeNoLeadingFlag, { message: 'suitePath must not begin with "-"' }),
  targetUrl: z
    .string()
    .min(1)
    .max(2048)
    .refine(safeHttpTargetUrl, { message: 'targetUrl must be a non-shell HTTP(S) preview URL' })
    .optional(),
  timeoutMs: z.number().int().min(1000).max(600_000).default(60_000),
  grep: z
    .string()
    .max(256)
    .refine(safeNoLeadingFlag, { message: 'grep must not begin with "-"' })
    .optional(),
});
export type BrowserTestSuiteRequest = z.infer<typeof browserTestSuiteRequestSchema>;

/** Result payload for `BrowserAutomationDriver.runTestSuite()`. */
export const browserTestSuiteResultSchema = z.strictObject({
  passed: z.boolean(),
  total: z.number().int().nonnegative(),
  passedCount: z.number().int().nonnegative(),
  failedCount: z.number().int().nonnegative(),
  durationMs: z.number().nonnegative(),
  driver: browserAutomationDriverKindSchema,
  output: z.string().max(65_536),
});
export type BrowserTestSuiteResult = z.infer<typeof browserTestSuiteResultSchema>;

/** Route mocking specification for `BrowserAutomationDriver.mockRoute()`. */
export const browserRouteMockSpecSchema = z.strictObject({
  urlPattern: z
    .string()
    .min(1)
    .max(512)
    .refine(safeNoLeadingFlag, { message: 'urlPattern must not begin with "-"' }),
  status: z.number().int().min(100).max(599).default(200),
  contentType: z.string().min(1).max(128).default('application/json'),
  body: z.string().max(1_048_576),
  headers: z.record(z.string(), z.string()).optional(),
});
export type BrowserRouteMockSpec = z.infer<typeof browserRouteMockSpecSchema>;

/** Inline stream block payload emitted when a turn pauses for optional tool JIT installation. */
export const jitInstallBlockPayloadSchema = z.strictObject({
  toolId: optionalToolIdSchema,
  displayName: z.string().min(1).max(80),
  description: z.string().max(512),
  requestedCapability: z.string().min(1).max(128),
  sizeEstimateMb: z.number().nonnegative().max(10_000),
  status: optionalToolStatusSchema,
  errorMessage: z.string().max(512).optional(),
  installPathHint: z.string().max(2048).optional(),
});
export type JitInstallBlockPayload = z.infer<typeof jitInstallBlockPayloadSchema>;

/** Wire contract for an LLM browser tool schema gated by `ToolManager`. */
export const llmBrowserToolSchemaSchema = z.strictObject({
  name: z.string().min(1).max(128),
  description: z.string().max(512),
  driver: browserAutomationDriverKindSchema,
  capability: z.string().min(1).max(128),
  inputSchema: z.record(z.string(), z.unknown()),
});
export type LlmBrowserToolSchemaContract = z.infer<typeof llmBrowserToolSchemaSchema>;

const TOOLS_PROTOCOL_VERSION = 1 as const;
const toolsMsgId = z.string().min(1).max(64);

function toolsEnvelope<T extends string, P extends z.ZodType>(type: T, payload: P) {
  return z.strictObject({
    v: z.literal(TOOLS_PROTOCOL_VERSION),
    id: toolsMsgId,
    type: z.literal(type),
    payload,
  });
}

/**
 * @primitive OptionalToolsProtocol (`OPTIONAL_TOOLS_MESSAGE_TYPES`, `optionalToolsMessageSchema`)
 * @invariants
 * - Strict v1 wire envelopes (`z.strictObject`) for lazy optional-tool probing, isolated installation, and schema gating (`tools.optional.probe`, `tools.optional.install`, `tools.optional.state`, `tools.optional.schemas.get`, `tools.optional.schemas`).
 * - Never accepts untrusted client-supplied `workspaceDir` or `trustWorkspace` flags over IPC; only `%LOCALAPPDATA%\usagii\tools\` may be resolved from wire requests.
 * @consumers `OptionalToolsService`, `EnginePipeServer`, `OptionalToolsSessionIpc`, `protocol.ts`
 */
export const OPTIONAL_TOOLS_MESSAGE_TYPES = [
  'tools.optional.probe',
  'tools.optional.install',
  'tools.optional.state',
  'tools.optional.schemas.get',
  'tools.optional.schemas',
] as const;

export const optionalToolsMessageSchema = z.discriminatedUnion('type', [
  toolsEnvelope('tools.optional.probe', z.strictObject({ toolId: optionalToolIdSchema })),
  toolsEnvelope('tools.optional.install', z.strictObject({ toolId: optionalToolIdSchema })),
  toolsEnvelope('tools.optional.state', z.strictObject({ tool: optionalToolSpecSchema })),
  toolsEnvelope('tools.optional.schemas.get', z.strictObject({ playwrightEnabled: z.boolean() })),
  toolsEnvelope(
    'tools.optional.schemas',
    z.strictObject({ schemas: z.array(llmBrowserToolSchemaSchema).max(64) }),
  ),
]);
export type OptionalToolsMessage = z.infer<typeof optionalToolsMessageSchema>;
