import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';

/**
 * Single seam for reading files inside engine adapter code (R7, Invariant I5).
 * Tests mock this module with `mock.module` to verify the fake harness makes zero credential file reads.
 */
export function readTextFile(path: string): string {
  return readFileSync(path, 'utf8');
}

/**
 * Returns whether a path exists on disk.
 */
export function fileExists(path: string): boolean {
  return existsSync(path);
}

/**
 * Returns the byte size of the file at `path`.
 */
export function statFileSize(path: string): number {
  return statSync(path).size;
}

/**
 * Returns the names of immediate child directories inside `path`.
 */
export function listDirectories(path: string): string[] {
  return readdirSync(path, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
}
