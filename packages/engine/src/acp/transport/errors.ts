/**
 * Adapted from Stably AI Orca (`stablyai/orca`, MIT License):
 * `src/main/acp/transport/acp-errors.ts`.
 * Fixed-code ACP errors that never echo raw stderr, credentials, or file paths.
 */

import type { HarnessBlockerCode } from '@usagii/shared';

export class AcpRpcError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = 'AcpRpcError';
    this.code = code;
    this.data = data;
  }
}

export class AcpAgentError extends AcpRpcError {
  constructor(code: number, message: string, data?: unknown) {
    super(code, message, data);
    this.name = 'AcpAgentError';
  }
}

export class AcpAuthRequiredError extends AcpAgentError {
  readonly blocker: HarnessBlockerCode = 'auth_required';

  constructor(message = 'Official CLI authentication required') {
    super(-32000, message);
    this.name = 'AcpAuthRequiredError';
  }
}

export class AcpInvalidResponseError extends AcpRpcError {
  constructor(message = 'Invalid ACP response envelope') {
    super(-32603, message);
    this.name = 'AcpInvalidResponseError';
  }
}

export class AcpFrameTooLargeError extends Error {
  readonly method: string | null;
  readonly observedBytes: number;
  readonly maxBytes: number;

  constructor(method: string | null, observedBytes: number, maxBytes: number) {
    super(`ACP frame exceeds ${maxBytes} byte limit`);
    this.name = 'AcpFrameTooLargeError';
    this.method = method;
    this.observedBytes = observedBytes;
    this.maxBytes = maxBytes;
  }
}

export class AcpConnectionClosedError extends Error {
  constructor(message = 'ACP connection closed') {
    super(message);
    this.name = 'AcpConnectionClosedError';
  }
}

export class AcpTimeoutError extends Error {
  readonly method: string;
  readonly timeoutMs: number;

  constructor(method: string, timeoutMs: number) {
    super(`ACP request timed out: ${method}`);
    this.name = 'AcpTimeoutError';
    this.method = method;
    this.timeoutMs = timeoutMs;
  }
}

export class AcpUnavailableError extends Error {
  readonly blocker: HarnessBlockerCode;

  constructor(blocker: HarnessBlockerCode, message = `Harness unavailable: ${blocker}`) {
    super(message);
    this.name = 'AcpUnavailableError';
    this.blocker = blocker;
  }
}
