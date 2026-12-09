import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';

export type LineEnding = 'lf' | 'crlf';

/** Minimal fs surface (a subset of `WorktreeFsPort`), so the broker's port can be passed in. */
export interface LineEndingFs {
  readonly existsSync: (path: string) => boolean;
  readonly readFileSync: (path: string, encoding: 'utf8') => string;
  /**
   * When present, a config is read only if it is a regular file of at most
   * `EDITORCONFIG_MAX_BYTES` (a FIFO or device would block a synchronous read; a huge file would
   * be read in full before the parser's cap applies).
   */
  readonly statSync?: (path: string) => { size: number; isFile?: () => boolean };
  /** When present, rejects symbolic links before opening `.editorconfig`. */
  readonly lstatSync?: (path: string) => {
    size: number;
    isFile?: () => boolean;
    isSymbolicLink?: () => boolean;
  };
  /** When present, verifies each `.editorconfig` resolves inside the canonical worktree root. */
  readonly realpathSync?: (path: string) => string;
}

/** Largest `.editorconfig` read from disk (UTF-8 bytes; 4 per char covers `EDITORCONFIG_MAX_CHARS`). */
const EDITORCONFIG_MAX_BYTES = 256 * 1024;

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

/** Max NFA states and pattern/path lengths for bounded-cost `.editorconfig` glob matching. */
const MAX_GLOB_CHARS = 512;
const MAX_NFA_STATES = 512;
const MAX_MATCH_PATH_CHARS = 4096;

interface CharRange {
  readonly lo: number;
  readonly hi: number;
}

type NfaState =
  | { readonly op: 'char'; readonly ch: string; next: number }
  | { readonly op: 'any'; next: number }
  | { readonly op: 'any_non_slash'; next: number }
  | {
      readonly op: 'class';
      readonly negated: boolean;
      readonly ranges: readonly CharRange[];
      next: number;
    }
  | { readonly op: 'split'; a: number; b: number }
  | { readonly op: 'accept' };

function matchGlob(glob: string, text: string): boolean {
  if (glob.length > MAX_GLOB_CHARS || text.length > MAX_MATCH_PATH_CHARS) return false;
  const compiled = compileGlob(glob);
  if (!compiled) return false;
  const { states, start } = compiled;
  const n = states.length;
  let current = new Uint8Array(n);
  let next = new Uint8Array(n);
  const stack: number[] = [];

  const addEpsilon = (set: Uint8Array, initial: number): void => {
    if (initial < 0 || set[initial]) return;
    stack.push(initial);
    while (stack.length > 0) {
      const idx = stack.pop() as number;
      if (idx < 0 || set[idx]) continue;
      set[idx] = 1;
      const st = states[idx];
      if (st?.op === 'split') {
        if (st.a >= 0 && !set[st.a]) stack.push(st.a);
        if (st.b >= 0 && !set[st.b]) stack.push(st.b);
      }
    }
  };

  addEpsilon(current, start);
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] as string;
    const code = ch.charCodeAt(0);
    next.fill(0);
    let anyActive = false;
    for (let s = 0; s < n; s += 1) {
      if (!current[s]) continue;
      const st = states[s];
      if (!st || st.op === 'accept' || st.op === 'split') continue;
      let matched = false;
      if (st.op === 'char') matched = st.ch === ch;
      else if (st.op === 'any') matched = true;
      else if (st.op === 'any_non_slash') matched = ch !== '/';
      else if (st.op === 'class') {
        let inSet = false;
        for (const r of st.ranges) {
          if (code >= r.lo && code <= r.hi) {
            inSet = true;
            break;
          }
        }
        matched = st.negated ? !inSet : inSet;
      }
      if (matched) {
        addEpsilon(next, st.next);
        anyActive = true;
      }
    }
    if (!anyActive) return false;
    const tmp = current;
    current = next;
    next = tmp;
  }

  for (let s = 0; s < n; s += 1) {
    if (current[s] && states[s]?.op === 'accept') return true;
  }
  return false;
}

