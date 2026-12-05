import { encode } from 'gpt-tokenizer';

const TEXT_ENCODING = { disallowedSpecial: new Set<string>() };

export type ProviderFamily = 'anthropic' | 'openai' | 'google' | 'local' | 'other';

export interface FamilyInferenceInput {
  readonly route?: 'fake' | 'openrouter' | 'acp' | string | null;
  readonly harnessId?: string | null;
  readonly modelId?: string | null;
  readonly providerId?: string | null;
}

const FENCE_RE = /```[\s\S]*?```/g;

/**
 * Infers the underlying model/provider family so same-provider model switches
 * (e.g. Claude Sonnet -> Opus) stay dormant while cross-provider transitions trigger lean handoff.
 */
export function inferProviderFamily(input: FamilyInferenceInput): string {
  const model = (input.modelId ?? '').trim().toLowerCase();
  const harness = (input.harnessId ?? '').trim().toLowerCase();
  const provider = (input.providerId ?? '').trim().toLowerCase();

  if (
    model.startsWith('anthropic/') ||
    model.includes('claude') ||
    harness === 'claude-code' ||
    provider.includes('anthropic')
  ) {
    return 'anthropic';
  }
  if (
    model.startsWith('openai/') ||
    model.startsWith('gpt-') ||
    /^o[134](?:$|-)/.test(model) ||
    harness === 'codex' ||
    provider.includes('openai')
  ) {
    return 'openai';
  }
  if (
    model.startsWith('google/') ||
    model.includes('gemini') ||
    harness === 'gemini-cli' ||
    harness === 'astra' ||
    harness === 'antigravity' ||
    provider.includes('google') ||
    provider.includes('gemini')
  ) {
    return 'google';
  }
  if (
    input.route === 'fake' ||
    provider.includes('ollama') ||
    provider.includes('local') ||
    model.startsWith('ollama/')
  ) {
    return 'local';
  }
  if (harness) {
    return `harness:${harness}`;
  }
  if (provider) {
    return `provider:${provider}`;
  }
  return input.route ? `route:${input.route}` : 'other';
}

/**
 * Estimates Anthropic/Claude token count using symbol-density heuristics:
 * ~2.5 chars/token on fenced code/JSON blocks and ~3.3 chars/token on prose.
 */
function estimateAnthropicDensityTokens(text: string): number {
  if (!text) return 0;
  let total = 0;
  let lastIndex = 0;
  for (const match of text.matchAll(FENCE_RE)) {
    const start = match.index ?? 0;
    if (start > lastIndex) {
      total += countProseAndInlineCode(text.slice(lastIndex, start));
    }
    const block = match[0];
    total += Math.ceil(block.length / 2.5);
    lastIndex = start + block.length;
  }
  if (lastIndex < text.length) {
    total += countProseAndInlineCode(text.slice(lastIndex));
  }
  return total;
}

function countProseAndInlineCode(segment: string): number {
  if (!segment) return 0;
  const trimmed = segment.trim();
  if (!trimmed) return 0;
  // Detect un-fenced JSON or dense symbol lines (>12% punctuation/braces/operators).
  let symbols = 0;
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment.charCodeAt(i);
    if (
      ch === 123 || // {
      ch === 125 || // }
      ch === 91 || // [
      ch === 93 || // ]
      ch === 40 || // (
      ch === 41 || // )
      ch === 58 || // :
      ch === 59 || // ;
      ch === 61 || // =
      ch === 60 || // <
      ch === 62 || // >
      ch === 47 || // /
      ch === 92 // \
    ) {
      symbols += 1;
    }
  }
  const density = symbols / segment.length;
  const charsPerToken = density >= 0.08 ? 2.5 : 3.3;
  return Math.ceil(segment.length / charsPerToken);
}

export class TokenCounter {
  countTokens(text: string, targetFamily = 'openai'): number {
    if (!text) return 0;
    const base = encode(text, TEXT_ENCODING).length;
    if (targetFamily === 'anthropic') {
      return Math.max(base, estimateAnthropicDensityTokens(text));
    }
    return base;
  }

  countMessages(
    messages: ReadonlyArray<{ readonly role: string; readonly content: string }>,
    targetFamily = 'openai',
  ): number {
    let total = 0;
    for (const msg of messages) {
      // +4 per message framing overhead (OpenAI/Anthropic envelope estimate)
      total += 4 + this.countTokens(msg.content, targetFamily);
    }
    return total;
  }
}
