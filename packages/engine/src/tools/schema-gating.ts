import {
  type BrowserAutomationDriverKind,
  type JitInstallBlockPayload,
  jitInstallBlockPayloadSchema,
  type OptionalToolSpec,
} from '@usagii/shared';
import type { ToolManager, ToolProbeOptions } from './tool-manager';

export interface LlmBrowserToolSchema {
  readonly name: string;
  readonly description: string;
  readonly driver: BrowserAutomationDriverKind;
  readonly capability: string;
  readonly inputSchema: Record<string, unknown>;
}

/** Primary AI agent browser schemas (always routed via `agent-browser --cdp <port> --pin-tab`). */
export const DEFAULT_AGENT_BROWSER_TOOL_SCHEMAS: readonly LlmBrowserToolSchema[] = [
  {
    name: 'browser_navigate',
    description: 'Navigate the pinned isolated preview tab via agent-browser CDP.',
    driver: 'agent-browser',
    capability: 'browser.agent.navigate',
    inputSchema: {
      type: 'object',
      properties: { url: { type: 'string' } },
      required: ['url'],
    },
  },
  {
    name: 'browser_snapshot',
    description: 'Inspect interactive DOM elements in the pinned preview tab via agent-browser.',
    driver: 'agent-browser',
    capability: 'browser.agent.snapshot',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'browser_interact',
    description: 'Click, type, or scroll an element in the pinned preview tab via agent-browser.',
    driver: 'agent-browser',
    capability: 'browser.agent.interact',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['click', 'fill', 'scroll'] },
        target: { type: 'string' },
        value: { type: 'string' },
      },
      required: ['action', 'target'],
    },
  },
];

/** Optional Playwright schemas injected ONLY when `playwright-core` is `ready` and enabled in profile. */
export const PLAYWRIGHT_TOOL_SCHEMAS: readonly LlmBrowserToolSchema[] = [
  {
    name: 'browser_playwright_run_test_suite',
    description:
      'Run deterministic .spec.ts E2E browser assertions against the isolated preview CDP port.',
    driver: 'playwright-core',
    capability: 'browser.playwright.run_test_suite',
    inputSchema: {
      type: 'object',
      properties: {
        suitePath: { type: 'string' },
        targetUrl: { type: 'string' },
        grep: { type: 'string' },
      },
      required: ['suitePath'],
    },
  },
  {
    name: 'browser_playwright_mock_route',
    description:
      'Intercept and mock network requests in the isolated preview tab via Playwright page.route.',
    driver: 'playwright-core',
    capability: 'browser.playwright.mock_route',
    inputSchema: {
      type: 'object',
      properties: {
        urlPattern: { type: 'string' },
        status: { type: 'number' },
        contentType: { type: 'string' },
        body: { type: 'string' },
      },
      required: ['urlPattern', 'body'],
    },
  },
];

export interface GetGatedBrowserToolSchemasInput {
  readonly toolManager: ToolManager;
  readonly playwrightEnabledInProfile: boolean;
  readonly probeOptions?: ToolProbeOptions;
}

/**
 * @primitive BrowserToolSchemaGate
 * @invariants
 * - Zero-token gating: omits all Playwright tool schemas unless `ToolManager` reports `status === 'ready'` AND `playwrightEnabledInProfile` is `true` (falling back safely to default schemas if probing fails).
 * - Keeps `agent-browser --cdp <port> --pin-tab` schemas as the default agent browser path.
 * @consumers LLM turn prompt compiler, `runWithJitInstallGate`
 */
export async function getGatedBrowserToolSchemas(
  input: GetGatedBrowserToolSchemasInput,
): Promise<readonly LlmBrowserToolSchema[]> {
  if (!input.playwrightEnabledInProfile) {
    return [...DEFAULT_AGENT_BROWSER_TOOL_SCHEMAS];
  }
  try {
    const spec = await input.toolManager.probe('playwright-core', input.probeOptions);
    if (spec.status !== 'ready') {
      return [...DEFAULT_AGENT_BROWSER_TOOL_SCHEMAS];
    }
    return [...DEFAULT_AGENT_BROWSER_TOOL_SCHEMAS, ...PLAYWRIGHT_TOOL_SCHEMAS];
  } catch {
    return [...DEFAULT_AGENT_BROWSER_TOOL_SCHEMAS];
  }
}

export type JitInstallDecision = 'install' | 'cancel';

export interface RunWithJitInstallGateInput<TResult> {
  readonly toolManager: ToolManager;
  readonly toolId: string;
  readonly requestedCapability: string;
  readonly probeOptions?: ToolProbeOptions;
  readonly decisionTimeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly onEmitJitCard: (payload: JitInstallBlockPayload) => Promise<JitInstallDecision>;
  readonly execute: (spec: OptionalToolSpec) => Promise<TResult>;
}

export type JitInstallGateOutcome<TResult> =
  | { readonly status: 'completed'; readonly pausedForInstall: boolean; readonly result: TResult }
  | { readonly status: 'cancelled'; readonly pausedForInstall: true };

const DEFAULT_JIT_DECISION_TIMEOUT_MS = 300_000;

/**
 * @primitive JitInstallCoordinator
 * @invariants
 * - Pauses a turn and emits a validated `'jit-tool-install'` inline block (`JitInstallBlockPayload`) without leaking host OS paths when a Playwright-backed capability is invoked while `not_installed`.
 * - Enforces `decisionTimeoutMs` / `AbortSignal` so an unanswered prompt cancels cleanly instead of hanging a turn indefinitely.
 * - On approval (`'install'`), installs strictly via `ToolManager.install()` (`bun add --ignore-scripts`) and resumes execution seamlessly with zero app restart.
 * @consumers Workflow / chat turn executor, `<JitInstallCard />`
 */
export async function runWithJitInstallGate<TResult>(
  input: RunWithJitInstallGateInput<TResult>,
): Promise<JitInstallGateOutcome<TResult>> {
  let spec = await input.toolManager.probe(input.toolId, input.probeOptions);
  if (spec.status === 'ready') {
    const result = await input.execute(spec);
    return { status: 'completed', pausedForInstall: false, result };
  }

  const payload = jitInstallBlockPayloadSchema.parse({
    toolId: spec.id,
    displayName: spec.displayName,
    description: spec.description,
    requestedCapability: input.requestedCapability,
    sizeEstimateMb: spec.sizeEstimateMb ?? 13,
    status: spec.status,
    errorMessage: spec.errorMessage,
  });

  if (input.signal?.aborted) {
    return { status: 'cancelled', pausedForInstall: true };
  }

  const timeoutMs = input.decisionTimeoutMs ?? DEFAULT_JIT_DECISION_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;

  const decision = await new Promise<JitInstallDecision>((resolve) => {
    timer = setTimeout(() => resolve('cancel'), timeoutMs);
    if (input.signal) {
      onAbort = () => resolve('cancel');
      input.signal.addEventListener('abort', onAbort, { once: true });
    }
    void input.onEmitJitCard(payload).then(
      (choice) => resolve(choice),
      () => resolve('cancel'),
    );
  }).finally(() => {
    if (timer) clearTimeout(timer);
    if (onAbort && input.signal) {
      input.signal.removeEventListener('abort', onAbort);
    }
  });

  if (decision !== 'install') {
    return { status: 'cancelled', pausedForInstall: true };
  }

  spec = await input.toolManager.install(input.toolId);
  const result = await input.execute(spec);
  return { status: 'completed', pausedForInstall: true, result };
}
