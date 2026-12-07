import { realpathSync } from 'node:fs';
import { posix } from 'node:path';
import { classifyPath } from '../wsl/paths';

/**
 * @primitive WorktreeKey (`canonicalWorktreeKey` / `worktreeKeysOverlap` / `worktreeKeyContains`)
 * @invariants
 * - One canonical, `/`-separated key per worktree root, shared by turn admission, rewind
 *   reservations and checkpoint same-root checks: `\\?\C:\repo`, `C:/repo/` and `c:\repo` map to the
 *   same key; `\\?\UNC\srv\share` maps to `//srv/share`.
 * - Windows drive and UNC roots are resolved through `realpathSync` when the path exists (junctions,
 *   8.3 names) and case-folded; POSIX roots keep their case and are only resolved on POSIX hosts
 *   (on a Windows host a `/home/...` root belongs to a WSL distro). WSL UNC roots
 *   (`\\wsl$\<distro>\...`) become `wsl:<distro>:<linuxPath>` with the Linux path case kept; the
 *   Linux path is normalised within that distro (`.` / `..` / repeated `/`, lexically: the share
 *   is never read, since that can boot a stopped distro), so equivalent spellings share a key.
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
