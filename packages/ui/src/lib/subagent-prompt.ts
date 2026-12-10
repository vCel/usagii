import type { SendQueueMode } from '@usagii/shared';
import { createOrderedDraft, type OrderedDraftState } from './ordered-draft';

/** The slice of `ChatSession` needed to send a programmatic prompt without touching the draft. */
export interface SubagentPromptPort {
  readonly activeThreadId: () => string | null;
  readonly isTurnRunning: () => boolean;
  readonly currentDraft: () => OrderedDraftState;
  readonly updateCurrentDraft: (updater: (prev: OrderedDraftState) => OrderedDraftState) => void;
  readonly updateDraftForThread?: (
    threadId: string | null,
    updater: (prev: OrderedDraftState) => OrderedDraftState,
  ) => void;
  readonly sendCurrentDraft: () => Promise<unknown>;
  readonly sendMidStream: (mode: SendQueueMode, prompt: string) => Promise<boolean>;
}

const activePromptChains = new WeakMap<SubagentPromptPort, Promise<void>>();

/**
 * Sends `prompt` to the parent thread on behalf of a subagent action (Retry, follow-up). A running
 * turn is steered with the explicit text. Otherwise the composer has no explicit-text send path,
 * so the user's draft (text and attachments) is snapshotted, swapped for a draft holding only
 * `prompt`, sent, and restored afterwards (success or failure), so half-typed text and pending
 * attachments never leak into the subagent prompt.
 *
 * Concurrent calls on the same `port` are serialized so a second call never snapshots the first
 * call's injected prompt, and if the user types while awaiting, their new draft is preserved.
 */
export async function sendSubagentPrompt(port: SubagentPromptPort, prompt: string): Promise<void> {
  const prev = activePromptChains.get(port) ?? Promise.resolve();
  const run = prev
    .catch(() => undefined)
    .then(async () => {
      if (port.isTurnRunning()) {
        await port.sendMidStream('steer', prompt);
        return;
      }
      const threadId = port.activeThreadId();
      const snapshot = port.currentDraft();
      const injected = createOrderedDraft(prompt);
      const writeDraft = (updater: (prev: OrderedDraftState) => OrderedDraftState): void => {
        if (port.updateDraftForThread) {
          port.updateDraftForThread(threadId, updater);
        } else {
          port.updateCurrentDraft(updater);
        }
      };
      writeDraft(() => injected);
      try {
        await port.sendCurrentDraft();
      } finally {
        writeDraft((current) => {
          // Preserve edits the user typed mid-flight instead of clobbering them with `snapshot`.
          const isUnchangedOrCleared = current === injected || current.parts.length === 0;
          return isUnchangedOrCleared ? snapshot : current;
        });
      }
    });
  activePromptChains.set(port, run);
  await run;
}
