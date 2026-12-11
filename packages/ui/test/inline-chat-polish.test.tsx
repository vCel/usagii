import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { SafeJsonSchema } from '@usagii/shared';
import { flush } from 'solid-js';
import { GitGraphBlock } from '../src/features/chat/ChatInlineBlocks';
import { GenUiChoice } from '../src/features/genui/GenUiChoice';
import { GenUiKeyValueCard } from '../src/features/genui/GenUiKeyValueCard';
import { GenUiResponseBar } from '../src/features/genui/GenUiResponseBar';
import { JitInstallCard } from '../src/features/tools/JitInstallCard';
import { parseInlineBadgeSegments, stripInlineBadgeMarkup } from '../src/lib/inline-badges';
import { renderSafeMarkdown } from '../src/lib/markdown';
import {
  appendInlineAttachments,
  inlineDataUrlChars,
  MAX_INLINE_TOTAL_DATA_URL_CHARS,
  serializeInlineAttachments,
} from '../src/primitives/controls/InlineAttachmentBar';
import { DataTable } from '../src/primitives/display/DataTable';

afterEach(() => {
  cleanup();
});

describe('Inline chat badges', () => {
  test('renderSafeMarkdown renders :badge[Label]{tone style} and skips code spans/fences', () => {
    const html = renderSafeMarkdown(
      [
        'Status: :badge[Active]{success} :badge[Beta]{warning outline} :badge[Solid]{accent solid square}',
        '',
        'Code span: `:badge[NotABadge]{error}`',
        '',
        '```ts',
        'const s = ":badge[InFence]{info}";',
        '```',
      ].join('\n'),
      { streaming: false },
    );

    expect(html).toContain(
      '<span class="ura-inline-badge" data-tone="success" data-variant="soft" data-shape="rounded">Active</span>',
    );
    expect(html).toContain(
      '<span class="ura-inline-badge" data-tone="warning" data-variant="outline" data-shape="rounded">Beta</span>',
    );
    expect(html).toContain(
      '<span class="ura-inline-badge" data-tone="accent" data-variant="solid" data-shape="square">Solid</span>',
    );
    expect(html).toContain('<code>:badge[NotABadge]{error}</code>');
    expect(html).not.toContain('>NotABadge</span>');
    expect(html).not.toContain('>InFence</span>');
  });

  test('escapes HTML in badge labels and ignores unknown modifiers', () => {
    const html = renderSafeMarkdown(':badge[<img src=x onerror=alert(1)>]{unknown_tone bogus}', {
      streaming: false,
    });
    expect(html).not.toContain('<img');
    expect(html).toContain(
      '<span class="ura-inline-badge" data-tone="neutral" data-variant="soft" data-shape="rounded">&lt;img src=x onerror=alert(1)&gt;</span>',
    );
  });

  test('DataTable renders inline badges and strips markup for sorting', () => {
    const { container } = render(() => (
      <DataTable
        columns={['Service', 'Status']}
        rows={[
          ['Billing', ':badge[Pending]{warning}'],
          ['Auth', ':badge[Active]{success}'],
        ]}
        sortable
      />
    ));

    const badges = container.querySelectorAll('.ura-inline-badge');
    expect(badges.length).toBe(2);
    expect(badges[0]?.textContent).toBe('Pending');
    expect(badges[0]?.getAttribute('data-tone')).toBe('warning');
    expect(stripInlineBadgeMarkup(':badge[Active]{success}')).toBe('Active');
    expect(parseInlineBadgeSegments('v1 :badge[OK]{success}').length).toBe(2);
  });

  test('GenUiKeyValueCard renders inline badges inside values', () => {
    const { container } = render(() => (
      <GenUiKeyValueCard title="Health" items={[{ k: 'API', v: ':badge[Online]{success}' }]} />
    ));
    const badge = container.querySelector('.ura-inline-badge');
    expect(badge?.textContent).toBe('Online');
    expect(badge?.getAttribute('data-tone')).toBe('success');
  });
});

