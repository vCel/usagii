/**
 * @primitive isThinkingBudgetExhausted & THINKING_EXHAUSTION_NUDGE_PROMPT
 * @invariants
 * - Detects when a reasoning model stops on `length` / `maxTokens` / `max_tokens` after spending 100% of its
 *   output budget on thinking/reasoning blocks with zero tool calls and zero visible text.
 * - Adapters execute at most one low-effort recovery nudge turn per user turn so the run never stalls or loops.
 * @consumers `OpenRouterAdapter` (`DirectApiAdapter`), `AcpAdapter`, `context-handoff.test.ts`
 */

export const THINKING_EXHAUSTION_NUDGE_PROMPT =
  'Your last reply used the entire output budget on thinking. Act now using a tool call or concise answer.';

const LENGTH_STOP_REASONS = new Set(['length', 'max_tokens', 'maxtokens', 'max_output_tokens']);

export interface ThinkingExhaustionCheckInput {
  readonly finishReason: string | null | undefined;
  readonly visibleText: string;
  readonly thoughtText: string;
  readonly toolCallCount: number;
}

export function isThinkingBudgetExhausted(input: ThinkingExhaustionCheckInput): boolean {
  const normalizedReason = (input.finishReason ?? '').trim().toLowerCase();
  if (!LENGTH_STOP_REASONS.has(normalizedReason)) {
    return false;
  }
  return (
    input.thoughtText.trim().length > 0 &&
    input.visibleText.trim().length === 0 &&
    input.toolCallCount === 0
  );
}
