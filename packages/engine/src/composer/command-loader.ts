import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, sep } from 'node:path';
import {
  type SlashCommandArgument,
  type SlashCommandDef,
  type SlashCommandSource,
  slashCommandDefSchema,
} from '@usagii/shared';

/** Where custom `/commands` and saved workflows are read from. */
export interface CommandRootSpec {
  readonly dir: string;
  readonly source: Extract<SlashCommandSource, 'custom' | 'workflow'>;
}

export interface LoadCommandsOptions {
  readonly worktreeRoot?: string;
  readonly userHomeDir?: string;
  readonly extraRoots?: readonly CommandRootSpec[];
  readonly maxFileBytes?: number;
}

const DEFAULT_MAX_COMMAND_BYTES = 64 * 1024;
const MAX_COMMANDS = 512;
const MAX_DEPTH = 3;

/** Repo roots first (they win on a name clash), then the user's home roots. */
export function resolveCommandRoots(options: LoadCommandsOptions = {}): CommandRootSpec[] {
  const roots: CommandRootSpec[] = [];
  if (options.worktreeRoot) {
    roots.push({ dir: join(options.worktreeRoot, '.usagii', 'commands'), source: 'custom' });
    roots.push({ dir: join(options.worktreeRoot, '.usagii', 'workflows'), source: 'workflow' });
  }
  const home = options.userHomeDir ?? homedir();
  roots.push({ dir: join(home, '.usagii', 'commands'), source: 'custom' });
  roots.push({ dir: join(home, '.usagii', 'workflows'), source: 'workflow' });
  return [...roots, ...(options.extraRoots ?? [])];
}

function unquote(value: string): string {
  const v = value.trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    return v.slice(1, -1);
  }
  return v;
}

/**
 * Parses the small YAML frontmatter subset command files use:
 * `description: …`, and `arguments:` as an inline list (`[file, focus]`), a block list of names
 * (`- file`) or a block list of maps (`- name: file` / `required: true` / `default: …`).
 */
export function parseCommandFrontmatter(raw: string): {
  readonly description?: string;
  readonly arguments: readonly SlashCommandArgument[];
  readonly body: string;
} {
  // Delimiters are whole `---` lines; the section between them may be empty (`---\n---\n`).
  const match = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/.exec(raw);
  if (!match) return { arguments: [], body: raw };
  const lines = (match[1] ?? '').split(/\r?\n/);
  let description: string | undefined;
  const args: Array<{ name: string; description?: string; required?: boolean; default?: string }> =
    [];
  let inArgs = false;
  for (const line of lines) {
    const top = /^([A-Za-z_-]+):\s*(.*)$/.exec(line);
    if (top) {
      const key = top[1] ?? '';
      const value = top[2] ?? '';
      inArgs = false;
      if (key === 'description') description = unquote(value);
      if (key === 'arguments' || key === 'args') {
        const inline = /^\[(.*)\]$/.exec(value.trim());
        if (inline) {
          for (const name of (inline[1] ?? '').split(',')) {
            const n = unquote(name);
            if (n) args.push({ name: n });
          }
        } else {
          inArgs = true;
        }
      }
      continue;
    }
    if (!inArgs) continue;
    const item = /^\s*-\s*(.*)$/.exec(line);
    if (item) {
      const rest = item[1] ?? '';
      const kv = /^([A-Za-z_-]+):\s*(.*)$/.exec(rest);
      if (kv && kv[1] === 'name') args.push({ name: unquote(kv[2] ?? '') });
      else if (!kv && rest.trim()) args.push({ name: unquote(rest) });
      continue;
    }
    const prop = /^\s+([A-Za-z_-]+):\s*(.*)$/.exec(line);
    const last = args.at(-1);
    if (prop && last) {
      const value = unquote(prop[2] ?? '');
      if (prop[1] === 'description') last.description = value;
      if (prop[1] === 'required') last.required = value === 'true';
      if (prop[1] === 'default') last.default = value;
    }
  }
  return {
    ...(description ? { description } : {}),
    arguments: args.filter((a) => /^[A-Za-z][\w-]{0,63}$/.test(a.name)),
    body: raw.slice(match[0].length),
  };
}

function walkMarkdown(dir: string, depth = 0): string[] {
  if (depth > MAX_DEPTH) return [];
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const name of entries.sort()) {
    if (name.startsWith('.')) continue;
    const full = join(dir, name);
    let st: ReturnType<typeof statSync>;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) out.push(...walkMarkdown(full, depth + 1));
    else if (st.isFile() && name.toLowerCase().endsWith('.md')) out.push(full);
  }
  return out;
}

/**
 * @primitive loadSlashCommands (custom `/commands` & saved workflows)
 * @invariants
 * - Reads `*.md` from `<worktree>/.usagii/{commands,workflows}` then `~/.usagii/{commands,workflows}`;
 *   nested folders namespace the command (`review/pr.md` -> `/review:pr`). Repo roots win a name clash.
 * - Every file is realpath-contained in its root, size-bounded and validated by
 *   `slashCommandDefSchema`; invalid files are skipped, never thrown.
 * - Frontmatter `arguments` become `argumentsSchema` (the composer's `$ARGUMENTS` parameter bar).
 * @consumers `ComposerMentionResolver` (`/` index), `packages/engine/test/composer-grammar-queue.test.ts`
 */
export function loadSlashCommands(options: LoadCommandsOptions = {}): SlashCommandDef[] {
  const maxBytes = options.maxFileBytes ?? DEFAULT_MAX_COMMAND_BYTES;
  const byName = new Map<string, SlashCommandDef>();
  for (const root of resolveCommandRoots(options)) {
    let realRoot: string;
    try {
      realRoot = realpathSync(root.dir);
    } catch {
      continue;
    }
    for (const file of walkMarkdown(realRoot)) {
      if (byName.size >= MAX_COMMANDS) break;
      let real: string;
      try {
        real = realpathSync(file);
        if (!real.startsWith(realRoot + sep)) continue;
        if (statSync(real).size > maxBytes) continue;
      } catch {
        continue;
      }
      const rel = relative(realRoot, real).replace(/\.md$/i, '');
      const parts = rel.split(sep);
      const name = parts.length > 1 ? `${parts.slice(0, -1).join('-')}:${parts.at(-1)}` : rel;
      // Case-insensitive like the picker's matching: repo `Review.md` shadows home `review.md`.
      const key = name.toLowerCase();
      if (byName.has(key)) continue;
      let parsed: ReturnType<typeof parseCommandFrontmatter>;
      try {
        parsed = parseCommandFrontmatter(readFileSync(real, 'utf8'));
      } catch {
        // Removed or unreadable since `statSync`: skip it, keep discovering the rest.
        continue;
      }
      const candidate = slashCommandDefSchema.safeParse({
        name,
        source: root.source,
        ...(parsed.description ? { description: parsed.description.slice(0, 400) } : {}),
        template: parsed.body.trim(),
        ...(parsed.arguments.length > 0 ? { argumentsSchema: parsed.arguments.slice(0, 16) } : {}),
      });
      if (candidate.success) byName.set(key, candidate.data);
    }
  }
  return [...byName.values()];
}
