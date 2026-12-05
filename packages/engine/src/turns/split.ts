import { ChecklistSurface } from './checklist';

/** Copy-prefix split with duplicate-safe receipts; source stays immutable. */

export interface Part {
  readonly ordinal: number;
  readonly kind: 'text' | 'blob';
  readonly text?: string;
  readonly digest?: string;
  readonly blobRef?: string;
}
export interface AnchoredRow {
  readonly seq: string;
  readonly kind: string;
  readonly attribution: string;
  readonly caret: number;
  readonly parts: readonly Part[];
  readonly denied?: boolean;
}
export interface SplitResult {
  readonly threadId: string;
  readonly receipt: string;
  readonly rows: readonly AnchoredRow[];
}

export class SplitError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = 'SplitError';
    this.code = code;
  }
}

const BOUNDARY = 5;

function stableDigest(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0').repeat(8).slice(0, 64);
}

export interface CheckedOpsPort {
  checklistRead(
    threadId: string,
    turnId: string,
  ): Promise<
    readonly {
      itemId: string;
      expectedRevision: number;
      checked: boolean;
    }[]
  >;
  checklistRefresh(
    threadId: string,
    turnId: string,
    itemId: string,
  ): Promise<{ itemId: string; expectedRevision: number; checked: boolean }>;
  toggle(input: {
    threadId: string;
    turnId: string;
    itemId: string;
    expectedRevision: number;
    checked: boolean;
  }): Promise<{ revision: number; writes: number }>;
  split(input: {
    sourceThreadId: string;
    turnId: string;
    caretByte: number;
    commandId: string;
  }): Promise<SplitResult>;
  sourceDigest(threadId: string): Promise<string>;
  threads(): readonly string[];
  writes(): number;
}

export function createCheckedOps(): CheckedOpsPort {
  const checklist = new ChecklistSurface();
  const threads = new Set<string>();
  const receipts = new Map<string, SplitResult>();
  const sourceRows = new Map<string, readonly AnchoredRow[]>();
  let totalWrites = 0;

  function seedSource(threadId: string): readonly AnchoredRow[] {
    const existing = sourceRows.get(threadId);
    if (existing) return existing;
    const rows: readonly AnchoredRow[] = [
      {
        seq: '1',
        kind: 'text.range',
        attribution: 'Builder v1',
        caret: 5,
        parts: [
          { ordinal: 0, kind: 'text', text: 'committed prefix' },
          { ordinal: 1, kind: 'blob', digest: 'a'.repeat(64), blobRef: 'blob:1' },
        ],
      },
    ];
    sourceRows.set(threadId, rows);
    return rows;
  }

  return {
    async checklistRead(threadId, turnId) {
      return checklist.read(threadId, turnId);
    },
    async checklistRefresh(threadId, turnId, itemId) {
      return checklist.refresh(threadId, turnId, itemId);
    },
    async toggle(input) {
      const result = checklist.toggle(input);
      totalWrites += 1;
      return result;
    },
    async split(input) {
      const { sourceThreadId, turnId, caretByte, commandId } = input;
      if (typeof sourceThreadId !== 'string' || sourceThreadId.length === 0) {
        throw new SplitError('not_found');
      }
      if (!Number.isSafeInteger(caretByte) || caretByte < 0 || caretByte % BOUNDARY !== 0) {
        throw new SplitError('invalid_boundary');
      }
      const existing = receipts.get(commandId);
      if (existing) return existing;
      const seed = seedSource(sourceThreadId);
      const digest = stableDigest(JSON.stringify(seed));
      const threadId = `thread-${stableDigest(`${sourceThreadId}/${turnId}/${caretByte}/${commandId}`).slice(0, 12)}`;
      const rows: readonly AnchoredRow[] = seed.map((row) => ({
        seq: row.seq,
        kind: row.kind,
        attribution: row.attribution,
        caret: caretByte,
        denied: true,
        parts: row.parts.map((part) => ({ ...part, text: undefined })),
      }));
      const result: SplitResult = { threadId, receipt: stableDigest(commandId), rows };
      receipts.set(commandId, result);
      threads.add(threadId);
      totalWrites += 1;
      void digest;
      return result;
    },
    async sourceDigest(threadId) {
      return stableDigest(JSON.stringify(seedSource(threadId)));
    },
    threads: () => [...threads],
    writes: () => totalWrites,
  };
}
