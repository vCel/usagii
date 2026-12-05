import { describe, expect, test } from 'bun:test';
import { type ComposerStoragePort, readComposerPreferences } from '../src/lib/composer-preferences';

const portWith = (value: unknown): ComposerStoragePort => ({
  load: () => JSON.stringify(value),
  save: () => {},
});

describe('readComposerPreferences: removed direct route', () => {
  test('a saved openrouter target resumes on a harness with no model or provider bound', () => {
    const prefs = readComposerPreferences(
      portWith({
        models: { openrouter: 'openai/gpt-5', 'acp:opencode': 'oc-model', fake: 'fake-v1' },
        providers: { openrouter: 'custom:acme', 'acp:opencode': 'custom:oc' },
        favorites: {
          [JSON.stringify(['openrouter', 'openai/gpt-5'])]: true,
          [JSON.stringify(['acp:opencode', 'oc-model'])]: true,
        },
        lastTarget: { route: 'openrouter', harnessId: 'openrouter' },
        defaultNewSession: { route: 'openrouter', modelId: 'openai/gpt-5' },
      }),
    );
    // No harness chosen yet: the chat session auto-selects the first available one.
    expect(prefs.lastTarget).toEqual({ route: 'acp', harnessId: null });
    expect(prefs.models).toEqual({ 'acp:opencode': 'oc-model', fake: 'fake-v1' });
    expect(prefs.providers).toEqual({ 'acp:opencode': 'custom:oc' });
    expect(Object.keys(prefs.favorites)).toEqual([JSON.stringify(['acp:opencode', 'oc-model'])]);
    expect(prefs.defaultNewSession).toBeUndefined();
  });

  test('a saved acp target and its choices are untouched', () => {
    const saved = {
      models: { 'acp:codex': 'gpt-5-codex' },
      providers: { 'acp:codex': 'custom:acme' },
      favorites: { [JSON.stringify(['acp:codex', 'gpt-5-codex'])]: true },
      effort: 'high',
      permission: 'read_only',
      harnessPicker: { order: ['codex'], hidden: [] },
      lastTarget: { route: 'acp', harnessId: 'codex' },
      defaultNewSession: {
        route: 'acp',
        harnessId: 'codex',
        modelId: 'gpt-5-codex',
        providerId: 'custom:acme',
      },
    };
    expect(readComposerPreferences(portWith(saved))).toEqual(saved as never);
  });
});
