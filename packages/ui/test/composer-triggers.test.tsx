import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, screen, waitFor } from '@solidjs/testing-library';
import { parseUserTurnEnvelope, type QueuedFollowUpItem } from '@usagii/shared';
import { createRoot, createSignal } from 'solid-js';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { AttachPicker } from '../src/features/composer/AttachPicker';
import { bindComposerMentionProviders } from '../src/features/composer/bind-mention-providers';
import {
  applyArgumentDefaults,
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
  midStreamDraftIdentity,
  replaceDraftText,
  setMentionResolution,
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

  test('# lists threads by slug and references the picked thread by id', async () => {
    const { registry } = makeRegistry();
    const rows = await registry.search('#', 'auth');
    expect(rows[0]?.label).toBe('auth-refactor-plan');
    expect(rows[0]?.ref).toBe('#thread:t-1');
  });

  test('$ offers the typed skill as a literal row; projects are disabled hints; branches bind in git', async () => {
    const registry = createMentionProviderRegistry();
    bindComposerMentionProviders(registry, {
      skills: () => [],
      projects: () => [{ name: 'Build Tools' }],
      explorerEntries: () => [{ relPath: 'docs/Release Notes.md', isDir: false }],
      hasGitRepo: () => true,
    });
    expect((await registry.search('$', 'deploy')).map((r) => r.ref)).toContain('$deploy');
    const project = (await registry.search('#', 'build')).find((r) => r.kind === 'project');
    expect(project?.disabled).toBe(true);
    expect((await registry.search('!', 'branch:feature/a')).map((r) => r.ref)).toContain(
      '!branch:feature/a',
    );
    const [file] = await registry.search('!', 'file:Release');
    expect(file?.ref).toBe('!file:docs/Release%20Notes.md');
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

  test('stale candidates from the previous query are never picked', async () => {
    const registry = createMentionProviderRegistry();
    let release!: () => void;
    registry.register({
      prefix: '!',
      kind: 'file',
      mode: 'scoped',
      label: 'Files',
      search: (q) =>
        q === 'src'
          ? [{ id: 'f', prefix: '!', kind: 'file', ref: '!file:src/a.ts', label: 'src/a.ts' }]
          : [],
    });
    registry.register({
      prefix: '!',
      kind: 'diff',
      mode: 'single',
      label: 'Diff',
      search: () =>
        new Promise((r) => {
          release = () => r([{ id: 'd', prefix: '!', kind: 'diff', ref: '!diff', label: 'diff' }]);
        }),
    });
    const [text, setText] = createSignal('!file:src');
    let dispose!: () => void;
    const controller = createRoot((d) => {
      dispose = d;
      return createComposerTriggerController({
        registry: () => registry,
        text,
        caret: () => text().length,
      });
    });
    await tick();
    expect(controller.candidates()[0]?.ref).toBe('!file:src/a.ts');
    setText('!diff');
    await tick();
    expect(controller.stale()).toBe(true);
    const result = controller.handleKey(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(result.type).not.toBe('pick');
    release();
    await tick();
    expect(controller.stale()).toBe(false);
    dispose();
  });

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

  test('a late resolution for a sent pill never lands on the next pill', () => {
    // First pill, resolution still pending; the send clears the draft (nextSeq restarts).
    const first = insertMentionAt(
      createOrderedDraft('!fi'),
      { partIndex: 0, start: 0, end: 3 },
      mention,
    );
    const firstId = draftMentions(first)[0]?.id ?? '';
    const second = insertMentionAt(
      createOrderedDraft('!fi'),
      { partIndex: 0, start: 0, end: 3 },
      { ...mention, ref: '!file:src/other.ts', label: 'src/other.ts' },
    );
    expect(draftMentions(second)[0]?.id).not.toBe(firstId);
    const released = setMentionResolution(second, firstId, {
      tokenCount: 9,
      secretWarnings: 0,
      content: 'first file body',
    });
    expect(released).toBe(second);
    expect(draftMentions(released)[0]?.content).toBeUndefined();
  });

  test('mid-stream draft identity ignores resolution metadata but not edits', () => {
    const draft = insertMentionAt(
      createOrderedDraft('see !fi'),
      { partIndex: 0, start: 4, end: 7 },
      mention,
    );
    const id = draftMentions(draft)[0]?.id ?? '';
    const sent = midStreamDraftIdentity(draft);
    const resolved = setMentionResolution(draft, id, {
      tokenCount: 3,
      secretWarnings: 0,
      content: 'x',
    });
    expect(toMidStreamPrompt(resolved)).not.toBe(toMidStreamPrompt(draft));
    expect(midStreamDraftIdentity(resolved)).toBe(sent);
    const edited = {
      ...resolved,
      parts: resolved.parts.map((p) =>
        p.kind === 'text' && p.text.startsWith(' ') ? { ...p, text: `${p.text} more` } : p,
      ),
    };
    expect(midStreamDraftIdentity(edited)).not.toBe(sent);
  });

  test('replaceDraftText keeps attachments while swapping the text', () => {
    const draft = insertMentionAt(
      createOrderedDraft('x !fi'),
      { partIndex: 0, start: 2, end: 5 },
      mention,
    );
    const next = replaceDraftText(draft, '/review ');
    expect(next.parts.map((p) => p.kind)).toEqual(['text', 'mention']);
    expect(next.parts[0]?.kind === 'text' ? next.parts[0].text : '').toBe('/review ');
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
    const input = bar.querySelector('input') as HTMLInputElement;
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(submitted).toHaveLength(0);
    setValues((v) => ({ ...v, target: 'src' }));
    // IME confirmation Enter never submits.
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    expect(submitted).toHaveLength(0);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(submitted).toHaveLength(1);
    // Enter on a button keeps the button's own action (Cancel must not submit).
    const cancel = [...bar.querySelectorAll('button')].find((b) =>
      /cancel/i.test(b.textContent ?? ''),
    );
    if (cancel) fireEvent.keyDown(cancel, { key: 'Enter' });
    expect(submitted).toHaveLength(1);
    fireEvent.keyDown(bar, { key: 'Escape' });
    expect(cancelled).toHaveLength(1);
  });

  test('a cleared required field with a default runs with the default', () => {
    const withDefault = [{ name: 'dir', required: true, default: 'src' }];
    expect(missingArgumentNames(withDefault, { dir: '' })).toEqual([]);
    expect(applyArgumentDefaults(withDefault, { dir: '' })).toEqual({ dir: 'src' });
    expect(applyArgumentDefaults(withDefault, { dir: 'lib' })).toEqual({ dir: 'lib' });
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
