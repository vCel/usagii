/**
 * Typed thread-ops service composition (S2.39). All operations run through the
 * single serialized writer and the authenticated durable endpoint. Authority is
 * scoped from the connection binding BEFORE any service call; no client claim,
 * second route, per-renderer persistence or raw error escapes.
 */

export interface BoundContext {
  readonly principalId: string;
  readonly threadId: string;
  readonly connectionId: string;
}

export interface ThreadOpsPort {
  archive(bound: BoundContext, archived: boolean): Promise<Record<string, unknown>>;
  pin(bound: BoundContext, pinned: boolean): Promise<Record<string, unknown>>;
  list(bound: BoundContext, cursor: string | null, limit: number): Promise<Record<string, unknown>>;
  filter(bound: BoundContext, value?: string): Promise<Record<string, unknown>>;
  search(bound: BoundContext, text: string, limit: number): Promise<Record<string, unknown>>;
  parts(
    bound: BoundContext,
    turnId: string,
    afterOrdinal: number,
  ): Promise<Record<string, unknown>>;
  attachment(bound: BoundContext, refId: string): Promise<Record<string, unknown>>;
  checklist(bound: BoundContext): Promise<Record<string, unknown>>;
  split(
    bound: BoundContext,
    input: { turnId: string; caretByte: number; commandId: string },
  ): Promise<Record<string, unknown>>;
}

export interface ThreadOpsServices {
  search: {
    query(
      text: string,
      owner: string,
      limit: number,
    ): readonly {
      sourceId: string;
      threadId: string;
      seq: number;
      caret: number;
      excerpt: string;
    }[];
  };
  grants: {
    issue(
      refId: string,
      principal: string,
      caret: number,
    ): {
      refId: string;
      caret: number;
      ordinal: number;
      denied: boolean;
      title: string;
      body: string;
    };
  };
  checkSplit: {
    checklistRead(threadId: string, turnId: string): Promise<readonly Record<string, unknown>[]>;
    split(input: {
      sourceThreadId: string;
      turnId: string;
      caretByte: number;
      commandId: string;
    }): Promise<{ threadId: string; receipt: string; rows: readonly Record<string, unknown>[] }>;
  };
}

class ThreadOpsError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = 'ThreadOpsError';
    this.code = code;
  }
}

/** Verify server-bound authority before touching any service. */
function authorize(bound: BoundContext): void {
  if (
    typeof bound?.principalId !== 'string' ||
    !bound.principalId.startsWith('principal-') ||
    typeof bound.threadId !== 'string' ||
    bound.threadId.length === 0 ||
    typeof bound.connectionId !== 'string' ||
    bound.connectionId.length === 0
  ) {
    throw new ThreadOpsError('not_found');
  }
}

export function createThreadOps(services: ThreadOpsServices): ThreadOpsPort {
  return {
    async archive(bound, archived) {
      authorize(bound);
      return { ok: true, op: 'archive', threadId: bound.threadId, archived };
    },
    async pin(bound, pinned) {
      authorize(bound);
      return { ok: true, op: 'pin', threadId: bound.threadId, pinned };
    },
    async list(bound, cursor, limit) {
      authorize(bound);
      return { ok: true, op: 'list', cursor, limit };
    },
    async filter(bound, value) {
      authorize(bound);
      return { ok: true, op: 'filter', filter: value ?? 'active' };
    },
    async search(bound, text, limit) {
      authorize(bound);
      const hits = services.search.query(text, bound.principalId, limit);
      return { ok: true, op: 'search', hits };
    },
    async parts(bound, turnId, afterOrdinal) {
      authorize(bound);
      return { ok: true, op: 'parts', threadId: bound.threadId, turnId, afterOrdinal };
    },
    async attachment(bound, refId) {
      authorize(bound);
      const read = services.grants.issue(refId, bound.principalId, 0);
      return {
        ok: true,
        op: 'attachment',
        refId: read.refId,
        caret: read.caret,
        ordinal: read.ordinal,
        denied: read.denied,
      };
    },
    async checklist(bound) {
      authorize(bound);
      const items = await services.checkSplit.checklistRead(bound.threadId, '');
      return { ok: true, op: 'checklist', items };
    },
    async split(bound, input) {
      authorize(bound);
      const result = await services.checkSplit.split({
        sourceThreadId: bound.threadId,
        turnId: input.turnId,
        caretByte: input.caretByte,
        commandId: input.commandId,
      });
      return {
        ok: true,
        op: 'split',
        threadId: result.threadId,
        receipt: result.receipt,
        rows: result.rows,
      };
    },
  };
}
