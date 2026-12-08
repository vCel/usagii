import './setup-dom';
import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
  type SubagentOrchestrationSettings,
} from '@usagii/shared';
import { createRoot, createSignal } from 'solid-js';
import { translate } from '../src/i18n/catalog';
import { bindSpawnSlashCommands } from '../src/lib/spawn-slash-commands';
import { createSlashCommandRegistry } from '../src/registries/slashCommandRegistry';

const flush = () => Bun.sleep(1);
const group = { id: 'commands', label: () => 'Commands', order: 0 };

describe('SlashCommandRegistry', () => {
  test('matches only a bare /token, ranks prefix before substring, resolves invocations', () => {
    const registry = createSlashCommandRegistry();
    registry.register({ id: 'rewind', command: 'rewind', group, run: () => true });
    registry.register({ id: 'spawn:explore', command: 'spawn:explore', group, acceptsArgs: true });
    registry.register({ id: 'spawn:docs-explorer', command: 'spawn:docs-explorer', group });

    expect(registry.match('hello')).toBeNull();
    expect(registry.match('@src/a.ts')).toBeNull();
    expect(registry.match('/spawn:explore find x')).toBeNull(); // args typed: menu closes
    expect(registry.match('/')?.map((m) => m.entry.id)).toEqual([
      'rewind',
      'spawn:explore',
      'spawn:docs-explorer',
    ]);
    const ex = registry.match('/ex') ?? [];
    expect(ex.map((m) => m.entry.id)).toEqual(['spawn:explore', 'spawn:docs-explorer']);
    expect(ex[0]?.highlight).toEqual([6, 8]);

    expect(registry.resolve('/REWIND')?.entry.id).toBe('rewind');
    expect(registry.resolve('/spawn:explore  find the bug\nnow')).toMatchObject({
      entry: { id: 'spawn:explore' },
      args: 'find the bug\nnow',
    });
    expect(registry.resolve('/unknown x')).toBeNull();
    expect(registry.resolve('say /rewind')).toBeNull();
  });

  test('hidden catch-alls resolve but never list; disposers only remove their own entry', () => {
    const registry = createSlashCommandRegistry();
    const disposeCatchAll = registry.register({
      id: 'spawn:*',
      command: 'spawn:',
      group,
      hidden: true,
      matchPrefix: true,
    });
    expect(registry.match('/spawn:')).toEqual([]);
    expect(registry.resolve('/spawn:nope task')?.entry.id).toBe('spawn:*');

    const first = registry.register({ id: 'x', command: 'x', group });
    registry.register({ id: 'x', command: 'x', group, description: () => 'v2' });
    first(); // superseded disposer: no-op
    expect(
      registry
        .list()
        .find((e) => e.id === 'x')
        ?.description?.(),
    ).toBe('v2');
    disposeCatchAll();
    expect(registry.resolve('/spawn:nope task')).toBeNull();
  });
});

describe('bindSpawnSlashCommands', () => {
  const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
    translate('en', key, params);

  test('registers /spawn:<role> only while enabled, dispatches directly, consumes bad input', async () => {
    const registry = createSlashCommandRegistry();
    const [settings, setSettings] = createSignal<SubagentOrchestrationSettings>({
      ...DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
      enableSubagents: false,
    });
    const dispatched: Array<[string, string, string]> = [];
    const toasts: string[] = [];
    const dispose = createRoot((d) => {
      bindSpawnSlashCommands({
        registry,
        settings,
        hydrated: () => true,
        activeThreadId: () => 'thread-1',
        dispatch: async (threadId, profileId, task) => {
          dispatched.push([threadId, profileId, task]);
          return { ok: true, status: 'started' };
        },
        harnessLabel: (id) => (id === 'codex' ? 'Codex' : id),
        t,
        notify: (_tone, message) => toasts.push(message),
      });
      return d;
    });
    await flush();

    // Off: one disabled hint row, no runnable roles; a typed /spawn: line is consumed with the hint.
    expect(registry.match('/spawn:')?.map((m) => [m.entry.id, m.entry.disabled])).toEqual([
      ['spawn:disabled', true],
    ]);
    const offHit = registry.resolve('/spawn:explore look');
    expect(offHit?.entry.id).toBe('spawn:disabled');
    await offHit?.entry.run?.({ args: 'look', text: '/spawn:explore look' });
    expect(toasts.at(-1)).toContain('Turn on Enable Subagents');
    expect(dispatched).toEqual([]);

    setSettings((s) => ({ ...s, enableSubagents: true }));
    await flush();
    const rows = registry.match('/spawn:') ?? [];
    expect(rows.map((m) => m.entry.command)).toEqual([
      'spawn:explore',
      'spawn:implement',
      'spawn:review',
      'spawn:verify',
    ]);
    expect(rows.find((m) => m.entry.command === 'spawn:review')?.entry.detail?.()).toBe('Codex');
    expect(registry.match('/rewind')).toEqual([]); // top-level commands untouched

    const hit = registry.resolve('/spawn:review check the diff');
    await hit?.entry.run?.({ args: 'check the diff', text: '/spawn:review check the diff' });
    expect(dispatched).toEqual([['thread-1', 'review', 'check the diff']]);
    expect(toasts.at(-1)).toBe('Started Review');

    const missing = registry.resolve('/spawn:verify');
    await missing?.entry.run?.({ args: '', text: '/spawn:verify' });
    expect(toasts.at(-1)).toBe('Add a task after /spawn:verify');
    const unknown = registry.resolve('/spawn:ghost do it');
    expect(unknown?.entry.id).toBe('spawn:*');
    await unknown?.entry.run?.({ args: 'do it', text: '/spawn:ghost do it' });
    expect(toasts.at(-1)).toBe('No subagent role named “ghost”');
    expect(dispatched).toHaveLength(1);

    dispose();
    expect(registry.list()).toEqual([]);
  });

  test('a profile switched off (enabled: false) gets no /spawn: entry and reads as an unknown role', async () => {
    const registry = createSlashCommandRegistry();
    const settings = () => ({
      ...DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
      enableSubagents: true,
      profiles: DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS.profiles.map((p) =>
        p.id === 'review' ? { ...p, enabled: false } : p,
      ),
    });
    const dispatched: string[] = [];
    const toasts: string[] = [];
    const dispose = createRoot((d) => {
      bindSpawnSlashCommands({
        registry,
        settings,
        hydrated: () => true,
        activeThreadId: () => 'thread-1',
        dispatch: async (_threadId, profileId) => {
          dispatched.push(profileId);
          return { ok: true, status: 'started' };
        },
        harnessLabel: (id) => id,
        t,
        notify: (_tone, message) => toasts.push(message),
      });
      return d;
    });
    await flush();
    expect((registry.match('/spawn:') ?? []).map((m) => m.entry.command)).toEqual([
      'spawn:explore',
      'spawn:implement',
      'spawn:verify',
    ]);
    const hit = registry.resolve('/spawn:review check');
    expect(hit?.entry.id).toBe('spawn:*');
    await hit?.entry.run?.({ args: 'check', text: '/spawn:review check' });
    expect(dispatched).toEqual([]);
    expect(toasts.at(-1)).toBe(t('slash.spawn.unknownRole', { role: 'review' }));
    dispose();
  });
});
