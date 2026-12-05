/**
 * Per-harness ACP dialects: how each agent signals auth and quota failures, how its tool updates
 * are shaped, and which transport limits it needs. Originally derived from Stably AI Orca
 * (`stablyai/orca`, MIT License) Gemini/OpenCode dialects; see THIRD_PARTY_NOTICES.md.
 */

import { z } from 'zod';
import {
  type AcpFailureClassification,
  BASE_AUTH_SIGNALS,
  BASE_QUOTA_EXHAUSTED_SIGNALS,
  BASE_RATE_LIMIT_SIGNALS,
  classifyFailure,
  type DialectErrorSignals,
  extendSignals,
  matchesAuth,
} from './error-signals';
import { capToolOutput } from './normalize';
import type { AcpAgentError } from './transport/errors';
import { ACP_DEFAULT_MAX_LINE_BYTES } from './transport/ndjson-framer';

export interface AcpDialect {
  readonly id: string;
  /** Auth, rate-limit and quota signals this agent emits; see `error-signals.ts`. */
  readonly errorSignals: DialectErrorSignals;
  /** Per-line NDJSON cap for this agent (inbound and outbound). Defaults to 8 MiB. */
  readonly maxLineBytes: number;
  isAuthRequired(error: AcpAgentError): boolean;
  detectSignInPrompt?(line: string): boolean;
  classifyPromptFailure(error: AcpAgentError): 'rate_limit' | 'provider_failure' | 'unknown';
  /** Like `classifyPromptFailure`, plus retry hints and whether quota is exhausted for good. */
  classifyFailure(error: AcpAgentError): AcpFailureClassification;
  normalizeToolUpdate(update: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>>;
  supportsSessionLoad(initResult: unknown): boolean;
}

function readBoolean(obj: unknown, path: readonly string[]): boolean {
  let cur: unknown = obj;
  for (const key of path) {
    if (typeof cur !== 'object' || cur === null || !(key in cur)) {
      return false;
    }
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur === true;
}

function readDefined(obj: unknown, path: readonly string[]): boolean {
  let cur: unknown = obj;
  for (const key of path) {
    if (typeof cur !== 'object' || cur === null || !(key in cur)) {
      return false;
    }
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur !== undefined && cur !== null;
}

/** Builds the signal-driven methods so every dialect classifies errors the same way. */
function signalMethods(
  signals: DialectErrorSignals,
): Pick<
  AcpDialect,
  'errorSignals' | 'isAuthRequired' | 'classifyPromptFailure' | 'classifyFailure'
> {
  return {
    errorSignals: signals,
    isAuthRequired: (error) => matchesAuth(error, signals),
    classifyPromptFailure: (error) => classifyFailure(error, signals).kind,
    classifyFailure: (error) => classifyFailure(error, signals),
  };
}

/** Gemini prints a manual OAuth URL and blocks waiting for an auth code on stdin when signed out. */
export function isGeminiSignInLine(line: string): boolean {
  const text = line.trim();
  if (!text.startsWith('https://accounts.google.com/')) {
    return false;
  }
  const url = URL.parse(text);
  return (
    url?.pathname === '/o/oauth2/v2/auth' &&
    url.searchParams.get('redirect_uri') === 'https://codeassist.google.com/authcode'
  );
}

/** Last-resort English patterns for providers that only put the reason in the message text. */
const RATE_LIMIT_MESSAGES = [
  { pattern: /\brate[ _-]?limit(?:ed|s)?\b/i },
  { pattern: /\btoo many requests\b/i },
];

const NON_RESET_QUOTA_MESSAGES = [
  {
    pattern:
      /\b(?:insufficient (?:balance|account funds)|credit limit exceeded|payment required|account invoice is overdue|billing_error)\b/i,
  },
  { pattern: /\bplease add or update your payment method to continue\b/i },
  { pattern: /\byour current subscription plan does not yet include access to\b/i },
];

const GEMINI_ERROR_SIGNALS: DialectErrorSignals = {
  auth: extendSignals(BASE_AUTH_SIGNALS, {
    // Google RPC status for a missing/invalid credential.
    dataKinds: ['UNAUTHENTICATED'],
    messages: [
      { pattern: /\bAPI key not valid\b/i },
      { pattern: /\bplease set an auth method\b/i },
    ],
  }),
  rateLimit: extendSignals(BASE_RATE_LIMIT_SIGNALS, {
    // Google RPC status for per-minute and per-day quota; both reset, so both are retryable.
    dataKinds: ['RESOURCE_EXHAUSTED'],
    messages: RATE_LIMIT_MESSAGES,
  }),
  quotaExhausted: extendSignals(BASE_QUOTA_EXHAUSTED_SIGNALS, {
    messages: NON_RESET_QUOTA_MESSAGES,
  }),
};

export const GEMINI_ACP_DIALECT: AcpDialect = {
  id: 'gemini-cli',
  maxLineBytes: ACP_DEFAULT_MAX_LINE_BYTES,
  ...signalMethods(GEMINI_ERROR_SIGNALS),
  detectSignInPrompt: isGeminiSignInLine,
  normalizeToolUpdate: (update) => update,
  supportsSessionLoad: (initResult) =>
    readBoolean(initResult, ['agentCapabilities', 'loadSession']),
};

const opencodeCommandOutputSchema = z.looseObject({
  output: z.unknown().optional(),
  metadata: z
    .looseObject({
      exit: z.number().int().nullable().optional(),
      output: z.string().optional(),
    })
    .optional(),
});

/** Compact OpenCode tool summary length; the full output travels separately as `outputFull`. */
const OPENCODE_OUTPUT_SUMMARY_CHARS = 1024;

const OPENCODE_ERROR_SIGNALS: DialectErrorSignals = {
  auth: extendSignals(BASE_AUTH_SIGNALS, {
    dataKinds: ['ProviderAuthError', 'provider.auth', 'provider.unauthorized'],
  }),
  rateLimit: extendSignals(BASE_RATE_LIMIT_SIGNALS, {
    dataKinds: ['provider.rate-limit', 'provider.quota'],
    messages: RATE_LIMIT_MESSAGES,
  }),
  quotaExhausted: extendSignals(BASE_QUOTA_EXHAUSTED_SIGNALS, {
    messages: NON_RESET_QUOTA_MESSAGES,
  }),
  providerFailure: {
    dataKinds: [/^provider\./],
    dataFields: { service: ['session'] },
  },
};

export const OPENCODE_ACP_DIALECT: AcpDialect = {
  id: 'opencode',
  maxLineBytes: ACP_DEFAULT_MAX_LINE_BYTES,
  ...signalMethods(OPENCODE_ERROR_SIGNALS),
  normalizeToolUpdate: (update) => {
    const rawOutput = update.rawOutput;
    const parsed = opencodeCommandOutputSchema.safeParse(rawOutput);
    if (!parsed.success) {
      return update;
    }
    const output =
      typeof parsed.data.output === 'string' ? parsed.data.output : parsed.data.metadata?.output;
    const exitCode = parsed.data.metadata?.exit;
    if (output === undefined && exitCode === undefined) {
      return update;
    }
    return {
      ...update,
      rawOutput: {
        ...(typeof rawOutput === 'object' && rawOutput !== null ? rawOutput : {}),
        ...(output !== undefined
          ? {
              outputSummary: output.slice(0, OPENCODE_OUTPUT_SUMMARY_CHARS),
              outputFull: capToolOutput(output),
            }
          : {}),
        ...(exitCode !== undefined && exitCode !== null ? { exitCode } : {}),
      },
    };
  },
  supportsSessionLoad: (initResult) =>
    readBoolean(initResult, ['agentCapabilities', 'loadSession']) ||
    readDefined(initResult, ['agentCapabilities', 'sessionCapabilities', 'load']),
};

/**
 * Unknown agents: only explicit, provider-neutral signals count. A bare `-32000` (JSON-RPC's
 * generic server error) stays an ordinary agent error carrying its message.
 */
const GENERIC_ERROR_SIGNALS: DialectErrorSignals = {
  auth: BASE_AUTH_SIGNALS,
  rateLimit: BASE_RATE_LIMIT_SIGNALS,
  quotaExhausted: BASE_QUOTA_EXHAUSTED_SIGNALS,
};

export const GENERIC_CUSTOM_ACP_DIALECT: AcpDialect = {
  id: 'custom',
  maxLineBytes: ACP_DEFAULT_MAX_LINE_BYTES,
  ...signalMethods(GENERIC_ERROR_SIGNALS),
  normalizeToolUpdate: (update) => update,
  supportsSessionLoad: (initResult) =>
    readBoolean(initResult, ['agentCapabilities', 'loadSession']),
};

export function dialectForHarness(harnessId: string): AcpDialect {
  if (harnessId === 'gemini-cli') return GEMINI_ACP_DIALECT;
  if (harnessId === 'opencode') return OPENCODE_ACP_DIALECT;
  return GENERIC_CUSTOM_ACP_DIALECT;
}
