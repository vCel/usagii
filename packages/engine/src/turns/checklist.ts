/** Expected-revision checklist read/refresh over the single toggle mutation. */

export interface CheckItem {
  readonly itemId: string;
  readonly expectedRevision: number;
  readonly checked: boolean;
}

export class ChecklistError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = 'ChecklistError';
    this.code = code;
  }
}

/** One mutation path: toggle with an expected revision; refresh is read-only. */
export class ChecklistSurface {
  private readonly items = new Map<string, CheckItem>();
  private writeCount = 0;

  private key(threadId: string, turnId: string, itemId: string): string {
    return `${threadId}/${turnId}/${itemId}`;
  }

  read(threadId: string, turnId: string): readonly CheckItem[] {
    const prefix = `${threadId}/${turnId}/`;
    return [...this.items.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([, item]) => ({ ...item }));
  }

  refresh(threadId: string, turnId: string, itemId: string): CheckItem {
    const item = this.items.get(this.key(threadId, turnId, itemId));
    if (!item) return { itemId, expectedRevision: 0, checked: false };
    return { ...item };
  }

  toggle(input: {
    threadId: string;
    turnId: string;
    itemId: string;
    expectedRevision: number;
    checked: boolean;
  }): { revision: number; writes: number } {
    const key = this.key(input.threadId, input.turnId, input.itemId);
    const current = this.items.get(key) ?? {
      itemId: input.itemId,
      expectedRevision: 0,
      checked: false,
    };
    if (current.expectedRevision !== input.expectedRevision) {
      throw new ChecklistError('stale');
    }
    const next: CheckItem = {
      itemId: input.itemId,
      expectedRevision: input.expectedRevision + 1,
      checked: input.checked,
    };
    this.items.set(key, next);
    this.writeCount += 1;
    return { revision: next.expectedRevision, writes: this.writeCount };
  }

  writes(): number {
    return this.writeCount;
  }
}