function compileGlob(glob: string): { readonly states: NfaState[]; readonly start: number } | null {
  if (glob.length > MAX_GLOB_CHARS) return null;
  const states: NfaState[] = [];
  const push = (state: NfaState): number | null => {
    if (states.length >= MAX_NFA_STATES) return null;
    states.push(state);
    return states.length - 1;
  };

  interface Fragment {
    readonly start: number;
    readonly outs: number[];
  }

  const patch = (outs: readonly number[], target: number): void => {
    for (const idx of outs) {
      const s = states[idx];
      if (!s || s.op === 'accept') continue;
      if (s.op === 'split') {
        if (s.a === -1) s.a = target;
        if (s.b === -1) s.b = target;
      } else {
        s.next = target;
      }
    }
  };

  let pos = 0;

  const parseClass = (): Fragment | null => {
    pos += 1;
    let negated = false;
    if (pos < glob.length && (glob[pos] === '!' || glob[pos] === '^')) {
      negated = true;
      pos += 1;
    }
    const ranges: CharRange[] = [];
    let closed = false;
    while (pos < glob.length) {
      if (glob[pos] === ']' && ranges.length > 0) {
        pos += 1;
        closed = true;
        break;
      }
      let ch = glob[pos] as string;
      pos += 1;
      if (ch === '\\' && pos < glob.length) {
        ch = glob[pos] as string;
        pos += 1;
      }
      if (pos + 1 < glob.length && glob[pos] === '-' && glob[pos + 1] !== ']') {
        pos += 1;
        let endCh = glob[pos] as string;
        pos += 1;
        if (endCh === '\\' && pos < glob.length) {
          endCh = glob[pos] as string;
          pos += 1;
        }
        const lo = ch.charCodeAt(0);
        const hi = endCh.charCodeAt(0);
        ranges.push(lo <= hi ? { lo, hi } : { lo: hi, hi: lo });
      } else {
        const code = ch.charCodeAt(0);
        ranges.push({ lo: code, hi: code });
      }
    }
    if (!closed) return null;
    const idx = push({ op: 'class', negated, ranges, next: -1 });
    return idx === null ? null : { start: idx, outs: [idx] };
  };

  const parseSeq = (inBrace: boolean): Fragment | null => {
    let start = -1;
    let outs: number[] = [];

    const append = (frag: Fragment): void => {
      if (start === -1) {
        start = frag.start;
        outs = [...frag.outs];
      } else {
        patch(outs, frag.start);
        outs = [...frag.outs];
      }
    };

    while (pos < glob.length) {
      const ch = glob[pos] as string;
      if (inBrace && (ch === ',' || ch === '}')) break;

      if (ch === '*') {
        let isDouble = false;
        while (pos < glob.length && glob[pos] === '*') {
          if (pos + 1 < glob.length && glob[pos + 1] === '*') isDouble = true;
          pos += 1;
        }
        const splitIdx = push({ op: 'split', a: -1, b: -1 });
        const stepIdx = push(
          isDouble ? { op: 'any', next: -1 } : { op: 'any_non_slash', next: -1 },
        );
        if (splitIdx === null || stepIdx === null) return null;
        (states[splitIdx] as { op: 'split'; a: number; b: number }).a = stepIdx;
        (states[stepIdx] as { next: number }).next = splitIdx;
        append({ start: splitIdx, outs: [splitIdx] });
      } else if (ch === '?') {
        pos += 1;
        const idx = push({ op: 'any_non_slash', next: -1 });
        if (idx === null) return null;
        append({ start: idx, outs: [idx] });
      } else if (ch === '[') {
        const saved = pos;
        const cls = parseClass();
        if (cls) {
          append(cls);
        } else {
          pos = saved + 1;
          const idx = push({ op: 'char', ch: '[', next: -1 });
          if (idx === null) return null;
          append({ start: idx, outs: [idx] });
        }
      } else if (ch === '{') {
        const saved = pos;
        pos += 1;
        const branches: Fragment[] = [];
        let hasComma = false;
        let closed = false;
        while (pos < glob.length) {
          const branch = parseSeq(true);
          if (!branch) return null;
          branches.push(branch);
          if (pos < glob.length && glob[pos] === ',') {
            hasComma = true;
            pos += 1;
            continue;
          }
          if (pos < glob.length && glob[pos] === '}') {
            pos += 1;
            closed = true;
          }
          break;
        }
        if (!closed || !hasComma) {
          pos = saved + 1;
          const idx = push({ op: 'char', ch: '{', next: -1 });
          if (idx === null) return null;
          append({ start: idx, outs: [idx] });
        } else {
          let combined = branches[branches.length - 1] as Fragment;
          for (let i = branches.length - 2; i >= 0; i -= 1) {
            const left = branches[i] as Fragment;
            const splitIdx = push({ op: 'split', a: left.start, b: combined.start });
            if (splitIdx === null) return null;
            combined = { start: splitIdx, outs: [...left.outs, ...combined.outs] };
          }
          append(combined);
        }
      } else {
        let lit = ch;
        pos += 1;
        if (lit === '\\' && pos < glob.length) {
          lit = glob[pos] as string;
          pos += 1;
        }
        const idx = push({ op: 'char', ch: lit, next: -1 });
        if (idx === null) return null;
        append({ start: idx, outs: [idx] });
      }
    }

    if (start === -1) {
      const eps = push({ op: 'split', a: -1, b: -1 });
      if (eps === null) return null;
      return { start: eps, outs: [eps] };
    }
    return { start, outs };
  };

  const root = parseSeq(false);
  if (!root) return null;
  const acceptIdx = push({ op: 'accept' });
  if (acceptIdx === null) return null;
  patch(root.outs, acceptIdx);
  return { states, start: root.start };
}

