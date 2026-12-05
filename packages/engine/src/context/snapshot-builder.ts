import type {
  ChecklistItem,
  ContextPin,
  SemanticSnapshot,
  TaskProgressRunSnapshot,
} from '@usagii/shared';
import type { HandoffSourceRow } from '../acp/handoff';
import type { LocalCache } from '../cache/local-cache';
import type { CompactionCheckpointRecord } from '../db/context-store';
import { parseUnifiedDiff } from '../git/diff-parser';
import { defaultGitExec, type GitExecFn } from '../git/service';
import { resolveGit, toProcessArgv } from '../git/which-git';
import { redactSensitiveText } from '../preview/trace-redaction';
import type { AstWorkingSetLedger } from './ast-ledger';
import type { TokenCounter } from './tokenizer';

export interface FailedCommandRecord {
  readonly command: string;
  readonly exitCode: number;
  readonly summary?: string;
}

export interface RevertedHunkRecord {
  readonly filePath: string;
  readonly header?: string;
  readonly reason?: string;
}

export interface SemanticSnapshotInput {
  readonly threadId: string;
  readonly turnId?: string;
  readonly pins?: readonly ContextPin[];
  readonly toolReferences?: readonly string[];
  readonly rows: readonly HandoffSourceRow[];
  readonly checklistItems?: readonly ChecklistItem[];
  readonly taskProgressRuns?: readonly TaskProgressRunSnapshot[];
  readonly failedCommands?: readonly FailedCommandRecord[];
  readonly revertedHunks?: readonly RevertedHunkRecord[];
  readonly worktreeRoot?: string;
  readonly distro?: string;
  readonly gitExec?: GitExecFn;
  readonly astLedger: AstWorkingSetLedger;
  readonly latestCheckpoint?: CompactionCheckpointRecord | null;
  readonly localCache?: LocalCache;
  readonly tokenCounter: TokenCounter;
  readonly targetFamily: string;
  readonly maxTokens?: number;
}

export interface SemanticSnapshotResult {
  readonly markdown: string;
  readonly estimatedTokens: number;
  readonly diffHash: string | null;
  readonly astFileCount: number;
  readonly doNotRetry: readonly string[];
  readonly snapshot: SemanticSnapshot;
}

