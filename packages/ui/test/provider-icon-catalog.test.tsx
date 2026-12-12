import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BUILTIN_HARNESS_MANIFESTS, BUILTIN_PROVIDERS } from '@usagii/shared';
import {
  getHarnessCliCommands,
  getHarnessIconSpec,
  HARNESS_ICON_CATALOG,
} from '../src/lib/harness-icon-catalog';
import { getProviderIcon, PROVIDER_ICON_CATALOG } from '../src/lib/provider-icon-catalog';

const ASSET_DIR = fileURLToPath(new URL('../src/assets/provider-icons/', import.meta.url));
const PROVENANCE_PATH = `${ASSET_DIR}PROVENANCE.md`;

const UNSAFE_PATTERNS: readonly { readonly name: string; readonly pattern: RegExp }[] = [
  { name: 'script element', pattern: /<script/i },
  { name: 'event-handler attribute', pattern: /\son[a-z]+\s*=/i },
  {
    name: 'external reference',
    pattern: /(?:href|src)\s*=\s*["']?\s*(?:https?:|\/\/)|url\(\s*["']?(?:https?:|\/\/)/i,
  },
  { name: 'entity declaration', pattern: /<!ENTITY/i },
];

/** Built-in providers with no MIT-licensed vendor mark (none in LobeHub or Orca); they use the default Plug glyph. */
const UNCOVERED_PROVIDER_IDS = new Set(['tokenharbor', 'openkodo', 'experiential-labs']);

describe('provider icon catalog', () => {
  test('covers every built-in provider from the shared catalog', () => {
    const ids = BUILTIN_PROVIDERS.map((p) => p.providerId).filter(
      (id) => !UNCOVERED_PROVIDER_IDS.has(id),
    );
    expect(Object.keys(PROVIDER_ICON_CATALOG).sort()).toEqual([...ids].sort());
  });

  test('maps Google, Vertex and subscription built-ins to their vendor marks, other ids by name', () => {
    expect(PROVIDER_ICON_CATALOG.google?.assetPath).toBe('gemini.svg');
    expect(PROVIDER_ICON_CATALOG.vertex?.assetPath).toBe('vertexai.svg');
    expect(PROVIDER_ICON_CATALOG['claude-subscription']?.assetPath).toBe('claude.svg');
    expect(PROVIDER_ICON_CATALOG['chatgpt-subscription']?.assetPath).toBe('openai.svg');
    expect(PROVIDER_ICON_CATALOG['gemini-subscription']?.assetPath).toBe('gemini.svg');
    expect(PROVIDER_ICON_CATALOG['grok-subscription']?.assetPath).toBe('grok.svg');
    expect(PROVIDER_ICON_CATALOG['github-copilot']?.assetPath).toBe('githubcopilot.svg');
    expect(PROVIDER_ICON_CATALOG['opencode-go']?.assetPath).toBe('opencode.svg');
    const mapped = new Set([
      'google',
      'vertex',
      'claude-subscription',
      'chatgpt-subscription',
      'gemini-subscription',
      'grok-subscription',
      'github-copilot',
      'opencode-go',
    ]);
    for (const { providerId } of BUILTIN_PROVIDERS) {
      if (mapped.has(providerId) || UNCOVERED_PROVIDER_IDS.has(providerId)) continue;
      expect(PROVIDER_ICON_CATALOG[providerId]?.assetPath).toBe(`${providerId}.svg`);
    }
  });

  test('every entry names an asset file that exists, has a provenance row and a tint', () => {
    const provenance = readFileSync(PROVENANCE_PATH, 'utf8');
    for (const [id, entry] of Object.entries(PROVIDER_ICON_CATALOG)) {
      expect(existsSync(`${ASSET_DIR}${entry.assetPath}`)).toBe(true);
      expect(provenance).toContain(entry.assetPath);
      expect(entry.tint, `${id} tint`).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  test('getProviderIcon returns the catalog entry for a built-in id', () => {
    expect(getProviderIcon('anthropic')).toEqual(PROVIDER_ICON_CATALOG.anthropic ?? null);
  });

  test('getProviderIcon returns null for an unknown id, never another vendor mark', () => {
    expect(getProviderIcon('unknown-vendor')).toBeNull();
    expect(getProviderIcon('')).toBeNull();
    expect(getProviderIcon('constructor')).toBeNull();
    expect(getProviderIcon('toString')).toBeNull();
  });

  test('no asset contains a script, an event-handler attribute or an external reference', () => {
    for (const entry of Object.values(PROVIDER_ICON_CATALOG)) {
      const svg = readFileSync(`${ASSET_DIR}${entry.assetPath}`, 'utf8');
      for (const { name, pattern } of UNSAFE_PATTERNS) {
        expect(pattern.test(svg), `${entry.assetPath} contains ${name}`).toBe(false);
      }
    }
  });
});

/** Built-in harnesses with no MIT-licensed vendor mark (none in LobeHub or Orca); they use the default glyph. */
const HARNESSES_WITHOUT_VENDOR_MARK = new Set(['factory-droid', 'auggie', 'blackbox']);

describe('harness icon & CLI login catalog', () => {
  test('every built-in harness manifest resolves to its own verified vendor SVG file and provenance row', () => {
    const provenance = readFileSync(PROVENANCE_PATH, 'utf8');
    const manifestIds = BUILTIN_HARNESS_MANIFESTS.map((m) => m.harnessId);
    expect(Object.keys(HARNESS_ICON_CATALOG).sort()).toEqual(
      manifestIds.filter((id) => !HARNESSES_WITHOUT_VENDOR_MARK.has(id)).sort(),
    );

    for (const { harnessId } of BUILTIN_HARNESS_MANIFESTS) {
      const spec = getHarnessIconSpec(harnessId);
      if (HARNESSES_WITHOUT_VENDOR_MARK.has(harnessId)) {
        expect(spec.assetPath, `${harnessId} unexpectedly has a mark`).toBeUndefined();
        expect(spec.glyph, `${harnessId} glyph`).toBe('terminal');
        continue;
      }
      expect(spec.assetPath, `${harnessId} missing assetPath`).toBeDefined();
      const assetPath = spec.assetPath ?? '';
      expect(existsSync(`${ASSET_DIR}${assetPath}`), `${assetPath} missing`).toBe(true);
      expect(provenance).toContain(assetPath);
      expect(spec.tint, `${harnessId} tint`).toMatch(/^#[0-9a-f]{6}$/i);

      const svg = readFileSync(`${ASSET_DIR}${assetPath}`, 'utf8');
      for (const { name, pattern } of UNSAFE_PATTERNS) {
        expect(pattern.test(svg), `${assetPath} contains ${name}`).toBe(false);
      }
    }
  });

  test('short composer aliases and OpenRouter resolve to real vendor SVGs and official CLI login commands', () => {
    expect(getHarnessIconSpec('claude').assetPath).toBe('claudecode.svg');
    expect(getHarnessIconSpec('gemini').assetPath).toBe('geminicli.svg');
    expect(getHarnessIconSpec('cursor').assetPath).toBe('cursor.svg');
    expect(getHarnessIconSpec('copilot').assetPath).toBe('githubcopilot.svg');
    expect(getHarnessIconSpec('omp').assetPath).toBe('oh-my-pi.svg');
    expect(getHarnessIconSpec('opencode').assetPath).toBe('opencode.svg');
    expect(getHarnessIconSpec('pi').assetPath).toBe('pi.svg');
    expect(getHarnessIconSpec('openrouter').assetPath).toBe('openrouter.svg');

    expect(getHarnessCliCommands('claude-code').connect).toBe('claude auth login');
    expect(getHarnessCliCommands('codex').connect).toBe('codex login');
    expect(getHarnessCliCommands('opencode').connect).toBe('opencode auth login');
    expect(getHarnessCliCommands('copilot-cli').connect).toBe('copilot login');
    expect(getHarnessCliCommands('pi').connect).toBe('pi');

    // Adapter installs also install the vendor CLI their Connect command runs.
    expect(getHarnessCliCommands('claude-code').install?.split(' ')).toContain(
      '@anthropic-ai/claude-code',
    );
    expect(getHarnessCliCommands('codex').install?.split(' ')).toContain('@openai/codex');
    expect(getHarnessCliCommands('pi').install?.split(' ')).toContain(
      '@earendil-works/pi-coding-agent',
    );
  });
});
