import type { LaunchResolution } from '../acp/registry';
import { buildSafeChildEnv, terminateProcessTree } from '../acp/transport/process-tree';

/** Hard cap for a headless one-shot subagent run. */
export const HEADLESS_PROMPT_TIMEOUT_MS = 600_000;
/** Captured stdout cap; the orchestrator bounds the envelope further (<= 1200 chars / 300 tokens). */
export const HEADLESS_PROMPT_MAX_OUTPUT_CHARS = 64_000;

export class HeadlessPromptError extends Error {
  readonly code:
    | 'headless_unsupported'
    | 'headless_cmd_shim'
    | 'headless_failed'
    | 'headless_timeout';

  constructor(code: HeadlessPromptError['code'], message: string) {
    super(message);
    this.name = 'HeadlessPromptError';
    this.code = code;
  }
}

/** True when the harness declares a one-shot headless prompt mode (e.g. Antigravity `agy -p`). */
export function supportsHeadlessPrompt(launch: LaunchResolution): boolean {
  return (launch.manifest.headlessPromptArgs?.length ?? 0) > 0;
}

/**
 * @primitive runHeadlessPrompt
 * @invariants
 * - Runs the harness's declared `headlessPromptArgs` (`{prompt}` substituted as ONE argv token,
 *   never through a shell) in `cwd` with the manifest's env allowlist only (`buildSafeChildEnv`),
 *   so vendor auth stays inside the official binary (no OAuth files are read, no accounts pooled).
 * - Refuses `.cmd` / `.bat` shims: Windows would route the prompt through `cmd.exe`, where prompt
 *   text could be parsed as shell syntax (`headless_cmd_shim`).
 * - Killed (process tree) on abort or after `timeoutMs`; an already-aborted signal never spawns.
 *   Returns trimmed stdout (capped).
 * - Used only as a read-only subagent fallback when the ACP route fails to start: no live tool
 *   stream, so `onBeforeToolCall` hooks cannot fire and the caller must not use it for writers.
 *   The orchestrator still runs the end-of-turn hook gate after it returns.
 * @consumers `DurableChatService` subagent worker (Antigravity fallback)
 */
export async function runHeadlessPrompt(input: {
  readonly launch: LaunchResolution;
  readonly prompt: string;
  readonly cwd: string;
  readonly baseEnv?: Readonly<Record<string, string | undefined>>;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}): Promise<string> {
  const template = input.launch.manifest.headlessPromptArgs;
  if (!template || template.length === 0) {
    throw new HeadlessPromptError(
      'headless_unsupported',
      `${input.launch.manifest.displayName} has no headless prompt mode.`,
    );
  }
  if (/\.(cmd|bat)$/i.test(input.launch.binaryPath)) {
    throw new HeadlessPromptError(
      'headless_cmd_shim',
      `${input.launch.manifest.displayName} resolved to a .cmd shim; headless prompts need the native executable.`,
    );
  }
  // An already-cancelled run never spawns the (up to 10-minute) process.
  if (input.signal?.aborted) return '';
  const args = template.map((token) => (token === '{prompt}' ? input.prompt : token));
  const env = buildSafeChildEnv(input.baseEnv ?? process.env, input.launch.envAllowlist);
  const proc = Bun.spawn([input.launch.binaryPath, ...args], {
    cwd: input.cwd,
    env: env as Record<string, string>,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  let timedOut = false;
  const kill = (): void => {
    void terminateProcessTree(proc.pid).catch(() => undefined);
  };
  const timer = setTimeout(() => {
    timedOut = true;
    kill();
  }, input.timeoutMs ?? HEADLESS_PROMPT_TIMEOUT_MS);
  input.signal?.addEventListener('abort', kill, { once: true });
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (timedOut) {
      throw new HeadlessPromptError('headless_timeout', 'Headless subagent run timed out.');
    }
    if (input.signal?.aborted) return stdout.trim().slice(0, HEADLESS_PROMPT_MAX_OUTPUT_CHARS);
    if (exitCode !== 0) {
      const detail = (stderr.trim() || stdout.trim()).split(/\r?\n/)[0]?.slice(0, 200) ?? '';
      throw new HeadlessPromptError(
        'headless_failed',
        `Headless run exited ${String(exitCode)}${detail ? `: ${detail}` : ''}`,
      );
    }
    return stdout.trim().slice(0, HEADLESS_PROMPT_MAX_OUTPUT_CHARS);
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener('abort', kill);
  }
}
