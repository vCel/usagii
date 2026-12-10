import { describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import { type DiffLineComment, diffLineCommentBatchSchema, type GitDiffFile } from '@usagii/shared';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { DiffCommentBar, formatDiffCommentBatch } from '../src/features/diff/DiffCommentBar';
import {
  DiffWalkthroughPane,
  extractDiffSymbols,
  toDiffLineComments,
  toEngineSymbolKind,
} from '../src/features/diff/DiffWalkthroughPane';
import { createI18n } from '../src/i18n/catalog';
import { StickyActionBar } from '../src/primitives/form/StickyActionBar';
import { StickySaveBar } from '../src/primitives/form/StickySaveBar';

const i18n = createI18n('en');

const SAMPLE_FILE: GitDiffFile = {
  oldPath: 'packages/engine/src/git/checkpoint-manager.ts',
  newPath: 'packages/engine/src/git/checkpoint-manager.ts',
  status: 'modified',
  isBinary: false,
  addedCount: 2,
  removedCount: 1,
  hunks: [
    {
      hunkId: 'h1',
      header: '@@ -142,2 +142,3 @@ async function rewindSymbol(threadId: string)',
      oldStart: 142,
      oldLines: 2,
      newStart: 142,
      newLines: 3,
      patch:
        'diff --git a/packages/engine/src/git/checkpoint-manager.ts b/packages/engine/src/git/checkpoint-manager.ts\n--- a/packages/engine/src/git/checkpoint-manager.ts\n+++ b/packages/engine/src/git/checkpoint-manager.ts\n@@ -142,4 +142,5 @@\n const current = await readFile(absPath, "utf8");\n-const spliced = splice(current, pre);\n+const eol = detectLineEnding(current);\n+const spliced = splice(current, normalize(pre, eol));\n',
      lines: [
        {
          kind: 'context',
          oldLine: 142,
          newLine: 142,
          text: 'const current = await readFile(absPath, "utf8");',
        },
        { kind: 'del', oldLine: 143, newLine: null, text: 'const spliced = splice(current, pre);' },
        {
          kind: 'add',
          oldLine: null,
          newLine: 143,
          text: 'const eol = detectLineEnding(current);',
        },
        {
          kind: 'add',
          oldLine: null,
          newLine: 144,
          text: 'const spliced = splice(current, normalize(pre, eol));',
        },
      ],
    },
  ],
};

describe('formatDiffCommentBatch', () => {
  test('formats valid comments with line numbers and side notes', () => {
    const comments: readonly DiffLineComment[] = [
      {
        filePath: 'packages/engine/src/git/checkpoint-manager.ts',
        lineNumber: 144,
        side: 'additions',
        body: 'Fall back to .editorconfig when single-line.',
      },
      {
        filePath: 'packages/engine/src/git/checkpoint-manager.ts',
        lineNumber: 143,
        side: 'deletions',
        body: 'Keep legacy helper exported.',
      },
    ];

    const out = formatDiffCommentBatch(comments);
    expect(out).toContain(
      '`packages/engine/src/git/checkpoint-manager.ts:L144`: Fall back to .editorconfig when single-line.',
    );
    expect(out).toContain(
      '`packages/engine/src/git/checkpoint-manager.ts:L143` (removed line): Keep legacy helper exported.',
    );
  });

  test('returns empty string for empty or invalid batches', () => {
    expect(formatDiffCommentBatch([])).toBe('');
    expect(
      formatDiffCommentBatch([
        { filePath: '../escape.ts', lineNumber: 1, side: 'additions', body: 'bad' },
      ]),
    ).toBe('');
  });
});

describe('StickyActionBar & StickySaveBar', () => {
  test('StickyActionBar renders only when visible and supports compact layout', () => {
    const hidden = render(() => (
      <StickyActionBar visible={false} label="Hidden" actions={<span>Action</span>} />
    ));
    expect(hidden.container.querySelector('.ura-sticky-save-bar')).toBeNull();

    const shown = render(() => (
      <StickyActionBar visible compact label="2 review comments" actions={<span>Send</span>} />
    ));
    const bar = shown.container.querySelector('.ura-sticky-save-bar');
    expect(bar).not.toBeNull();
    expect(bar?.classList.contains('ura-sticky-action-compact')).toBe(true);
    expect(shown.getByText('2 review comments')).toBeTruthy();
  });

  test('StickySaveBar delegates discard and save callbacks through StickyActionBar', () => {
    let discarded = 0;
    let saved = 0;
    const { getByRole } = render(() => (
      <StickySaveBar
        visible
        label="Unsaved changes"
        discardLabel="Discard"
        saveLabel="Save Changes"
        onDiscard={() => {
          discarded += 1;
        }}
        onSave={() => {
          saved += 1;
        }}
      />
    ));

    fireEvent.click(getByRole('button', { name: 'Discard' }));
    fireEvent.click(getByRole('button', { name: 'Save Changes' }));
    expect(discarded).toBe(1);
    expect(saved).toBe(1);
  });
});

describe('DiffCommentBar', () => {
  test('sends validated comments on click and Ctrl+Enter, and clears on Clear', () => {
    const sent: DiffLineComment[][] = [];
    let cleared = 0;
    const comments: readonly DiffLineComment[] = [
      {
        filePath: 'src/app.ts',
        lineNumber: 12,
        side: 'additions',
        body: 'Extract helper',
      },
    ];

    const { getByRole, getByText } = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <DiffCommentBar
          comments={comments}
          onSend={(batch) => {
            sent.push([...batch]);
          }}
          onClear={() => {
            cleared += 1;
          }}
        />
      </PrimitiveI18nProvider>
    ));

    expect(getByText('1 review comment')).toBeTruthy();
    fireEvent.click(getByRole('button', { name: /Send/ }));
    expect(sent).toHaveLength(1);
    expect(sent[0]?.[0]?.body).toBe('Extract helper');

    fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true });
    expect(sent).toHaveLength(2);

    fireEvent.click(getByRole('button', { name: 'Clear' }));
    expect(cleared).toBe(1);
  });

  test('ignores Ctrl+Enter while an IME composition is active', () => {
    const sent: DiffLineComment[][] = [];
    const comments: readonly DiffLineComment[] = [
      { filePath: 'src/app.ts', lineNumber: 3, side: 'additions', body: '変数名を修正' },
    ];
    render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <DiffCommentBar
          comments={comments}
          onSend={(batch) => {
            sent.push([...batch]);
          }}
          onClear={() => undefined}
        />
      </PrimitiveI18nProvider>
    ));

    fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true, isComposing: true });
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true, isComposing: true });
    expect(sent).toHaveLength(0);

    fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true });
    expect(sent).toHaveLength(1);
  });

  test('pane-stored comments (with ids) are projected so Send is enabled', () => {
    const stored = [
      {
        id: 'diff-c-1',
        filePath: 'src/app.ts',
        lineNumber: 7,
        side: 'deletions' as const,
        body: 'Keep this guard',
      },
    ];
    const projected = toDiffLineComments(stored);
    expect(projected).toEqual([
      { filePath: 'src/app.ts', lineNumber: 7, side: 'deletions', body: 'Keep this guard' },
    ]);
    // The raw stored shape fails the strict batch schema; the projection passes.
    expect(diffLineCommentBatchSchema.safeParse(stored).success).toBe(false);
    expect(diffLineCommentBatchSchema.safeParse(projected).success).toBe(true);

    const sent: DiffLineComment[][] = [];
    const { getByRole } = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <DiffCommentBar
          comments={projected}
          onSend={(batch) => {
            sent.push([...batch]);
          }}
          onClear={() => undefined}
        />
      </PrimitiveI18nProvider>
    ));
    const send = getByRole('button', { name: /Send/ }) as HTMLButtonElement;
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    expect(sent).toEqual([[...projected]]);
  });
});

