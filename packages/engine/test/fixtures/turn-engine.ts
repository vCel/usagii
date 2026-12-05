/**
 * S2.23 process-test fixture (runner-only). Typed ports around the future
 * `startEngineRuntime` entry, a private synthetic client for credential
 * submission/audit, and a synthetic streaming HTTP transport. No real key is
 * ever passed by argv, env or stdio, and no bytes are printed.
 */

import { randomUUID } from 'node:crypto';

export type Route = 'fake' | 'openrouter';

export interface ChildHandle {
  readonly pid: number;
  readonly pipeName: string;
  readonly profilePath: string;
  kill(signal: 'SIGKILL'): Promise<void>;
  waitExit(): Promise<number | null>;
  closed(): Promise<void>;
}

export interface Row {
  readonly seq: string;
  readonly eventId: string;
  readonly turnId: string | null;
  readonly kind: string;
  readonly payload: Record<string, unknown>;
}

export interface Ack {
  readonly threadId: string;
  readonly turnId: string | null;
  readonly firstSeq: string;
  readonly lastSeq: string;
  readonly revision?: number;
}

export interface OpenPage {
  readonly rows: readonly Row[];
  readonly nextAfterSeq: string | null;
}

export interface RuntimePort {
  helloAck(): Promise<{ pid: number }>;
  createThread(title: string, commandId: string): Promise<Ack>;
  send(input: {
    threadId: string;
    commandId: string;
    prompt: string;
    presetId: 'builder' | 'reviewer';
    route: Route;
  }): Promise<Ack>;
  toggle(input: {
    threadId: string;
    turnId: string;
    commandId: string;
    itemId: string;
    expectedRevision: number;
    checked: boolean;
  }): Promise<Ack>;
  checkpoint(input: { threadId: string; turnId: string; commandId: string }): Promise<void>;
  open(input: { threadId: string; afterSeq: string | null; limit: number }): Promise<OpenPage>;
  stop(input: { threadId: string; turnId: string; commandId: string }): Promise<Ack>;
  quit(): Promise<void>;
}

export interface SyntheticHttpResponse {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly chunks: readonly string[];
}

export interface FetchCapture {
  readonly url: string;
  readonly authorization: string | null;
  readonly body: string;
}

export interface AuditSink {
  readonly name: string;
  bytes(): readonly Uint8Array[];
  emitted(): boolean;
}

export interface SyntheticClient {
  /** Installs a key only through the real private receiver, never argv/env/stdio. */
  submitPrivateKey(sentinel: string): Promise<{ accepted: boolean }>;
  fetchImpl(url: string, init?: Record<string, unknown>): Promise<SyntheticHttpResponse>;
  captures(): readonly FetchCapture[];
  /** Fixture-only checked writer; never a generic wire append. */
  redeliver(input: {
    commandId: string;
    threadId: string;
    turnId?: string;
    prompt?: string;
  }): Promise<Ack>;
  auditSinks(): readonly AuditSink[];
}

export interface SpawnOptions {
  readonly route: Route;
  readonly profilePath: string;
  readonly pipeName: string;
  readonly clockMs: number;
  readonly fetchImpl?: SyntheticClient['fetchImpl'];
}

export interface RuntimeModule {
  startEngineRuntime(
    options: SpawnOptions,
  ): Promise<{ child: ChildHandle; runtime: RuntimePort; client: SyntheticClient }>;
}

export const RUNTIME_MODULE_PATH = '../src/runtime/start-engine';
export const ENTRY_NAME = 'startEngineRuntime';

export function uniquePipeName(): string {
  return `\\\\.\\pipe\\usagii-turn-recovery-${randomUUID()}`;
}

/** Runner-only relocation paths; both must be valid or neither is used. */
export function relocatedPaths(): { production?: string; fixture?: string } {
  const production = process.env.USAGII_TEST_TURN_PRODUCTION_EXE;
  const fixture = process.env.USAGII_TEST_TURN_FIXTURE_EXE;
  if ((production && !fixture) || (!production && fixture)) {
    throw new Error('both relocation paths must be provided together');
  }
  return { production, fixture };
}

export function uniqueSentinel(): string {
  return `sk-synthetic-${randomUUID().replace(/-/g, '')}`;
}

export function silentSink(name: string): AuditSink {
  const chunks: Uint8Array[] = [];
  return {
    name,
    bytes: () => chunks,
    emitted: () => chunks.length > 0,
  };
}

/** Stable digest over ordered rows; no raw input is retained or printed. */
export async function rowsDigest(rows: readonly Row[]): Promise<string> {
  const canonical = JSON.stringify(
    rows.map(({ seq, eventId, turnId, kind, payload }) => ({
      seq,
      eventId,
      turnId,
      kind,
      payload,
    })),
  );
  const bytes = new TextEncoder().encode(canonical);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function containsBytes(haystack: readonly Uint8Array[], needle: Uint8Array): boolean {
  const target = Buffer.from(needle);
  return haystack.some((chunk) => Buffer.from(chunk).includes(target));
}

export function sentinelUtf16Bytes(sentinel: string): Uint8Array {
  return new Uint8Array(Buffer.from(sentinel, 'utf16le'));
}
