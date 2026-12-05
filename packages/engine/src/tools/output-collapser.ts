/**
 * @primitive collapsePassingCheckOutput
 * @invariants
 * - Strips ANSI escape sequences via `Bun.stripANSI()`.
 * - Collapses verbose `exitCode === 0` test/typecheck/lint check outputs (`bun test`, `tsc`, `biome check`,
 *   `oxlint`, `vitest`, `jest`, `pytest`, `cargo test`, `go test`) into a concise 1-line receipt.
 * - Preserves `exitCode !== 0` outputs verbatim so failure stack traces and compiler diagnostics are never lost.
 * @consumers `WorktreeBroker`, `DurableChatService`, `context-handoff.test.ts`
 */

const CHECK_COMMAND_RE =
  /\b(?:bun\s+test|bun\s+run\s+(?:test|typecheck|lint|verify)|tsc\b|biome\s+check|oxlint\b|vitest\b|jest\b|pytest\b|cargo\s+(?:test|check|clippy)|go\s+test)\b/i;

// Fallback ANSI escape sequence matcher if Bun.stripANSI is unavailable in a non-Bun runtime.
const ESC = String.fromCharCode(0x1b);
const FALLBACK_ANSI_RE = new RegExp(`${ESC}(?:[@-Z\\\\-_]|\\[[0-?]*[ -/]*[@-~])`, 'g');

export function stripAnsiSafe(
  text: string,
  bunRuntime: { stripANSI?: (input: string) => string } | null | undefined = (
    globalThis as { Bun?: { stripANSI?: (input: string) => string } }
  ).Bun,
): string {
  if (bunRuntime && typeof bunRuntime.stripANSI === 'function') {
    return bunRuntime.stripANSI(text);
  }
  return text.replace(FALLBACK_ANSI_RE, '');
}

export interface CollapseCheckOutputInput {
  readonly command: string;
  readonly args?: readonly string[];
  readonly exitCode: number | null;
  readonly output: string;
  readonly stripAnsi?: (text: string) => string;
}

export interface CollapseCheckOutputResult {
  readonly collapsed: boolean;
  readonly output: string;
  readonly exitCode: number | null;
  readonly savedChars: number;
}

function extractCheckSummaryMetric(stripped: string): string | null {
  const lines = stripped
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;

  // Prefer bun test / biome / tsc summary lines when present.
  const passLine = lines.find((line) => /\b\d+\s+pass\b/i.test(line));
  const failLine = lines.find((line) => /\b\d+\s+fail\b/i.test(line));
  const durationLine = lines.find((line) => /Ran\s+\d+\s+tests?/i.test(line));
  if (passLine || durationLine) {
    return [passLine, failLine, durationLine].filter(Boolean).join(' | ').slice(0, 180);
  }

  const checkedFilesLine = lines.find((line) => /\bChecked\s+\d+\s+files?\b/i.test(line));
  if (checkedFilesLine) return checkedFilesLine.slice(0, 180);

  const last = lines.at(-1);
  return last ? last.slice(0, 180) : null;
}

export function collapsePassingCheckOutput(
  input: CollapseCheckOutputInput,
): CollapseCheckOutputResult {
  const fullCommand = [input.command, ...(input.args ?? [])].join(' ').trim();

  // Never collapse non-zero failures: keep full error output verbatim.
  if (input.exitCode !== 0) {
    return {
      collapsed: false,
      output: input.output,
      exitCode: input.exitCode,
      savedChars: 0,
    };
  }

  const stripped = (input.stripAnsi ?? stripAnsiSafe)(input.output);
  if (!CHECK_COMMAND_RE.test(fullCommand)) {
    return {
      collapsed: false,
      output: stripped,
      exitCode: 0,
      savedChars: Math.max(0, input.output.length - stripped.length),
    };
  }

  const metric = extractCheckSummaryMetric(stripped);
  const receipt = metric
    ? `[check passed (exit 0): ${fullCommand} — ${metric}]`
    : `[check passed (exit 0): ${fullCommand} — clean]`;

  return {
    collapsed: true,
    output: receipt,
    exitCode: 0,
    savedChars: Math.max(0, input.output.length - receipt.length),
  };
}
