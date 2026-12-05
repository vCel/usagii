import type { WalkthroughItem } from '@usagii/shared';

export class WalkthroughStaleError extends Error {
  readonly code = 'stale_hunk';

  constructor(message = 'walkthrough hunk is stale') {
    super(message);
    this.name = 'WalkthroughStaleError';
  }
}

/** Links walkthrough explanations directly to exact candidate, hunk ID, patchHash, and expectedIndexVersion. */
export function buildWalkthroughItems(input: {
  readonly runId: string;
  readonly candidateId: string;
  readonly hunks: ReadonlyArray<{
    readonly filePath: string;
    readonly hunkId: string;
    readonly title: string;
    readonly explanation: string;
  }>;
  readonly patchHash: string;
  readonly expectedIndexVersion: string;
  readonly now: () => number;
}): WalkthroughItem[] {
  const ts = input.now();
  return input.hunks.map((h, i) => ({
    walkthroughId: `${input.candidateId}-wt-${i + 1}-${ts}`,
    runId: input.runId,
    candidateId: input.candidateId,
    filePath: h.filePath,
    hunkId: h.hunkId,
    patchHash: input.patchHash,
    expectedIndexVersion: input.expectedIndexVersion,
    title: h.title,
    explanation: h.explanation,
    stale: false,
    createdAt: ts,
  }));
}

/** Marks walkthrough items stale when either patchHash or indexVersion has drifted. */
export function evaluateWalkthroughFreshness(
  items: readonly WalkthroughItem[],
  currentPatchHash: string | null,
  currentIndexVersion: string | null,
): WalkthroughItem[] {
  return items.map((item) => ({
    ...item,
    stale: item.patchHash !== currentPatchHash || item.expectedIndexVersion !== currentIndexVersion,
  }));
}

/** Rejects staging against a stale walkthrough hunk. */
export function assertHunkNotStale(item: WalkthroughItem, currentIndexVersion: string): void {
  if (item.stale || item.expectedIndexVersion !== currentIndexVersion) {
    throw new WalkthroughStaleError('cannot stage hunk from stale walkthrough item');
  }
}
