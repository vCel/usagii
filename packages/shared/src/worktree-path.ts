/**
 * @primitive hasWorktreeRelativeShape (shared wire path predicate)
 * @invariants Pure, length-agnostic shape check for a worktree-relative path carried on the wire:
 * non-blank, no NUL byte, no leading `/` or `\` (so no POSIX-absolute, UNC or device path), no
 * drive prefix (`C:`), and no `..` segment under either separator. Byte-length bounds stay with
 * each schema's own `utf8Bytes`. Mirrored by `is_relative_worktree_path` in
 * `src-tauri/src/protocol.rs`; engines still contain every path with `resolveContainedPath`.
 * @consumers `relativeWorktreePath` (`turn-protocol.ts`, rewind frames), `gitRelativePathSchema`
 * (`git.ts`), `relPath` / `filePath` of `explorer.*`, `git.diff|log|blame|hunk.apply` and
 * `workspace.openExternal` (`m4-protocol.ts`).
 */
export function hasWorktreeRelativeShape(p: string): boolean {
  return (
    p.trim().length > 0 &&
    !p.includes('\0') &&
    !p.startsWith('/') &&
    !p.startsWith('\\') &&
    !/^[A-Za-z]:/.test(p) &&
    !p.split(/[\\/]/).includes('..')
  );
}
