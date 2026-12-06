import { basename, dirname, relative, resolve, sep } from 'node:path';

export type LineEnding = 'lf' | 'crlf';

/** Minimal fs surface (a subset of `WorktreeFsPort`), so the broker's port can be passed in. */
export interface LineEndingFs {
  readonly existsSync: (path: string) => boolean;
  readonly readFileSync: (path: string, encoding: 'utf8') => string;
}

/** Max `.editorconfig` bytes read per file. */
const EDITORCONFIG_MAX_CHARS = 64 * 1024;

/**
 * The dominant line ending of `text`: `null` with no line breaks, or when neither style holds a
 * clear (> 80%) majority (a mixed file is left as the writer sent it).
 */
export function detectLineEnding(text: string): LineEnding | null {
  const crlf = text.match(/\r\n/g)?.length ?? 0;
  const lf = (text.match(/\n/g)?.length ?? 0) - crlf;
  const total = crlf + lf;
  if (total === 0) return null;
  if (crlf / total > 0.8) return 'crlf';
  if (lf / total > 0.8) return 'lf';
  return null;
}

/** Rewrites every line break in `content` to `eol`. */
export function applyLineEnding(content: string, eol: LineEnding): string {
  const lf = content.replace(/\r\n/g, '\n');
  return eol === 'crlf' ? lf.replace(/\n/g, '\r\n') : lf;
}

/** `.editorconfig` section glob → RegExp (`*`, `**`, `?`, `{a,b}`, `{1..3}` unsupported → literal). */
function globToRegExp(glob: string): RegExp {
  let re = '';
  let inBraces = 0;
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i] as string;
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        re += '.*';
        i += 1;
      } else {
        re += '[^/]*';
      }
    } else if (ch === '?') {
      re += '[^/]';
    } else if (ch === '{') {
      inBraces += 1;
      re += '(?:';
    } else if (ch === '}' && inBraces > 0) {
      inBraces -= 1;
      re += ')';
    } else if (ch === ',' && inBraces > 0) {
      re += '|';
    } else if (ch === '[' || ch === ']') {
      re += ch;
    } else {
      re += ch.replace(/[.+^$()|\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${re}$`);
}

function sectionMatches(section: string, relPath: string): boolean {
  try {
    if (!section.includes('/')) return globToRegExp(section).test(basename(relPath));
    return globToRegExp(section.replace(/^\//, '')).test(relPath);
  } catch {
    return false;
  }
}

/** `end_of_line` from one `.editorconfig` for `relPath`, plus whether the file declares `root = true`. */
function parseEditorconfig(
  text: string,
  relPath: string,
): { readonly eol: LineEnding | null; readonly root: boolean } {
  let section: string | null = null;
  let eol: LineEnding | null = null;
  let root = false;
  for (const rawLine of text.slice(0, EDITORCONFIG_MAX_CHARS).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const header = /^\[(.+)\]$/.exec(line);
    if (header) {
      section = header[1] ?? null;
      continue;
    }
    const kv = /^([^=:]+)[=:](.*)$/.exec(line);
    if (!kv) continue;
    const key = (kv[1] ?? '').trim().toLowerCase();
    const value = (kv[2] ?? '').trim().toLowerCase();
    if (section === null) {
      if (key === 'root' && value === 'true') root = true;
      continue;
    }
    if (key === 'end_of_line' && sectionMatches(section, relPath)) {
      if (value === 'lf' || value === 'crlf') eol = value;
      else if (value === 'unset') eol = null;
    }
  }
  return { eol, root };
}

/**
 * Resolves `end_of_line` for `absPath` from `.editorconfig` files between its directory and
 * `rootDir` (inclusive); the nearest file wins and `root = true` stops the walk. Never reads
 * above `rootDir`; unreadable files are ignored.
 */
export function resolveEditorconfigEol(
  rootDir: string,
  absPath: string,
  fs: LineEndingFs,
): LineEnding | null {
  const root = resolve(rootDir);
  let dir = dirname(resolve(absPath));
  for (let depth = 0; depth < 64; depth += 1) {
    const rel = relative(dir, resolve(absPath)).split(sep).join('/');
    const candidate = resolve(dir, '.editorconfig');
    if (fs.existsSync(candidate)) {
      try {
        const parsed = parseEditorconfig(fs.readFileSync(candidate, 'utf8'), rel);
        if (parsed.eol) return parsed.eol;
        if (parsed.root) return null;
      } catch {
        // Unreadable config: keep walking.
      }
    }
    if (dir === root) return null;
    const parent = dirname(dir);
    if (parent === dir || relative(root, parent).startsWith('..')) return null;
    dir = parent;
  }
  return null;
}

/**
 * Line endings a write should use: the existing file's dominant style first (a CRLF file stays
 * CRLF when an agent sends LF), otherwise `.editorconfig` `end_of_line`, otherwise `null`
 * (write the content as sent).
 */
export function preferredLineEnding(input: {
  readonly rootDir: string;
  readonly absPath: string;
  readonly existing: string | null;
  readonly fs: LineEndingFs;
}): LineEnding | null {
  if (input.existing !== null) {
    const detected = detectLineEnding(input.existing);
    if (detected) return detected;
  }
  return resolveEditorconfigEol(input.rootDir, input.absPath, input.fs);
}
