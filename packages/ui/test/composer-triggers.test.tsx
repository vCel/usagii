import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, screen, waitFor } from '@solidjs/testing-library';
import { parseUserTurnEnvelope, type QueuedFollowUpItem } from '@usagii/shared';
import { createRoot, createSignal } from 'solid-js';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { AttachPicker } from '../src/features/composer/AttachPicker';
import { bindComposerMentionProviders } from '../src/features/composer/bind-mention-providers';
import {
  ComposerArgumentsBar,
  initialArgumentValues,
  missingArgumentNames,
} from '../src/features/composer/ComposerArgumentsBar';
import { customCommandRegistration } from '../src/features/composer/custom-commands';
import {
  QueuedFollowUpStrip,
  queuedPromptDisplay,
} from '../src/features/composer/QueuedFollowUpStrip';
import {
  applyScopeCandidate,
  createComposerTriggerController,
  formatTokenBadge,
  nextTabStop,
} from '../src/features/composer/trigger-controller';
import { createI18n } from '../src/i18n/catalog';
import {
  createOrderedDraft,
  draftMentions,
  insertMentionAt,
  toMidStreamPrompt,
  toPlainPrompt,
  unwrapMentionPart,
} from '../src/lib/ordered-draft';
import { createMentionProviderRegistry } from '../src/registries/mentionRegistry';
import { createSlashCommandRegistry } from '../src/registries/slashCommandRegistry';

afterEach(cleanup);

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

function makeRegistry(options: { hasGitRepo?: boolean } = {}) {
  const registry = createMentionProviderRegistry();
  const dispose = bindComposerMentionProviders(registry, {
    agents: () => [
      { id: 'explore', name: 'Explorer' },
      { id: 'review', name: 'Reviewer' },
    ],
    threads: () => [{ threadId: 't-1', title: 'Auth Refactor Plan' }],
    explorerEntries: () => [
      { relPath: 'src/auth.ts', isDir: false },
      { relPath: 'src', isDir: true },
    ],
    hasGitRepo: () => options.hasGitRepo ?? true,
    terminalOutput: () => 'npm ERR! token=sk-abc',
  });
  return { registry, dispose };
}

describe('MentionProviderRegistry trigger providers', () => {
  test('@ lists agents and execution targets only (no workspace aliases)', async () => {
    const { registry } = makeRegistry();
    const refs = (await registry.search('@', '')).map((r) => r.ref);
    expect(refs).toContain('@explore');
    expect(refs).toContain('@codex');
    expect(refs.some((r) => /^@(file|symbol|diff|terminal|errors)/.test(r))).toBe(false);
  });

  test('! offers scope rows, then scoped results with a literal row', async () => {
    const { registry } = makeRegistry();
    const root = await registry.search('!', '');
    const fileScope = root.find((r) => r.ref === '!file:');
    expect(fileScope?.scope).toBe(true);
    expect(root.some((r) => r.ref === '!diff')).toBe(true);

    const files = await registry.search('!', 'file:auth');
    expect(files.map((r) => r.ref)).toEqual(['!file:src/auth.ts', '!file:auth']);
  });

  test('# slugs thread titles', async () => {
    const { registry } = makeRegistry();
    const rows = await registry.search('#', 'auth');
    expect(rows[0]?.ref).toBe('#auth-refactor-plan');
  });

  test('!diff is disabled outside a git repo; disposer unregisters everything', async () => {
    const { registry, dispose } = makeRegistry({ hasGitRepo: false });
    const diff = (await registry.search('!', 'diff')).find((r) => r.ref === '!diff');
    expect(diff?.disabled).toBe(true);
    dispose();
    expect(registry.list()).toHaveLength(0);
  });

  test('!terminal resolves the raw tail (masked by the engine on send)', async () => {
    const { registry } = makeRegistry();
    const resolved = await registry.resolve('!terminal');
    expect(resolved?.content).toContain('npm ERR!');
  });
});