function sectionMatches(section: string, relPath: string): boolean {
  if (!section.includes('/')) return matchGlob(section, basename(relPath));
  return matchGlob(section.replace(/^\//, ''), relPath);
}

/** `end_of_line` from one `.editorconfig` for `relPath`, plus whether the file declares `root = true`. */
function parseEditorconfig(
  text: string,
  relPath: string,
): { readonly eol: LineEnding | 'unset' | null; readonly root: boolean } {
  let section: string | null = null;
  let eol: LineEnding | 'unset' | null = null;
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
      else if (value === 'unset') eol = 'unset';
    }
  }
  return { eol, root };
}

function isOutsideRoot(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}

/**
 * @primitive resolveEditorconfigEol (`packages/engine/src/git/line-endings.ts`)
 * @invariants
 * - Resolves `end_of_line` for `absPath` from `.editorconfig` files between its directory and
 *   `rootDir` (inclusive): nearest matching section wins; `root = true` or an explicit matching
 *   `end_of_line = unset` stops the walk (returning `null` instead of inheriting parent configs).
 * - Never walks above `rootDir` (exact segment containment so sibling/hidden directories such as
 *   `..cache` stay inside the worktree).
 * - When `fs.lstatSync` is provided, rejects symlinked `.editorconfig` entries and non-regular or
 *   oversized (`> EDITORCONFIG_MAX_BYTES`) files; when `fs.realpathSync` is provided, verifies the
 *   resolved target stays under the canonical `rootDir`. Unreadable or unsafe configs are skipped.
 * @consumers `preferredLineEnding`, `WorktreeBroker.withPreservedLineEndings`,
 *   `packages/engine/test/checkpoints-worktrees.test.ts`, `packages/engine/test/pr49-review-fixes.test.ts`
 */
export function resolveEditorconfigEol(
  rootDir: string,
  absPath: string,
  fs: LineEndingFs,
): LineEnding | null {
  const root = resolve(rootDir);
  let canonicalRoot = root;
  if (fs.realpathSync) {
    try {
      canonicalRoot = resolve(fs.realpathSync(root));
    } catch {
      canonicalRoot = root;
    }
  }
  let dir = dirname(resolve(absPath));
  for (let depth = 0; depth < 64; depth += 1) {
    const rel = relative(dir, resolve(absPath)).split(sep).join('/');
    const candidate = resolve(dir, '.editorconfig');
    if (fs.existsSync(candidate)) {
      try {
        if (fs.lstatSync) {
          const lst = fs.lstatSync(candidate);
          if (
            lst.isSymbolicLink?.() ||
            (lst.isFile && !lst.isFile()) ||
            lst.size > EDITORCONFIG_MAX_BYTES
          ) {
            throw new Error('unsafe_editorconfig');
          }
        }
        if (fs.realpathSync) {
          const realCandidate = resolve(fs.realpathSync(candidate));
          if (isOutsideRoot(canonicalRoot, realCandidate)) {
            throw new Error('unsafe_editorconfig');
          }
        }
        if (fs.statSync) {
          const st = fs.statSync(candidate);
          if ((st.isFile && !st.isFile()) || st.size > EDITORCONFIG_MAX_BYTES) {
            throw new Error('unsafe_editorconfig');
          }
        }
        const parsed = parseEditorconfig(fs.readFileSync(candidate, 'utf8'), rel);
        if (parsed.eol === 'unset') return null;
        if (parsed.eol) return parsed.eol;
        if (parsed.root) return null;
      } catch {
        // Unreadable or out-of-worktree config: keep walking.
      }
    }
    if (dir === root) return null;
    const parent = dirname(dir);
    if (parent === dir || isOutsideRoot(root, parent)) return null;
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
