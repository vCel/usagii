import { ICON_MANIFEST } from '../assets/provider-icons/manifest';
import { PROVIDER_ICON_CATALOG, resolveBrandIconTint } from './provider-icon-catalog';

export type HarnessGlyphKind =
  | 'code'
  | 'zap'
  | 'terminal'
  | 'sparkles'
  | 'compass'
  | 'layers'
  | 'cpu';

export interface HarnessIconSpec {
  /** Bundled vendor SVG file name inside `src/assets/provider-icons/` when a real brand mark applies. */
  readonly assetPath?: string;
  /** Lucide fallback glyph when no vendor SVG applies (`direct`, `custom:*`, unknown). */
  readonly glyph?: HarnessGlyphKind;
  /** Brand tint `#rrggbb` or CSS variable token. */
  readonly tint: string;
}

const HARNESS_MANIFEST_ENTRIES = ICON_MANIFEST.filter((entry) => entry.kind === 'harness');

/**
 * Real monochrome vendor SVG marks for all 16 built-in harnesses, derived from the harness entries of
 * `assets/provider-icons/manifest.ts`. Kept separate from `PROVIDER_ICON_CATALOG` so the provider
 * catalog preserves exact 1:1 parity with `BUILTIN_PROVIDERS`.
 */
export const HARNESS_ICON_CATALOG: Readonly<Record<string, HarnessIconSpec>> = Object.fromEntries(
  HARNESS_MANIFEST_ENTRIES.map((entry) => [entry.id, { assetPath: entry.file, tint: entry.tint }]),
);

const HARNESS_ALIASES: Readonly<Record<string, string>> = Object.fromEntries(
  HARNESS_MANIFEST_ENTRIES.flatMap((entry) =>
    (entry.aliases ?? []).map((alias) => [alias, entry.id] as const),
  ),
);

const OPENROUTER_ICON = PROVIDER_ICON_CATALOG.openrouter;

const EXTRA_HARNESS_ICONS: Readonly<Record<string, HarnessIconSpec>> = {
  ...(OPENROUTER_ICON
    ? { openrouter: { assetPath: OPENROUTER_ICON.assetPath, tint: OPENROUTER_ICON.tint } }
    : {}),
  direct: { glyph: 'zap', tint: 'var(--ura-fg-primary)' },
  'direct-api': { glyph: 'zap', tint: 'var(--ura-fg-primary)' },
  api: { glyph: 'zap', tint: 'var(--ura-fg-primary)' },
};

const DEFAULT_SPEC: HarnessIconSpec = { glyph: 'terminal', tint: 'var(--ura-fg-secondary)' };

export function canonicalHarnessIconId(harnessId: string): string {
  const key = harnessId.toLowerCase();
  return Object.hasOwn(HARNESS_ALIASES, key) ? (HARNESS_ALIASES[key] ?? key) : key;
}

export function getHarnessIconSpec(harnessId: string): HarnessIconSpec {
  const key = canonicalHarnessIconId(harnessId);
  if (Object.hasOwn(HARNESS_ICON_CATALOG, key)) {
    return HARNESS_ICON_CATALOG[key] ?? DEFAULT_SPEC;
  }
  if (Object.hasOwn(EXTRA_HARNESS_ICONS, key)) {
    return EXTRA_HARNESS_ICONS[key] ?? DEFAULT_SPEC;
  }
  return DEFAULT_SPEC;
}

export function harnessIconTint(spec: HarnessIconSpec): string {
  return spec.tint.startsWith('var(') ? spec.tint : resolveBrandIconTint(spec.tint);
}

/** Official install & sign-in CLI commands launched in Usagii's terminal when the user clicks Install / Connect. */
export interface HarnessCliCommands {
  readonly install?: string;
  readonly connect?: string;
}

const HARNESS_CLI_COMMANDS: Readonly<Record<string, HarnessCliCommands>> = {
  'claude-code': {
    install: 'npm install -g @anthropic-ai/claude-code',
    connect: 'claude auth login',
  },
  codex: {
    install: 'npm install -g @openai/codex',
    connect: 'codex login',
  },
  'gemini-cli': {
    install: 'npm install -g @google/gemini-cli',
    connect: 'gemini',
  },
  opencode: {
    install: 'npm install -g opencode-ai',
    connect: 'opencode auth login',
  },
  'copilot-cli': {
    install: 'npm install -g @github/copilot',
    connect: 'copilot login',
  },
  pi: {
    install: 'npm install -g @mariozechner/pi-coding-agent',
    connect: 'pi',
  },
  'oh-my-pi': {
    install: 'npm install -g @oh-my-pi/pi-coding-agent',
    connect: 'omp',
  },
  'cursor-agent': {
    connect: 'cursor-agent login',
  },
  antigravity: {
    connect: 'agy auth login',
  },
  'command-code': {
    connect: 'command-code',
  },
  'grok-build': {
    connect: 'grok',
  },
  'kimi-code': {
    connect: 'kimi login',
  },
  'qwen-code': {
    install: 'npm install -g @qwen-code/qwen-code',
    connect: 'qwen',
  },
  goose: {
    connect: 'goose configure',
  },
  hermes: {
    connect: 'hermes login',
  },
  aider: {
    install: 'pip install aider-chat',
    connect: 'aider',
  },
};

export function getHarnessCliCommands(harnessId: string): HarnessCliCommands {
  const key = canonicalHarnessIconId(harnessId);
  return Object.hasOwn(HARNESS_CLI_COMMANDS, key) ? (HARNESS_CLI_COMMANDS[key] ?? {}) : {};
}
