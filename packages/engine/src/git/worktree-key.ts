import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { posix } from 'node:path';
import { classifyPath } from '../wsl/paths';

/**
 * @primitive WorktreeKey (`canonicalWorktreeKey` / `resolveCanonicalWorktreeKey` / `worktreeKeysOverlap` / `worktreeKeyContains`)
 * @invariants
 * - One canonical, `/`-separated key per worktree root, shared by turn admission, rewind
 *   reservations and checkpoint same-root checks: `\\?\C:\repo`, `C:/repo/` and `c:\repo` map to the
 *   same key; `\\?\UNC\srv\share` maps to `//srv/share`.
 * - Windows drive and UNC roots are resolved through `realpathSync` when the path exists (junctions,
 *   8.3 names) and case-folded; POSIX roots keep their case and are only resolved on POSIX hosts
 *   (on a Windows host a `/home/...` root belongs to a WSL distro). WSL UNC roots
 *   (`\\wsl$\<distro>\...`) become `wsl:<distro>:<linuxPath>` with the Linux path case kept; the
 *   synchronous helper resolves the Linux path lexically (never touching the share, which can boot
 *   a stopped distro), while `resolveCanonicalWorktreeKey` resolves WSL symlinks inside the bound
 *   distro for async admission and rewind reservations.
 * - Unclassifiable input falls back to a separator/trailing-slash normalisation, never throws.
 * - Overlap is segment-wise: a key overlaps itself and its ancestors/descendants
 *   (`c:/repo` vs `c:/repo/sub`), never a sibling with a shared prefix (`c:/repo` vs `c:/repo-wt`),
 *   so distinct linked worktrees stay separate.
 * @consumers `DurableChatService` (turn/subagent admission, rewind reservations, symbol rewind
 *   worktree check, legacy/shadow path coordinates), `CheckpointManager` (same-worktree downstream
 *   set), `packages/engine/test/durable-chat-pr6-rewind.test.ts`
 */
