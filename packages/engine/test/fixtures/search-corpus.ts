/** S2.29 test fixture: synthetic search corpus and local ports. No real provider/UI. */

export interface CorpusDoc {
  readonly sourceId: string;
  readonly threadId: string;
  readonly kind: 'turn' | 'checklist' | 'attachment';
  readonly title: string;
  readonly body: string;
  readonly archived: boolean;
  readonly owner: string;
  readonly secret?: boolean;
}

export interface SearchHit {
  readonly sourceId: string;
  readonly threadId: string;
  readonly seq: number;
  readonly caret: number;
  readonly excerpt: string;
}

export interface SearchPort {
  upsert(doc: CorpusDoc): void;
  remove(sourceId: string): void;
  rebuild(): void;
  query(text: string, owner: string, limit: number): readonly SearchHit[];
  timings(): { commonTermMs: number; broadPrefixMs: number };
}

/** One document per locale with a real substring to find, archived included. */
export const CORPUS: readonly CorpusDoc[] = [
  {
    sourceId: 'en-1',
    threadId: 'thread-en',
    kind: 'turn',
    title: 'Design review',
    body: 'The durable thread stores ordered turns and blobs.',
    archived: false,
    owner: 'profile-a',
  },
  {
    sourceId: 'en-2',
    threadId: 'thread-en-archived',
    kind: 'turn',
    title: 'Old note',
    body: 'An archived thread still contains the keyword anchor.',
    archived: true,
    owner: 'profile-a',
  },
  {
    sourceId: 'zh-hans-1',
    threadId: 'thread-zh-hans',
    kind: 'turn',
    title: '设计评审',
    body: '持久线程按顺序保存回合和附件。',
    archived: false,
    owner: 'profile-a',
  },
  {
    sourceId: 'zh-hant-1',
    threadId: 'thread-zh-hant',
    kind: 'turn',
    title: '設計評論',
    body: '持久執行緒依順序儲存回合與附件。',
    archived: false,
    owner: 'profile-a',
  },
  {
    sourceId: 'ja-1',
    threadId: 'thread-ja',
    kind: 'turn',
    title: '設計レビュー',
    body: '永続スレッドはターンと添付を順序どおり保存します。',
    archived: false,
    owner: 'profile-a',
  },
  {
    sourceId: 'secret-1',
    threadId: 'thread-secret',
    kind: 'attachment',
    title: 'Private issue',
    body: 'sk-private-secret-value must never be indexed',
    archived: false,
    owner: 'profile-a',
    secret: true,
  },
];

/** Deterministic CJK character segmentation shared by document and query. */
export function pretokenizeCjk(text: string): string {
  return [...text].join(' ');
}

export function safeDocument(doc: CorpusDoc): string {
  if (doc.secret) return '';
  return `${doc.title} ${doc.body}`;
}