describe('createComposerTriggerController', () => {
  function withController(initial: string) {
    const { registry } = makeRegistry();
    const [text, setText] = createSignal(initial);
    const [caret, setCaret] = createSignal(initial.length);
    let dispose!: () => void;
    const controller = createRoot((d) => {
      dispose = d;
      return createComposerTriggerController({
        registry: () => registry,
        text,
        caret,
        excludePrefixes: ['/'],
      });
    });
    return {
      controller,
      setText: (v: string) => {
        setText(v);
        setCaret(v.length);
      },
      dispose,
    };
  }

  test('opens on a word-boundary trigger and picks with Enter', async () => {
    const h = withController('ask @exp');
    await tick();
    expect(h.controller.open()).toBe(true);
    expect(h.controller.active()?.prefix).toBe('@');
    const result = h.controller.handleKey(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(result.type).toBe('pick');
    if (result.type === 'pick') expect(result.candidate.ref).toBe('@explore');
    h.dispose();
  });

  test('suppresses triggers inside words, emails and code fences', async () => {
    const h = withController('mail me@exp');
    await tick();
    expect(h.controller.active()).toBeNull();
    h.setText('see `!file');
    await tick();
    expect(h.controller.active()).toBeNull();
    h.setText('```\n#thread');
    await tick();
    expect(h.controller.active()).toBeNull();
    h.dispose();
  });

  test('Esc dismisses without deleting text; typing reopens', async () => {
    const h = withController('!fi');
    await tick();
    expect(h.controller.open()).toBe(true);
    const result = h.controller.handleKey(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(result.type).toBe('handled');
    expect(h.controller.open()).toBe(false);
    h.setText('!fil');
    await tick();
    expect(h.controller.open()).toBe(true);
    h.dispose();
  });

  test('excluded prefixes never open', async () => {
    const h = withController('/rew');
    await tick();
    expect(h.controller.active()).toBeNull();
    h.dispose();
  });

  test('scope rows rewrite the trigger to the second step', () => {
    const trigger = { prefix: '!' as const, start: 4, query: 'fi' };
    const next = applyScopeCandidate('see !fi now', trigger, 7, { ref: '!file:' });
    expect(next).toEqual({ text: 'see !file: now', caret: 10 });
  });

  test('tab-stops and token badges', () => {
    expect(nextTabStop('Review {{file}} for {{risk}}', 0)).toEqual([7, 15]);
    expect(nextTabStop('Review {{file}} for {{risk}}', 16)).toEqual([20, 28]);
    expect(formatTokenBadge(950)).toBe('950');
    expect(formatTokenBadge(1234)).toBe('1.2k');
    expect(formatTokenBadge(12_345)).toBe('12k');
  });
});

describe('atomic mention pills in the ordered draft', () => {
  const mention = {
    prefix: '!' as const,
    mentionKind: 'file' as const,
    ref: '!file:src/auth.ts',
    label: 'src/auth.ts',
  };

  test('insertMentionAt splits text around the pill; unwrap restores raw text', () => {
    const draft = createOrderedDraft('check !fi please');
    const withPill = insertMentionAt(draft, { partIndex: 0, start: 6, end: 9 }, mention);
    expect(withPill.parts.map((p) => p.kind)).toEqual(['text', 'mention', 'text']);
    expect(draftMentions(withPill)).toHaveLength(1);

    const pillId = withPill.parts[1]?.id ?? '';
    const { state, caret } = unwrapMentionPart(withPill, pillId);
    expect(state.parts).toHaveLength(1);
    const only = state.parts[0];
    expect(only?.kind === 'text' ? only.text : '').toBe('check !file:src/auth.ts please');
    expect(caret).toEqual({ partIndex: 0, offset: 'check !file:src/auth.ts'.length });
  });

  test('toPlainPrompt serializes pills into the user-turn envelope', () => {
    const draft = insertMentionAt(
      insertMentionAt(
        createOrderedDraft('@ex fix !fi'),
        { partIndex: 0, start: 0, end: 3 },
        {
          prefix: '@',
          mentionKind: 'agent',
          ref: '@explore',
          label: 'explore',
        },
      ),
      { partIndex: 1, start: 5, end: 8 },
      mention,
    );
    const prompt = toPlainPrompt(draft);
    expect(prompt).toContain('<delegation_target');
    expect(prompt).toContain('<attached_context');
    const parsed = parseUserTurnEnvelope(prompt);
    expect(parsed.prompt).toBe('@explore fix !file:src/auth.ts');
    expect(toMidStreamPrompt(draft)).toBe(prompt);
  });

  test('a draft without pills stays a plain prompt', () => {
    expect(toPlainPrompt(createOrderedDraft('  hello  '))).toBe('hello');
  });
});

describe('custom /commands and the $ARGUMENTS bar', () => {
  const specs = [
    { name: 'target', required: true },
    { name: 'depth', default: 'shallow' },
  ];

  test('argument helpers fill defaults and report missing required fields', () => {
    const values = initialArgumentValues(specs);
    expect(values).toEqual({ target: '', depth: 'shallow' });
    expect(missingArgumentNames(specs, values)).toEqual(['target']);
    expect(missingArgumentNames(specs, { ...values, target: 'src' })).toEqual([]);
  });

  test('custom command registrations expand the template and send it', () => {
    const sent: string[] = [];
    const reg = customCommandRegistration(
      {
        name: 'review:pr',
        source: 'custom',
        template: 'Review $ARGUMENTS carefully',
      },
      {
        onSendPrompt: (p) => sent.push(p),
        groups: {
          custom: { id: 'custom', label: () => 'Custom' },
          workflow: { id: 'workflow', label: () => 'Workflows' },
        },
      },
    );
    const registry = createSlashCommandRegistry([reg]);
    expect(registry.match('/review')?.[0]?.entry.command).toBe('review:pr');
    expect(reg.acceptsArgs).toBe(true);
    void reg.run?.({ args: 'src/auth.ts', text: '/review:pr src/auth.ts' });
    expect(sent).toEqual(['Review src/auth.ts carefully']);
  });

  test('ComposerArgumentsBar runs on Enter only when required fields are filled; Esc cancels', () => {
    const submitted: number[] = [];
    const cancelled: number[] = [];
    const [values, setValues] = createSignal<Record<string, string>>(initialArgumentValues(specs));
    const i18n = createI18n('en');
    const { container } = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <ComposerArgumentsBar
          command="review:pr"
          specs={specs}
          values={values()}
          onChange={(name, value) => setValues((v) => ({ ...v, [name]: value }))}
          onSubmit={() => submitted.push(1)}
          onCancel={() => cancelled.push(1)}
        />
      </PrimitiveI18nProvider>
    ));
    const bar = container.querySelector('[data-arguments-bar="review:pr"]') as HTMLElement;
    expect(bar).toBeTruthy();
    fireEvent.keyDown(bar, { key: 'Enter' });
    expect(submitted).toHaveLength(0);
    setValues((v) => ({ ...v, target: 'src' }));
    fireEvent.keyDown(bar, { key: 'Enter' });
    expect(submitted).toHaveLength(1);
    fireEvent.keyDown(bar, { key: 'Escape' });
    expect(cancelled).toHaveLength(1);
  });
});

