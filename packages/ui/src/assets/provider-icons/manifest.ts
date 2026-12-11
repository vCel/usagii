/**
 * Single source of truth for every bundled provider / harness SVG mark in this directory.
 *
 * Adding an icon: drop the `.svg` here, add one entry below, then run
 * `bun scripts/gen-icon-provenance.ts` to regenerate `PROVENANCE.md`. `provider-icon-catalog.ts`,
 * `harness-icon-catalog.ts` and the asset URL map all derive from this file, and
 * `test/provider-icon-manifest.test.ts` fails if the SVGs, this manifest and `PROVENANCE.md` drift apart.
 *
 * Data only: no Vite or DOM imports, so the generator script and tests can load it under plain Bun.
 */

/** Where a group of SVG files was taken from, and under which license. */
export interface IconUpstream {
  readonly kind: 'lobe-icons' | 'orca';
  /** Human name used in `PROVENANCE.md`. */
  readonly name: string;
  /** Short owner name used in the license sentence of the trademark notice. */
  readonly shortName: string;
  readonly repo: string;
  /** Upstream commit the files were taken from, or `null` when it was not recorded at import time. */
  readonly commit: string | null;
  /** Branch the commit was the head of at fetch time, when recorded. */
  readonly ref?: string;
  /** Date the upstream was fetched (`YYYY-MM-DD`), when recorded. */
  readonly fetchedAt?: string;
  /** Path of the source file(s) inside the upstream repo. */
  readonly path: string;
  /** SPDX license identifier. Full text lives in `./LICENSE`. */
  readonly license: 'MIT';
  readonly copyright?: string;
}

export const LOBE_ICONS: IconUpstream = {
  kind: 'lobe-icons',
  name: 'LobeHub lobe-icons',
  shortName: 'LobeHub',
  repo: 'https://github.com/lobehub/lobe-icons',
  commit: '05260484d9f4de68f90cc87a634ae68fa4043efd',
  ref: 'master',
  fetchedAt: '2026-11-28',
  path: 'packages/static-svg/icons/<name>.svg',
  license: 'MIT',
  copyright: '(c) 2023 LobeHub',
};

export const ORCA: IconUpstream = {
  kind: 'orca',
  name: 'Stably AI Orca',
  shortName: 'Orca',
  repo: 'https://github.com/stablyai/orca',
  commit: null,
  path: 'src/renderer/src/components/agent/icons/agent-icon-glyphs.tsx',
  license: 'MIT',
};

export interface IconManifestEntry {
  /** `BUILTIN_PROVIDERS` provider id or `BUILTIN_HARNESS_MANIFESTS` harness id. */
  readonly id: string;
  readonly kind: 'provider' | 'harness';
  /** Monochrome `currentColor` SVG file name in this directory. */
  readonly file: string;
  /** Optional full-colour SVG file name in this directory (same upstream as `file`). */
  readonly colorFile?: string;
  /** Display name. */
  readonly label: string;
  /** Monochrome `#rrggbb` brand tint. */
  readonly tint: string;
  /** Trademark owner listed in `PROVENANCE.md`'s trademark notice. */
  readonly owner: string;
  readonly upstream: IconUpstream;
  /** Harness only: short ids (composer shorthands) that resolve to this entry. */
  readonly aliases?: readonly string[];
}

