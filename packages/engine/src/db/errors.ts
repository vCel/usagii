/** Every database error code. Messages never contain row data. */
export type DbErrorCode =
  | 'unc'
  | 'wsl'
  | 'network'
  | 'unsupported_path'
  | 'wal_unavailable'
  | 'fts5_unavailable'
  | 'bad_migrations'
  | 'schema_too_new'
  | 'invalid_event'
  | 'journal_conflict'
  | 'not_found'
  | 'malformed'
  | 'corrupt'
  | 'thread_busy'
  | 'turn_not_running'
  | 'turn_not_retryable'
  | 'key_required'
  | 'draining'
  | 'worker_failed';

/** Explicit, typed database error (R5, AC4). */
export class DbError extends Error {
  readonly code: DbErrorCode;

  constructor(code: DbErrorCode, message: string) {
    super(message);
    this.name = 'DbError';
    this.code = code;
  }
}
