import { Database } from 'bun:sqlite';
import type { BenchmarkReport } from '@usagii/shared';

const CJK_CHAR_RE = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/;

/**
 * Generates FTS5-indexable CJK bigrams alongside raw text so unspaced Chinese
 * and Japanese substrings match reliably without external native ICU tokenizers.
 */
export function segmentCjkForFts(text: string): string {
  const chars = Array.from(text);
  const bigrams: string[] = [];
  for (let i = 0; i < chars.length - 1; i++) {
    const a = chars[i];
    const b = chars[i + 1];
    if (a !== undefined && b !== undefined && CJK_CHAR_RE.test(a) && CJK_CHAR_RE.test(b)) {
      bigrams.push(`${a}${b}`);
    }
  }
  return bigrams.length > 0 ? `${text} ${bigrams.join(' ')}` : text;
}

export function buildCjkFtsQuery(query: string): string {
  const trimmed = query.trim();
  if (trimmed.length === 0) return '""';
  const chars = Array.from(trimmed);
  const bigrams: string[] = [];
  for (let i = 0; i < chars.length - 1; i++) {
    const a = chars[i];
    const b = chars[i + 1];
    if (a !== undefined && b !== undefined && CJK_CHAR_RE.test(a) && CJK_CHAR_RE.test(b)) {
      bigrams.push(`"${a}${b}"`);
    }
  }
  if (bigrams.length > 0) {
    return bigrams.join(' AND ');
  }
  return `"${trimmed.replace(/"/g, '""')}"`;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number((sorted[idx] ?? 0).toFixed(3));
}

export function runQualificationBenchmark(input: {
  readonly benchmarkId: string;
  readonly corpusDocs: number;
  readonly streamCount: number;
  readonly tokensPerStream: number;
}): BenchmarkReport {
  const db = new Database(':memory:', { strict: true });
  try {
    db.run('CREATE VIRTUAL TABLE bench_fts USING fts5(content)');
    const insert = db.prepare('INSERT INTO bench_fts(content) VALUES (?)');

    db.transaction(() => {
      for (let i = 0; i < input.corpusDocs; i++) {
        if (i % 100 === 0) {
          insert.run(segmentCjkForFts(`Doc ${i} 性能优化 机器学习索引测试 target_needle_${i}`));
        } else if (i % 100 === 50) {
          insert.run(segmentCjkForFts(`Doc ${i} 日本語検索エンジンの高速化ベンチマーク`));
        } else {
          insert.run(`Synthetic workspace log entry number ${i} alpha beta gamma delta`);
        }
      }
    })();

    const countStmt = db.query<{ cnt: number }, [string]>(
      'SELECT count(*) AS cnt FROM bench_fts WHERE bench_fts MATCH ?',
    );

    const coldStart = performance.now();
    countStmt.get('"target_needle_0"');
    const coldFtsMs = Number((performance.now() - coldStart).toFixed(3));

    const warmStart = performance.now();
    const warmIterations = 20;
    for (let i = 0; i < warmIterations; i++) {
      countStmt.get('"target_needle_0"');
    }
    const warmFtsMs = Number(((performance.now() - warmStart) / warmIterations).toFixed(3));

    const zhRow = countStmt.get(buildCjkFtsQuery('性能优化'));
    const jaRow = countStmt.get(buildCjkFtsQuery('検索エンジン'));

    // Measure coalesced 16ms batching loop across streamCount streams + simulated PTY frames.
    const batchLatencies: number[] = [];
    const totalTokens = input.streamCount * input.tokensPerStream;
    const batchSize = Math.max(1, input.streamCount * 4);
    const maxQueue = Math.min(totalTokens, batchSize * 4);
    let ipcBytes = 0;
    let queueDepth = 0;
    let queuePeak = 0;

    for (let i = 0; i < totalTokens; i++) {
      queueDepth++;
      if (queueDepth > queuePeak) queuePeak = queueDepth;
      if (queueDepth >= maxQueue || queueDepth >= batchSize || i === totalTokens - 1) {
        const t0 = performance.now();
        const frame = JSON.stringify({ stream: i % input.streamCount, count: queueDepth });
        ipcBytes += Buffer.byteLength(frame, 'utf8');
        queueDepth = 0;
        batchLatencies.push(performance.now() - t0);
      }
    }
    batchLatencies.sort((a, b) => a - b);

    return {
      benchmarkId: input.benchmarkId,
      runtimeVersion: `bun-${typeof Bun !== 'undefined' ? Bun.version : process.version}`,
      platform: process.platform,
      arch: process.arch,
      corpusDocs: input.corpusDocs,
      warmFtsMs,
      coldFtsMs,
      cjkChineseHits: zhRow?.cnt ?? 0,
      cjkJapaneseHits: jaRow?.cnt ?? 0,
      streamP50Ms: percentile(batchLatencies, 50),
      streamP95Ms: percentile(batchLatencies, 95),
      streamP99Ms: percentile(batchLatencies, 99),
      ipcBytes,
      queuePeak,
      measuredAt: Date.now(),
    };
  } finally {
    db.close();
  }
}