/** Ordered: providers in `BUILTIN_PROVIDERS` order, then harnesses. Catalog key order follows this list. */
export const ICON_MANIFEST: readonly IconManifestEntry[] = [
  // Providers (keyed by `BUILTIN_PROVIDERS` ids).
  {
    id: 'anthropic',
    kind: 'provider',
    file: 'anthropic.svg',
    label: 'Anthropic',
    tint: '#d97757',
    owner: 'Anthropic',
    upstream: LOBE_ICONS,
  },
  {
    id: 'openai',
    kind: 'provider',
    file: 'openai.svg',
    label: 'OpenAI',
    tint: '#10a37f',
    owner: 'OpenAI',
    upstream: LOBE_ICONS,
  },
  {
    id: 'google',
    kind: 'provider',
    file: 'gemini.svg',
    colorFile: 'gemini-color.svg',
    label: 'Google Gemini',
    tint: '#1a73e8',
    owner: 'Google',
    upstream: LOBE_ICONS,
  },
  {
    id: 'xai',
    kind: 'provider',
    file: 'xai.svg',
    label: 'xAI',
    tint: '#e6e6e6',
    owner: 'xAI',
    upstream: LOBE_ICONS,
  },
  {
    id: 'deepseek',
    kind: 'provider',
    file: 'deepseek.svg',
    label: 'DeepSeek',
    tint: '#4d6bfe',
    owner: 'DeepSeek',
    upstream: LOBE_ICONS,
  },
  {
    id: 'mistral',
    kind: 'provider',
    file: 'mistral.svg',
    label: 'Mistral',
    tint: '#fa520f',
    owner: 'Mistral AI',
    upstream: LOBE_ICONS,
  },
  {
    id: 'groq',
    kind: 'provider',
    file: 'groq.svg',
    label: 'Groq',
    tint: '#f55036',
    owner: 'Groq',
    upstream: LOBE_ICONS,
  },
  {
    id: 'openrouter',
    kind: 'provider',
    file: 'openrouter.svg',
    label: 'OpenRouter',
    tint: '#6467f2',
    owner: 'OpenRouter',
    upstream: LOBE_ICONS,
  },
  {
    id: 'ollama',
    kind: 'provider',
    file: 'ollama.svg',
    label: 'Ollama',
    tint: '#e6e6e6',
    owner: 'Ollama',
    upstream: LOBE_ICONS,
  },
  {
    id: 'lmstudio',
    kind: 'provider',
    file: 'lmstudio.svg',
    label: 'LM Studio',
    tint: '#7c6cf0',
    owner: 'LM Studio',
    upstream: LOBE_ICONS,
  },
  {
    id: 'claude-subscription',
    kind: 'provider',
    file: 'claude.svg',
    colorFile: 'claude-color.svg',
    label: 'Claude Subscription',
    tint: '#d97757',
    owner: 'Anthropic',
    upstream: LOBE_ICONS,
  },
  {
    id: 'chatgpt-subscription',
    kind: 'provider',
    file: 'openai.svg',
    label: 'ChatGPT Subscription',
    tint: '#10a37f',
    owner: 'OpenAI',
    upstream: LOBE_ICONS,
  },
  {
    id: 'gemini-subscription',
    kind: 'provider',
    file: 'gemini.svg',
    colorFile: 'gemini-color.svg',
    label: 'Gemini AI Plan',
    tint: '#1a73e8',
    owner: 'Google',
    upstream: LOBE_ICONS,
  },
  {
    id: 'grok-subscription',
    kind: 'provider',
    file: 'grok.svg',
    label: 'Grok Subscription',
    tint: '#e6e6e6',
    owner: 'xAI',
    upstream: LOBE_ICONS,
  },
  {
    id: 'github-copilot',
    kind: 'provider',
    file: 'githubcopilot.svg',
    label: 'GitHub Copilot',
    tint: '#e6e6e6',
    owner: 'GitHub',
    upstream: LOBE_ICONS,
  },
  {
    id: 'opencode-go',
    kind: 'provider',
    file: 'opencode.svg',
    label: 'OpenCode Go',
    tint: '#e6e6e6',
    owner: 'SST/OpenCode',
    upstream: LOBE_ICONS,
  },
  {
    id: 'bedrock',
    kind: 'provider',
    file: 'bedrock.svg',
    label: 'Amazon Bedrock',
    tint: '#ff9900',
    owner: 'Amazon Web Services',
    upstream: LOBE_ICONS,
  },
  {
    id: 'vertex',
    kind: 'provider',
    file: 'vertexai.svg',
    label: 'Google Vertex AI',
    tint: '#4285f4',
    owner: 'Google Cloud',
    upstream: LOBE_ICONS,
  },

  // Harnesses (keyed by `BUILTIN_HARNESS_MANIFESTS` ids).
  {
    id: 'claude-code',
    kind: 'harness',
    file: 'claudecode.svg',
    label: 'Claude Code',
    tint: '#d97757',
    owner: 'Anthropic',
    upstream: LOBE_ICONS,
    aliases: ['claude'],
  },
  {
    id: 'codex',
    kind: 'harness',
    file: 'codex.svg',
    label: 'OpenAI Codex',
    tint: '#e6e6e6',
    owner: 'OpenAI',
    upstream: LOBE_ICONS,
  },
  {
    id: 'gemini-cli',
    kind: 'harness',
    file: 'geminicli.svg',
    label: 'Gemini CLI',
    tint: '#1a73e8',
    owner: 'Google',
    upstream: LOBE_ICONS,
    aliases: ['gemini'],
  },
  {
    id: 'opencode',
    kind: 'harness',
    file: 'opencode.svg',
    label: 'OpenCode',
    tint: '#e6e6e6',
    owner: 'SST/OpenCode',
    upstream: LOBE_ICONS,
  },
  {
    id: 'pi',
    kind: 'harness',
    file: 'pi.svg',
    label: 'Pi Coding Agent',
    tint: '#e6e6e6',
    owner: 'Pi',
    upstream: LOBE_ICONS,
  },
  {
    id: 'oh-my-pi',
    kind: 'harness',
    file: 'oh-my-pi.svg',
    label: 'oh-my-pi',
    tint: '#a855f7',
    owner: 'Pi',
    upstream: ORCA,
    aliases: ['omp'],
  },
  {
    id: 'hermes',
    kind: 'harness',
    file: 'hermesagent.svg',
    label: 'Nous Hermes Agent',
    tint: '#f59e0b',
    owner: 'Nous Research',
    upstream: LOBE_ICONS,
  },
  {
    id: 'antigravity',
    kind: 'harness',
    file: 'antigravity.svg',
    label: 'Google Antigravity',
    tint: '#4285f4',
    owner: 'Google',
    upstream: LOBE_ICONS,
  },
  {
    id: 'command-code',
    kind: 'harness',
    file: 'commandcode.svg',
    label: 'CommandCode',
    tint: '#e6e6e6',
    owner: 'CommandCode',
    upstream: LOBE_ICONS,
  },
  {
    id: 'cursor-agent',
    kind: 'harness',
    file: 'cursor.svg',
    label: 'Cursor Agent',
    tint: '#e6e6e6',
    owner: 'Cursor',
    upstream: LOBE_ICONS,
    aliases: ['cursor'],
  },
  {
    id: 'copilot-cli',
    kind: 'harness',
    file: 'githubcopilot.svg',
    label: 'GitHub Copilot CLI',
    tint: '#e6e6e6',
    owner: 'GitHub',
    upstream: LOBE_ICONS,
    aliases: ['copilot'],
  },
  {
    id: 'grok-build',
    kind: 'harness',
    file: 'grok.svg',
    label: 'xAI Grok Build',
    tint: '#e6e6e6',
    owner: 'xAI',
    upstream: LOBE_ICONS,
  },
  {
    id: 'kimi-code',
    kind: 'harness',
    file: 'kimi.svg',
    label: 'Kimi Code',
    tint: '#e6e6e6',
    owner: 'Moonshot AI',
    upstream: LOBE_ICONS,
  },
  {
    id: 'qwen-code',
    kind: 'harness',
    file: 'qwen.svg',
    label: 'Qwen Code',
    tint: '#615ced',
    owner: 'Alibaba Qwen',
    upstream: LOBE_ICONS,
  },
  {
    id: 'goose',
    kind: 'harness',
    file: 'goose.svg',
    label: 'Goose',
    tint: '#e6e6e6',
    owner: 'Block',
    upstream: LOBE_ICONS,
  },
  {
    id: 'aider',
    kind: 'harness',
    file: 'aider.svg',
    label: 'Aider',
    tint: '#14b014',
    owner: 'Aider',
    upstream: ORCA,
  },
  // `factory-droid`, `auggie` and `blackbox` have no LobeHub mark and use the default glyph.
  {
    id: 'codebuddy-code',
    kind: 'harness',
    file: 'codebuddy.svg',
    label: 'CodeBuddy Code',
    tint: '#6c4dff',
    owner: 'Tencent',
    upstream: LOBE_ICONS,
    aliases: ['codebuddy', 'workbuddy'],
  },
  {
    id: 'mistral-vibe',
    kind: 'harness',
    file: 'mistral.svg',
    label: 'Mistral Vibe',
    tint: '#fa520f',
    owner: 'Mistral AI',
    upstream: LOBE_ICONS,
    aliases: ['vibe'],
  },
  {
    id: 'kilo',
    kind: 'harness',
    file: 'kilocode.svg',
    label: 'Kilo',
    tint: '#e6e6e6',
    owner: 'Kilo Code',
    upstream: LOBE_ICONS,
    aliases: ['kilocode'],
  },
  {
    id: 'cline',
    kind: 'harness',
    file: 'cline.svg',
    label: 'Cline',
    tint: '#e6e6e6',
    owner: 'Cline',
    upstream: LOBE_ICONS,
  },
  {
    id: 'kiro-cli',
    kind: 'harness',
    file: 'kiro.svg',
    label: 'Kiro CLI',
    tint: '#9046ff',
    owner: 'Amazon Web Services',
    upstream: LOBE_ICONS,
    aliases: ['kiro'],
  },
  {
    id: 'amp',
    kind: 'harness',
    file: 'amp.svg',
    label: 'Amp',
    tint: '#f34e3f',
    owner: 'Amp',
    upstream: LOBE_ICONS,
  },
  {
    id: 'qoder',
    kind: 'harness',
    file: 'qoder.svg',
    label: 'Qoder CLI',
    tint: '#2adb5c',
    owner: 'Qoder',
    upstream: LOBE_ICONS,
    aliases: ['qodercli'],
  },
  {
    id: 'devin',
    kind: 'harness',
    file: 'devin.svg',
    label: 'Devin',
    tint: '#21c19a',
    owner: 'Cognition',
    upstream: LOBE_ICONS,
  },
  {
    id: 'junie',
    kind: 'harness',
    file: 'junie.svg',
    label: 'JetBrains Junie',
    tint: '#47e054',
    owner: 'JetBrains',
    upstream: LOBE_ICONS,
  },
  {
    id: 'deepseek-harness',
    kind: 'harness',
    file: 'deepseek.svg',
    label: 'DeepSeek Harness',
    tint: '#4d6bfe',
    owner: 'DeepSeek',
    upstream: LOBE_ICONS,
    aliases: ['dsh'],
  },
];

/** Every SVG file name the manifest references (monochrome and colour variants), deduplicated. */
export function manifestAssetFiles(
  manifest: readonly IconManifestEntry[] = ICON_MANIFEST,
): string[] {
  const files = new Set<string>();
  for (const entry of manifest) {
    files.add(entry.file);
    if (entry.colorFile) files.add(entry.colorFile);
  }
  return [...files];
}