export const SNAPSHOT_TOKEN_LIMIT = 1_999;
export const DO_NOT_RETRY_MAX_BULLETS = 3;
/** Byte cap for the snapshot's working-tree diff; larger diffs are cut and marked, never dropped. */
const SNAPSHOT_DIFF_MAX_BYTES = 48 * 1024;
const CORRECTION_CUE_RE =
  /\b(?:don't|do not|never|instead|stop using|reject|not that|actually use|switch to|avoid)\b/i;

function truncateMiddle(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const head = Math.floor(maxChars * 0.65);
  const tail = Math.max(0, maxChars - head - 18);
  return `${text.slice(0, head)}\n...[truncated]...\n${text.slice(text.length - tail)}`;
}

function normalizeConstraintBullet(raw: string): string {
  return redactSensitiveText(raw).replace(/\s+/g, ' ').trim().slice(0, 220);
}

function extractPinnedGoalAndCorrections(
  rows: readonly HandoffSourceRow[],
  extraFailedCommands: readonly FailedCommandRecord[] = [],
  extraRevertedHunks: readonly RevertedHunkRecord[] = [],
): {
  readonly goal: string;
  readonly corrections: readonly string[];
  readonly lastError: string | null;
  readonly doNotRetry: readonly string[];
} {
  const ordered = [...rows].sort((a, b) => {
    const ai = BigInt(a.seq);
    const bi = BigInt(b.seq);
    return ai < bi ? -1 : ai > bi ? 1 : 0;
  });

  let goal = '';
  const corrections: string[] = [];
  let lastTerminalFailed: string | null = null;
  const negativeCandidates: string[] = [];
  const callTitleById = new Map<string, string>();

  for (const row of ordered) {
    let payload: Record<string, unknown> = {};
    try {
      payload = JSON.parse(row.payloadJson) as Record<string, unknown>;
    } catch {
      continue;
    }

    if (row.kind === 'tool.call') {
      const id = typeof payload.toolCallId === 'string' ? payload.toolCallId : '';
      const title =
        typeof payload.title === 'string'
          ? payload.title.trim()
          : typeof payload.command === 'string'
            ? payload.command.trim()
            : '';
      if (id && title) callTitleById.set(id, title);
      continue;
    }

    if (row.kind === 'turn.started' && typeof payload.prompt === 'string') {
      const prompt = payload.prompt.trim();
      if (!prompt) continue;
      if (!goal) {
        goal = truncateMiddle(prompt, 600);
      } else if (CORRECTION_CUE_RE.test(prompt)) {
        corrections.push(truncateMiddle(prompt.replace(/\s+/g, ' '), 240));
      }
    } else if (row.kind === 'diff.hunk_reverted' || payload.action === 'revert_hunk') {
      const filePath = typeof payload.filePath === 'string' ? payload.filePath : 'modified file';
      const header = typeof payload.header === 'string' ? ` (${payload.header})` : '';
      const reason = typeof payload.reason === 'string' ? `: ${payload.reason}` : '';
      const bullet = normalizeConstraintBullet(
        `Reverted hunk in ${filePath}${header}${reason} — do not re-apply the reverted edit`,
      );
      if (bullet) negativeCandidates.push(bullet);
    } else if (row.kind === 'tool.update') {
      const status = typeof payload.status === 'string' ? payload.status : '';
      const exitCode = typeof payload.exitCode === 'number' ? payload.exitCode : undefined;
      const summary = typeof payload.summary === 'string' ? payload.summary.trim() : '';
      const callId = typeof payload.toolCallId === 'string' ? payload.toolCallId : '';
      const title =
        (typeof payload.command === 'string' && payload.command.trim()) ||
        (typeof payload.title === 'string' && payload.title.trim()) ||
        (callId ? callTitleById.get(callId) : undefined) ||
        'command';
      if (payload.reverted === true) {
        const filePath = typeof payload.filePath === 'string' ? payload.filePath : title;
        const bullet = normalizeConstraintBullet(
          `Reverted hunk in ${filePath}${summary ? `: ${summary}` : ''} — avoid repeating`,
        );
        if (bullet) negativeCandidates.push(bullet);
      } else if (status === 'failed' || (exitCode !== undefined && exitCode !== 0)) {
        lastTerminalFailed = truncateMiddle(
          redactSensitiveText(summary || `Tool failed (exit ${exitCode ?? 'non-zero'})`),
          500,
        );
        const exitSuffix = exitCode !== undefined ? ` (exit ${exitCode})` : ' (failed)';
        const detail = summary ? `: ${summary}` : '';
        const bullet = normalizeConstraintBullet(`Command "${title}"${exitSuffix}${detail}`);
        if (bullet) negativeCandidates.push(bullet);
      }
    }
  }

  for (const failed of extraFailedCommands) {
    if (failed.exitCode === 0) continue;
    const detail = failed.summary ? `: ${failed.summary}` : '';
    const bullet = normalizeConstraintBullet(
      `Command "${failed.command}" (exit ${failed.exitCode})${detail}`,
    );
    if (bullet) negativeCandidates.push(bullet);
  }

  for (const reverted of extraRevertedHunks) {
    const header = reverted.header ? ` (${reverted.header})` : '';
    const reason = reverted.reason ? `: ${reverted.reason}` : '';
    const bullet = normalizeConstraintBullet(
      `Reverted hunk in ${reverted.filePath}${header}${reason} — do not re-apply`,
    );
    if (bullet) negativeCandidates.push(bullet);
  }

  // Deduplicate keeping the most recent 3 distinct negative constraints.
  const deduped: string[] = [];
  const seen = new Set<string>();
  for (let i = negativeCandidates.length - 1; i >= 0; i -= 1) {
    const item = negativeCandidates[i];
    if (!item || seen.has(item)) continue;
    seen.add(item);
    deduped.unshift(item);
    if (deduped.length >= DO_NOT_RETRY_MAX_BULLETS) break;
  }

  return {
    goal,
    corrections: corrections.slice(-6),
    lastError: lastTerminalFailed,
    doNotRetry: deduped,
  };
}

function resolveGitArgv(worktreeRoot: string, distro?: string): string[] {
  try {
    return toProcessArgv(resolveGit(worktreeRoot, distro));
  } catch (err) {
    if (process.platform !== 'win32' && distro === undefined && worktreeRoot.startsWith('/')) {
      return ['git', '-C', worktreeRoot];
    }
    throw err;
  }
}

async function runAnnotatedGitDiff(input: {
  readonly threadId: string;
  readonly worktreeRoot?: string;
  readonly distro?: string;
  readonly gitExec: GitExecFn;
  readonly astLedger: AstWorkingSetLedger;
  readonly localCache?: LocalCache;
  readonly tokenCounter: TokenCounter;
}): Promise<{ readonly diffText: string; readonly diffHash: string | null }> {
  if (!input.worktreeRoot) {
    return { diffText: '', diffHash: null };
  }
  try {
    const argv = [
      ...resolveGitArgv(input.worktreeRoot, input.distro),
      'diff',
      '-U3',
      '--no-color',
      '--no-ext-diff',
      '--no-textconv',
      'HEAD',
      '--',
    ];
    const res = await input.gitExec(argv, {
      timeoutMs: 2_500,
      maxOutputBytes: SNAPSHOT_DIFF_MAX_BYTES,
      truncateOverflow: true,
    });
    if (res.exitCode !== 0 || !res.stdout.trim()) {
      return { diffText: '', diffHash: null };
    }
    // With `truncateOverflow` the head is already cut at a line boundary.
    const rawDiff = res.stdout;
    const truncatedNote = res.truncated
      ? `(diff truncated at ${SNAPSHOT_DIFF_MAX_BYTES / 1024} KB; later files are not listed)`
      : '';
    const diffHash = new Bun.CryptoHasher('sha256').update(rawDiff).digest('hex');
    const cacheKey = `diff:${input.threadId}:${input.worktreeRoot}:${diffHash}`;

    const computeAnnotated = async (): Promise<string> => {
      const files = parseUnifiedDiff(rawDiff);
      const chunks: string[] = [];
      let totalChars = 0;
      for (const file of files) {
        if (totalChars >= 3_600) {
          chunks.push(`... (${files.length - chunks.length} more files modified)`);
          break;
        }
        const fileHeader = `File: ${file.newPath} (+${file.addedCount} -${file.removedCount})`;
        const hunkLines: string[] = [fileHeader];
        for (const hunk of file.hunks.slice(0, 4)) {
          const sym = input.astLedger.annotateHunkSymbol(
            input.threadId,
            file.newPath,
            hunk.newStart,
            input.worktreeRoot,
          );
          const symSuffix = sym ? ` [${sym}]` : '';
          hunkLines.push(`${hunk.header}${symSuffix}`);
          for (const line of hunk.lines.slice(0, 12)) {
            if (line.kind === 'context' && hunk.lines.length > 8) continue;
            const prefix = line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' ';
            hunkLines.push(`${prefix}${redactSensitiveText(line.text)}`);
          }
        }
        const block = hunkLines.join('\n');
        chunks.push(block);
        totalChars += block.length;
      }
      if (truncatedNote) chunks.push(truncatedNote);
      return chunks.join('\n\n');
    };

    if (input.localCache) {
      const cached = await input.localCache.getOrCompute<string>({
        key: cacheKey,
        namespace: 'git_diff',
        ttlMs: 30 * 60 * 1000,
        estimateTokensSaved: (annotated) =>
          Math.max(
            0,
            input.tokenCounter.countTokens(rawDiff) - input.tokenCounter.countTokens(annotated),
          ),
        compute: computeAnnotated,
      });
      return { diffText: cached.value, diffHash };
    }

    return { diffText: await computeAnnotated(), diffHash };
  } catch {
    return { diffText: '', diffHash: null };
  }
}

/** @primitive SemanticSnapshotBuilder
 * @invariants Canonical serialization stays below 2,000 gpt-tokenizer tokens. Pins omitted
 * from the structured summary remain durable and are supplied separately to replay.
 * @consumers HandoffCompiler, BackgroundCompactor, Context Inspector
 */
export class SemanticSnapshotBuilder {
  async build(input: SemanticSnapshotInput): Promise<SemanticSnapshotResult> {
    const maxTokens = Math.min(input.maxTokens ?? SNAPSHOT_TOKEN_LIMIT, SNAPSHOT_TOKEN_LIMIT);
    await input.astLedger.rehydrateFromRows({
      threadId: input.threadId,
      rows: input.rows,
      worktreeRoot: input.worktreeRoot,
    });

    const extracted = extractPinnedGoalAndCorrections(
      input.rows,
      input.failedCommands,
      input.revertedHunks,
    );
    const goal = redactSensitiveText(extracted.goal);
    const corrections = extracted.corrections.map((value) => redactSensitiveText(value));
    const lastError = extracted.lastError ? redactSensitiveText(extracted.lastError) : null;
    const doNotRetry = [...extracted.doNotRetry];
    const { diffText, diffHash } = await runAnnotatedGitDiff({
      threadId: input.threadId,
      worktreeRoot: input.worktreeRoot,
      distro: input.distro,
      gitExec: input.gitExec ?? defaultGitExec,
      astLedger: input.astLedger,
      localCache: input.localCache,
      tokenCounter: input.tokenCounter,
    });

    const workingSet = redactSensitiveText(
      [
        input.astLedger.formatWorkingSet(input.threadId, 300, input.worktreeRoot),
        ...(input.toolReferences ?? []),
      ]
        .filter(Boolean)
        .join('\n'),
    );
    const astFileCount = input.astLedger.getFileCount(input.threadId, input.worktreeRoot);
    const checklistSummary = redactSensitiveText(
      (input.checklistItems ?? [])
        .map((item) => `- [${item.checked ? 'x' : ' '}] ${item.label}`)
        .join('\n'),
    );
    let branch = '';
    if (input.worktreeRoot) {
      try {
        const result = await (input.gitExec ?? defaultGitExec)(
          [
            ...resolveGitArgv(input.worktreeRoot, input.distro),
            'rev-parse',
            '--abbrev-ref',
            'HEAD',
          ],
          { timeoutMs: 2_500 },
        );
        if (result.exitCode === 0)
          branch = result.stdout.trim().split('\n')[0]?.slice(0, 256) ?? '';
      } catch {
        // Detached or unavailable repository: the rest of the snapshot is still useful.
      }
    }
    const latestTurn = input.rows.reduce<HandoffSourceRow | undefined>(
      (latest, row) =>
        row.kind === 'turn.started' &&
        row.turnId &&
        (!latest || BigInt(row.seq) > BigInt(latest.seq))
          ? row
          : latest,
      undefined,
    );
    const incompleteTaskRuns = (input.taskProgressRuns ?? [])
      .filter((run) => run.status !== 'completed')
      .slice(0, 16)
      .map((run) => ({
        ...run,
        label: redactSensitiveText(run.label).slice(0, 160),
        ...(run.nextStepLabel
          ? { nextStepLabel: redactSensitiveText(run.nextStepLabel).slice(0, 160) }
          : {}),
        ...(run.summary ? { summary: redactSensitiveText(run.summary).slice(0, 400) } : {}),
      }));
    const snapshot: SemanticSnapshot = {
      threadId: input.threadId,
      turnId: input.turnId ?? latestTurn?.turnId ?? 'no-turn',
      branch,
      gitDiffSummary: truncateMiddle(diffText, 2_400),
      workingSetSymbols: workingSet ? workingSet.split('\n') : [],
      checklistSummary: truncateMiddle(checklistSummary, 1_200),
      ...(incompleteTaskRuns.length > 0 ? { taskProgressRuns: incompleteTaskRuns } : {}),
      ...(lastError ? { lastError } : {}),
      ...(doNotRetry.length > 0 ? { doNotRetry } : {}),
      pinnedItems: [],
      totalTokens: 0,
    };
    const measureSnapshot = (): number => {
      // Include the budget field itself. Its digit width can change the count once; allow
      // enough passes to settle, then keep the conservative higher count rather than failing.
      let count = 0;
      for (let pass = 0; pass < 12; pass += 1) {
        count = input.tokenCounter.countTokens(JSON.stringify(snapshot));
        if (count === snapshot.totalTokens) return count;
        snapshot.totalTokens = count;
      }
      snapshot.totalTokens = Math.max(snapshot.totalTokens, count);
      return snapshot.totalTokens;
    };
    while (measureSnapshot() > SNAPSHOT_TOKEN_LIMIT) {
      if (snapshot.gitDiffSummary)
        snapshot.gitDiffSummary = snapshot.gitDiffSummary.slice(
          0,
          Math.floor(snapshot.gitDiffSummary.length / 2),
        );
      else if (snapshot.workingSetSymbols.length) snapshot.workingSetSymbols.pop();
      else if (snapshot.doNotRetry?.length) {
        snapshot.doNotRetry.shift();
        if (snapshot.doNotRetry.length === 0) delete snapshot.doNotRetry;
      } else if (snapshot.lastError) delete snapshot.lastError;
      else if (snapshot.checklistSummary)
        snapshot.checklistSummary = snapshot.checklistSummary.slice(
          0,
          Math.floor(snapshot.checklistSummary.length / 2),
        );
      else break; // Only required fields + live incomplete task runs remain; report real count rather than throwing.
    }
    const pins = [...(input.pins ?? [])].sort(
      (left, right) =>
        left.createdAt - right.createdAt ||
        (left.id < right.id ? -1 : left.id === right.id ? 0 : 1),
    );
    for (const pin of pins) {
      snapshot.pinnedItems.push(pin);
      if (measureSnapshot() > SNAPSHOT_TOKEN_LIMIT) {
        snapshot.pinnedItems.pop();
        measureSnapshot();
      }
    }

    const sections: Array<{
      readonly label: string;
      readonly body: string;
    }> = [];
    if (branch) sections.push({ label: 'Branch', body: branch });
    if (goal) {
      sections.push({ label: 'Pinned Goal', body: goal });
    }
    if (input.checklistItems && input.checklistItems.length > 0) {
      sections.push({
        label: 'Active Checklist',
        body: redactSensitiveText(
          input.checklistItems
            .map((item) => `- [${item.checked ? 'x' : ' '}] ${item.label}`)
            .join('\n'),
        ),
      });
    }
    if (incompleteTaskRuns.length > 0) {
      sections.push({
        label: 'Active Task Progress',
        body: incompleteTaskRuns
          .map((run) => {
            const next = run.nextStepLabel ? ` | Next: ${run.nextStepLabel}` : '';
            const detail = run.summary ? ` — ${run.summary}` : '';
            return `- ${run.label} (${run.currentStep}/${run.totalSteps}, ${run.status})${next}${detail}`;
          })
          .join('\n'),
      });
    }
    const keptDoNotRetry = snapshot.doNotRetry ?? [];
    if (keptDoNotRetry.length > 0) {
      sections.push({
        label: 'Do Not Retry',
        body: keptDoNotRetry.map((item) => `- ${item}`).join('\n'),
      });
    }
    if (corrections.length > 0) {
      sections.push({
        label: 'User Corrections & Rejected Approaches',
        body: corrections.map((c) => `- ${c}`).join('\n'),
      });
    }
    if (lastError) {
      sections.push({ label: 'Last Non-Zero Execution Error', body: lastError });
    }
    if (input.latestCheckpoint?.summaryMd) {
      sections.push({
        label: 'Prior Compaction Checkpoint',
        body: truncateMiddle(redactSensitiveText(input.latestCheckpoint.summaryMd), 1_800),
      });
    }
    if (workingSet) {
      sections.push({ label: 'AST Working Set', body: workingSet });
    }
    if (diffText) {
      sections.push({ label: 'Semantic Diff-Delta (git diff -U3)', body: diffText });
    }

    const renderedParts: string[] = [];
    let usedTokens = 0;
    for (const section of sections) {
      let block = `### ${section.label}\n${section.body}`;
      let cost = input.tokenCounter.countTokens(block, input.targetFamily) + 2;
      if (usedTokens + cost > maxTokens) {
        const remainingTokens = Math.max(0, maxTokens - usedTokens - 16);
        if (remainingTokens < 40) continue;
        const approxChars = remainingTokens * 3;
        block = `### ${section.label}\n${truncateMiddle(section.body, approxChars)}`;
        cost = input.tokenCounter.countTokens(block, input.targetFamily) + 2;
      }
      if (usedTokens + cost <= maxTokens) {
        renderedParts.push(block);
        usedTokens += cost;
      }
    }

    const markdown = renderedParts.join('\n\n');
    const estimatedTokens = input.tokenCounter.countTokens(markdown, input.targetFamily);
    return {
      markdown,
      estimatedTokens,
      diffHash,
      astFileCount,
      doNotRetry: snapshot.doNotRetry ?? [],
      snapshot,
    };
  }
}