describe('GenUiChoice custom answer and clipboard paste', () => {
  test('submits custom answer when allowCustomAnswer is enabled', async () => {
    let submitted: Record<string, unknown> | undefined;
    const { container } = render(() => (
      <GenUiChoice
        question="Pick a strategy"
        options={[
          { id: 'a', label: 'Option A' },
          { id: 'b', label: 'Option B' },
        ]}
        allowCustomAnswer
        status="ready"
        turnActive
        onSubmit={async (value) => {
          submitted = value;
        }}
      />
    ));

    const radios = container.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    expect(radios.length).toBe(3);
    const otherRadio = radios[2];
    if (!otherRadio) throw new Error('Expected Other radio');
    fireEvent.click(otherRadio);
    flush();

    const textarea = container.querySelector<HTMLTextAreaElement>('textarea');
    if (!textarea) throw new Error('Expected custom answer textarea');
    fireEvent.input(textarea, { target: { value: 'Use custom canary rollout' } });
    flush();

    const submitBtn = Array.from(container.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('Submit'),
    );
    if (!submitBtn) throw new Error('Expected submit button');
    expect(submitBtn.disabled).toBe(false);
    fireEvent.click(submitBtn);
    flush();

    expect(submitted).toEqual({
      choiceId: '__other__',
      customAnswer: 'Use custom canary rollout',
    });
  });
});

describe('JitInstallCard borderless redesign', () => {
  test('renders borderless card and collapses to single-line receipt once installed', async () => {
    let installedTool: string | undefined;
    const { container } = render(() => (
      <JitInstallCard
        id="jit-1"
        kind="jit-tool-install"
        payload={{
          toolId: 'playwright-cli',
          displayName: 'Playwright CLI',
          requestedCapability: 'Browser automation',
          description: 'Run headless checks against the active preview.',
          sizeEstimateMb: 12,
          status: 'not_installed',
        }}
        handlers={{
          onInstallAndContinue: async (toolId) => {
            installedTool = toolId;
          },
        }}
      />
    ));

    expect(container.querySelector('.ura-jit-card')).not.toBeNull();
    const installBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Install & Continue'),
    );
    if (!installBtn) throw new Error('Expected Install & Continue button');
    fireEvent.click(installBtn);
    await Promise.resolve();
    flush();

    expect(installedTool).toBe('playwright-cli');
    const receipt = container.querySelector('.ura-jit-receipt');
    expect(receipt).not.toBeNull();
    expect(receipt?.querySelector('[data-jit-status="ready"]')?.textContent).toBe('Ready');
  });
});

describe('GitGraphBlock inline CommitGraph variant', () => {
  test('renders two-line inline rows, colored diff stats, and Open Git header action', () => {
    let opened = 0;
    const { container } = render(() => (
      <GitGraphBlock
        id="gg-1"
        kind="git-graph"
        payload={{
          title: 'feat/inline-chat-polish',
          subtitle: '2 commits · 1 ahead of dev',
          items: [
            {
              id: '1ae3890abcdef',
              shortId: '1ae3890',
              title: 'Polish inline chat cards',
              author: 'Peter',
              timeLabel: '2m',
              refs: ['HEAD', 'feat/inline-chat-polish'],
              filesChanged: 6,
              additions: 67,
              deletions: 6,
            },
            {
              id: '98b8472abcdef',
              shortId: '98b8472',
              title: 'Merge Solid 2.0 migration',
              author: 'Peter',
              timeLabel: '1h',
              refs: ['dev'],
              parents: [],
            },
          ],
          onOpenGit: () => {
            opened += 1;
          },
        }}
      />
    ));

    const card = container.querySelector('.ura-cg-card');
    expect(card?.getAttribute('data-variant')).toBe('inline');
    expect(container.querySelector('.ura-cg-stat-add')?.textContent).toBe('+67');
    expect(container.querySelector('.ura-cg-stat-del')?.textContent).toBe('−6');

    const openGitBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Open Git'),
    );
    if (!openGitBtn) throw new Error('Expected Open Git button');
    fireEvent.click(openGitBtn);
    expect(opened).toBe(1);

    const firstRow = container.querySelector<HTMLButtonElement>('button.ura-cg-row');
    if (!firstRow) throw new Error('Expected commit row button');
    fireEvent.click(firstRow);
    expect(opened).toBe(2);
  });
});

