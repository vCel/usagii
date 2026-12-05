/** Why a wire message was rejected. */
export type ProtocolErrorCode = 'malformed' | 'unsupported_version';

/** The single defined rejection for wire messages. Messages never echo payload values. */
export class ProtocolError extends Error {
  readonly code: ProtocolErrorCode;

  constructor(code: ProtocolErrorCode, message: string) {
    super(message);
    this.name = 'ProtocolError';
    this.code = code;
  }
}