describe('DiffWalkthroughPane', () => {
  test('extracts symbols, toggles Unified/Split, triggers hunk actions and symbol revert', () => {
    const symbols = extractDiffSymbols([SAMPLE_FILE]);
    expect(symbols).toEqual([
      {
        filePath: 'packages/engine/src/git/checkpoint-manager.ts',
        symbolName: 'rewindSymbol',
        kind: 'fn',
        startLine: 142,
      },
    ]);

    const revertedHunks: string[] = [];
    const askedRefs: string[] = [];
    const revertedSymbols: Array<{ symbolName: string; kind?: string }> = [];

    const { getByRole, container } = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <DiffWalkthroughPane
          files={[SAMPLE_FILE]}
          checkpointTurnId="00000000-0000-4000-8000-000000000001"
          onRevertHunk={(filePath) => {
            revertedHunks.push(filePath);
          }}
          onAskFix={(ref) => {
            askedRefs.push(ref);
          }}
          onRevertSymbol={({ symbolName, kind }) => {
            revertedSymbols.push({ symbolName, kind });
          }}
        />
      </PrimitiveI18nProvider>
    ));

    // Toggle Unified -> Split via SegmentedControl
    const host = container.querySelector('[data-diff-file]');
    expect(host?.getAttribute('data-diff-view')).toBe('unified');
    fireEvent.click(getByRole('button', { name: 'Split' }));
    expect(host?.getAttribute('data-diff-view')).toBe('split');

    // Per-hunk actions via DiffHunkActions
    fireEvent.click(getByRole('button', { name: 'Revert' }));
    fireEvent.click(getByRole('button', { name: 'Ask & Fix' }));
    expect(revertedHunks).toEqual(['packages/engine/src/git/checkpoint-manager.ts']);
    expect(askedRefs).toEqual(['packages/engine/src/git/checkpoint-manager.ts:L142-L144']);

    // Icon-only Revert Changes button opens GlassPopover and invokes onRevertSymbol
    fireEvent.click(getByRole('button', { name: 'Revert Changes' }));
    fireEvent.click(getByRole('button', { name: /rewindSymbol/ }));
    // Display kind `fn` is forwarded as the engine outline kind `function`.
    expect(revertedSymbols).toEqual([{ symbolName: 'rewindSymbol', kind: 'function' }]);
  });

  test('maps display symbol kinds to engine outline kinds', () => {
    expect(toEngineSymbolKind('fn')).toBe('function');
    expect(toEngineSymbolKind('component')).toBe('function_binding');
    expect(toEngineSymbolKind('class')).toBe('class');
    expect(toEngineSymbolKind('method')).toBe('method');
  });
});