describe('PR 59 review fixes', () => {
  test('GitGraphBlock keeps the status label next to the Open Git action', () => {
    const { container } = render(() => (
      <GitGraphBlock
        id="gg-status"
        kind="git-graph"
        payload={{
          title: 'feat/inline-chat-polish',
          statusLabel: 'Clean',
          items: [
            {
              id: 'abc1234def',
              shortId: 'abc1234',
              title: 'Init',
              author: 'Peter',
              timeLabel: '1m',
            },
          ],
          onOpenGit: () => undefined,
        }}
      />
    ));
    expect(container.querySelector('.ura-cg-status')?.textContent).toContain('Clean');
    expect(
      Array.from(container.querySelectorAll('button')).some((b) =>
        b.textContent?.includes('Open Git'),
      ),
    ).toBe(true);
  });

  test('settled "Other" pick with no typed text reads as Other, not the internal id', () => {
    const { container } = render(() => (
      <GenUiChoice
        question="Pick a strategy"
        options={[{ id: 'a', label: 'Option A' }]}
        allowCustomAnswer
        status="submitted"
        submittedValue={{ choiceId: '__other__', attachments: [] }}
        turnActive
        onSubmit={async () => undefined}
      />
    ));
    expect(container.textContent).not.toContain('__other__');
    expect(container.textContent).toContain('Other…');
  });

  test('a listed option that uses the custom id stays submittable without custom answers', () => {
    const view = render(() => (
      <GenUiChoice
        question="Pick one"
        options={[
          { id: 'a', label: 'Option A' },
          { id: '__other__', label: 'Something else' },
        ]}
        status="ready"
        turnActive
        onSubmit={async () => undefined}
      />
    ));
    const submit = view.getByRole('button', { name: 'Submit' }) as HTMLButtonElement;
    fireEvent.click(view.getByText('Something else'));
    flush();
    expect(submit.disabled).toBe(false);
    expect(view.queryByText('Other…')).toBeNull();
  });

  test('appendInlineAttachments respects a shared limit and keeps what is already there', () => {
    const make = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: `a${n}-${i}`,
        name: `f${i}`,
        mimeType: 'text/plain',
        sizeBytes: 1,
      }));
    expect(appendInlineAttachments(make(2), make(5), 4)).toHaveLength(4);
    expect(appendInlineAttachments(make(3), make(1), 0)).toHaveLength(3);
    expect(appendInlineAttachments([], make(9))).toHaveLength(6);
    expect(appendInlineAttachments([], make(9), 10)).toHaveLength(6);
  });

  test('files past the shared data budget are kept as name only, so the answer fits', () => {
    const big = (i: number) => ({
      id: `big-${i}`,
      name: `file-${i}.txt`,
      mimeType: 'text/plain',
      sizeBytes: 24_000,
      dataUrl: `data:text/plain;base64,${'A'.repeat(32_000)}`,
    });
    const note = appendInlineAttachments([], [big(0)]);
    const custom = appendInlineAttachments(
      [],
      [big(1), big(2), big(3)],
      6,
      inlineDataUrlChars(note),
    );
    expect(note[0]?.dataUrl).toBeDefined();
    expect(custom.every((item) => item.dataUrl === undefined)).toBe(true);
    expect(inlineDataUrlChars([...note, ...custom])).toBeLessThanOrEqual(
      MAX_INLINE_TOTAL_DATA_URL_CHARS,
    );
    const answer = {
      choiceId: '__other__',
      customAnswer: 'あ'.repeat(4096),
      note: 'x'.repeat(2000),
      attachments: serializeInlineAttachments([...custom, ...note]),
    };
    expect(SafeJsonSchema.safeParse(answer).success).toBe(true);
  });

  test('a Choice without "Other" offers no files in its note', () => {
    const view = render(() => (
      <GenUiChoice
        question="Pick one"
        options={[{ id: 'a', label: 'Option A' }]}
        status="ready"
        turnActive
        onSubmit={async () => undefined}
      />
    ));
    fireEvent.click(view.getByText('Add note'));
    flush();
    expect(view.queryByText('Attach or paste file')).toBeNull();
  });

  test('Submit and Dismiss wait while files elsewhere on the card are still loading', () => {
    const view = render(() => (
      <GenUiResponseBar
        submitLabel="Submit"
        readingElsewhere
        onSubmit={() => undefined}
        onDismiss={() => undefined}
      />
    ));
    expect((view.getByRole('button', { name: 'Submit' }) as HTMLButtonElement).disabled).toBe(true);
    expect((view.getByRole('button', { name: 'Dismiss' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });
});