export function canonicalWorktreeKey(root: string): string {
  let classified: ReturnType<typeof classifyPath>;
  try {
    classified = classifyPath(root);
  } catch {
    return trimSlashes(root.replaceAll('\\', '/'));
  }
  switch (classified.kind) {
    case 'windows':
    case 'unc': {
      const resolved = tryRealpath(classified.path) ?? classified.path;
      // `realpathSync` may hand back a namespaced form again.
      let slash = resolved.replaceAll('\\', '/');
      if (/^\/\/[?.]\/UNC\//i.test(slash)) slash = `//${slash.slice(8)}`;
      else if (/^\/\/[?.]\/[A-Za-z]:\//.test(slash)) slash = slash.slice(4);
      return trimSlashes(slash).toLowerCase();
    }
    case 'wsl': {
      // Canonical Linux path within the distro, resolved lexically (`.`, `..`, repeated `/`; case
      // kept). Never touches the `\\wsl$` share: this runs synchronously on admission paths, and
      // reading the share can boot a stopped distro.
      const linuxPath = posix.normalize(classified.linuxPath);
      return `wsl:${classified.distro.toLowerCase()}:${trimSlashes(linuxPath) || '/'}`;
    }
    case 'posix': {
      const resolved = process.platform === 'win32' ? null : tryRealpath(classified.path);
      return trimSlashes(resolved ?? classified.path) || '/';
    }
  }
}

export type WslRealpathResolver = (distro: string, linuxPath: string) => Promise<string | null>;

/** Runs `wsl.exe <args>` without a shell; resolves its stdout, or `null` when it failed. */
export type WslExecRunner = (args: readonly string[]) => Promise<string | null>;

const defaultWslExecRunner: WslExecRunner = (args) => {
  if (process.platform !== 'win32') return Promise.resolve(null);
  return new Promise<string | null>((resolve) => {
    execFile('wsl.exe', [...args], { timeout: 3_000, windowsHide: true }, (err, stdout) =>
      resolve(err ? null : stdout),
    );
  });
};

/**
 * `wsl.exe` argv for resolving `linuxPath` inside `distro`. `--exec` runs `realpath` directly,
 * never through the distro's login shell (`--` would hand the joined line to that shell, so a
 * crafted path such as `/x;$(cmd)` would execute as the distro user); the path stays one argv
 * entry. Returns `null` for a non-absolute path (or a `-`-prefixed distro), so no value can be
 * parsed as an option; realpath gets no `--`, which busybox `realpath` rejects as a path.
 */
export function buildWslRealpathArgs(distro: string, linuxPath: string): string[] | null {
  if (!linuxPath.startsWith('/') || linuxPath.includes('\0') || distro.startsWith('-')) {
    return null;
  }
  return ['-d', distro, '--exec', 'realpath', linuxPath];
}

function createDefaultWslRealpath(run: WslExecRunner): WslRealpathResolver {
  return async (distro, linuxPath) => {
    const args = buildWslRealpathArgs(distro, linuxPath);
    if (!args) return null;
    const raw = (await run(args)) ?? '';
    // Strip only realpath's single `\n` record terminator: leading/trailing spaces (or a `\r`) are
    // part of the resolved directory name, and trimming them would change the key.
    const out = raw.endsWith('\n') ? raw.slice(0, -1) : raw;
    return out.startsWith('/') ? out : null;
  };
}

export interface ResolvedWorktreeKey {
  readonly key: string;
  readonly lexicalKey: string;
  /** Lowercased WSL distro name when `root` is a WSL path whose distro realpath could not be resolved. */
  readonly wslUnresolvedDistro?: string;
}

/**
 * @primitive resolveCanonicalWorktreeKeyDetailed (`packages/engine/src/git/worktree-key.ts`)
 * @invariants
 * - Returns `{ key, lexicalKey, wslUnresolvedDistro? }`: `key` resolves WSL directory symlinks
 *   inside the bound distro (`wsl.exe -d <distro> --exec realpath <linuxPath>` on Windows, or
 *   injectable `resolveWslRealpath` / `runWsl`), `lexicalKey` preserves the lexical
 *   `wsl:<distro>:<path>` form, and `wslUnresolvedDistro` is set whenever WSL realpath resolution
 *   fails.
 * - The Linux path is never shell-interpreted: `--exec` (no login shell) with the path as one argv
 *   entry; only absolute (`/`-leading) paths are probed, so the path can never be parsed as an
 *   option, and anything else fails closed as unresolved.
 * - Consumers enforcing rewind/writer exclusion (`DurableChatService`) must reserve both `key` and
 *   `lexicalKey`, and fail closed (`thread_busy`) against active turns, holds, or open rewind
 *   attempts in `wsl:<wslUnresolvedDistro>:` whenever `wslUnresolvedDistro` is present.
 * - Non-WSL paths resolve synchronously via `canonicalWorktreeKey` with zero WSL I/O.
 * @consumers `DurableChatService` (`isRewindBlocking`, `isDurableRewindBlocking`, `isWorktreeBusy`,
 *   `admitTurnLaunch`, `reserveRewindRoots`), `resolveCanonicalWorktreeKey`,
 *   `packages/engine/test/pr49-review-fixes.test.ts`
 */
export async function resolveCanonicalWorktreeKeyDetailed(
  root: string,
  options: {
    readonly distro?: string;
    readonly resolveWslRealpath?: WslRealpathResolver;
    /** Process boundary of the default resolver (tests inject a fake `wsl.exe`). */
    readonly runWsl?: WslExecRunner;
  } = {},
): Promise<ResolvedWorktreeKey> {
  let classified: ReturnType<typeof classifyPath>;
  try {
    classified = classifyPath(root);
  } catch {
    const fallback = trimSlashes(root.replaceAll('\\', '/'));
    return { key: fallback, lexicalKey: fallback };
  }
  if (classified.kind === 'wsl' || (classified.kind === 'posix' && options.distro)) {
    const distro = classified.kind === 'wsl' ? classified.distro : (options.distro as string);
    const distroLower = distro.toLowerCase();
    const rawLinux = classified.kind === 'wsl' ? classified.linuxPath : classified.path;
    const lexicalLinux = posix.normalize(rawLinux);
    const lexicalKey = `wsl:${distroLower}:${trimSlashes(lexicalLinux) || '/'}`;
    const resolver =
      options.resolveWslRealpath ??
      createDefaultWslRealpath(options.runWsl ?? defaultWslExecRunner);
    let resolved: string | null = null;
    try {
      resolved = await resolver(distro, rawLinux);
    } catch {
      resolved = null;
    }
    if (resolved?.startsWith('/')) {
      const linuxPath = posix.normalize(resolved);
      return { key: `wsl:${distroLower}:${trimSlashes(linuxPath) || '/'}`, lexicalKey };
    }
    return { key: lexicalKey, lexicalKey, wslUnresolvedDistro: distroLower };
  }
  const key = canonicalWorktreeKey(root);
  return { key, lexicalKey: key };
}

/**
 * @primitive resolveCanonicalWorktreeKey (`packages/engine/src/git/worktree-key.ts`)
 * @invariants Convenience wrapper returning `resolveCanonicalWorktreeKeyDetailed(...).key`;
 *   callers that need fail-closed rewind/writer exclusion on WSL resolution failure must use
 *   `resolveCanonicalWorktreeKeyDetailed`.
 * @consumers `DurableChatService` (`thread.send` / `turn.retry` launch key verification),
 *   `packages/engine/test/pr49-review-fixes.test.ts`
 */
export async function resolveCanonicalWorktreeKey(
  root: string,
  options: {
    readonly distro?: string;
    readonly resolveWslRealpath?: WslRealpathResolver;
    readonly runWsl?: WslExecRunner;
  } = {},
): Promise<string> {
  return (await resolveCanonicalWorktreeKeyDetailed(root, options)).key;
}

/** True when `a` and `b` are the same root or one is an ancestor directory of the other. */
export function worktreeKeysOverlap(a: string, b: string): boolean {
  return worktreeKeyContains(a, b) || worktreeKeyContains(b, a);
}

/** True when `inner` equals `outer` or lies (segment-wise) under it. */
export function worktreeKeyContains(outer: string, inner: string): boolean {
  if (outer === inner) return true;
  const prefix = outer.endsWith('/') ? outer : `${outer}/`;
  return inner.startsWith(prefix);
}

function trimSlashes(p: string): string {
  return p.replace(/\/+$/, '');
}

function tryRealpath(p: string): string | null {
  try {
    return realpathSync.native(p);
  } catch {
    return null;
  }
}
