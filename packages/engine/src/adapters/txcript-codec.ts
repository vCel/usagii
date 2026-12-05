export type ExternalSessionFormat = 'claude' | 'codex' | 'opencode' | 'cursor';

export interface ExternalSessionMessage {
  readonly role: 'user' | 'assistant' | 'system';
  readonly content: string;
  readonly timestamp?: number;
}

export interface ExternalSessionImportResult {
  readonly supported: boolean;
  readonly format: ExternalSessionFormat;
  readonly reason?: string;
  readonly messages: readonly ExternalSessionMessage[];
}

export interface ExternalSessionExportResult {
  readonly supported: boolean;
  readonly format: ExternalSessionFormat;
  readonly reason?: string;
  readonly payload?: string;
}

/**
 * Optional external CLI session codec seam (`txcript` WASM follow-up).
 * Keeps SQLite as the single source of truth while allowing non-destructive
 * import/export adapters to plug in without changing DurableChatService.
 */
export interface ExternalSessionCodec {
  importSession(input: {
    readonly format: ExternalSessionFormat;
    readonly rawPayload: string;
  }): Promise<ExternalSessionImportResult>;
  exportSession(input: {
    readonly format: ExternalSessionFormat;
    readonly threadId: string;
    readonly messages: readonly ExternalSessionMessage[];
  }): Promise<ExternalSessionExportResult>;
}

export class NoopTxcriptCodec implements ExternalSessionCodec {
  async importSession(input: {
    readonly format: ExternalSessionFormat;
    readonly rawPayload: string;
  }): Promise<ExternalSessionImportResult> {
    return {
      supported: false,
      format: input.format,
      reason: 'txcript_wasm_not_installed',
      messages: [],
    };
  }

  async exportSession(input: {
    readonly format: ExternalSessionFormat;
    readonly threadId: string;
    readonly messages: readonly ExternalSessionMessage[];
  }): Promise<ExternalSessionExportResult> {
    return {
      supported: false,
      format: input.format,
      reason: 'txcript_wasm_not_installed',
    };
  }
}