describe('QueuedFollowUpStrip', () => {
  const items: QueuedFollowUpItem[] = [
    {
      id: 'q-1',
      threadId: 't-1',
      prompt:
        '<attached_context>\n<context ref="!diff" kind="diff" />\n</attached_context>\n\nship it',
      mode: 'queue',
      status: 'queued',
      createdAt: 1,
    },
    {
      id: 'q-2',
      threadId: 't-1',
      prompt: 'then update docs',
      mode: 'queue',
      status: 'queued',
      createdAt: 2,
    },
  ];

  test('strips envelopes for display and collapses to a summary row', async () => {
    expect(queuedPromptDisplay(items[0]?.prompt ?? '')).toBe('ship it');
    const i18n = createI18n('en');
    const { container } = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <QueuedFollowUpStrip
          items={items}
          running
          onPromoteToSteer={() => {}}
          onCancel={() => {}}
        />
      </PrimitiveI18nProvider>
    ));
    expect(container.querySelectorAll('[data-queue-item-id]')).toHaveLength(2);
    expect(container.textContent).toContain('ship it');
    expect(container.textContent).not.toContain('attached_context');

    const toggle = screen.getByRole('button', { name: i18n.t('chat.queue.collapse') });
    fireEvent.click(toggle);
    await waitFor(() => expect(container.querySelector('[data-collapsed="true"]')).toBeTruthy());
    expect(container.querySelectorAll('[data-queue-item-id]')).toHaveLength(0);
  });
});

describe('AttachPicker', () => {
  test('⊕ opens tabbed rows from the mention registry and inserts picks', async () => {
    const { registry } = makeRegistry();
    const picked: string[] = [];
    const i18n = createI18n('en');
    render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <AttachPicker
          registry={registry}
          slashCommands={createSlashCommandRegistry()}
          hasGitRepo
          initialTab="@"
          onPickMention={(c) => picked.push(c.ref)}
          onPickCommand={() => {}}
          onAttachImage={() => {}}
          onAttachFile={() => {}}
          onAttachPr={() => {}}
        />
      </PrimitiveI18nProvider>
    ));
    fireEvent.click(screen.getByRole('button', { name: i18n.t('composer.attach.label') }));
    const row = await screen.findByRole('button', { name: '@explore' });
    fireEvent.click(row);
    expect(picked).toEqual(['@explore']);
  });
});
