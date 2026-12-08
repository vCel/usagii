import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import type { UiCapabilityTier } from '@usagii/shared';
import { createSignal } from 'solid-js';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import {
  formatQuotedReferencesForPrompt,
  type GenUiBlockPayload,
  type GenUiQuotedReference,
  GenUiQuotePopover,
  type GenUiQuoteRequest,
  GenUiReferencedTray,
  registerGenUiInlineBlocks,
} from '../src/features/genui';
import { createI18n } from '../src/i18n/catalog';
import type { GenUiBlockState } from '../src/lib/genui-store';
import { InlineBlockHost } from '../src/primitives';
import { createInlineBlockRegistry } from '../src/registries/inlineBlockRegistry';

afterEach(cleanup);

describe('Slice 5: Quote-to-Composer flow', () => {
  test('clicking Quote opens GlassPopover, commits comment to docked tray, and supports remove/clear', () => {
    const i18n = createI18n('en');
    const registry = createInlineBlockRegistry();
    registerGenUiInlineBlocks(registry);

    const block: GenUiBlockState = {
      blockId: 'blk-quote-1',
      turnId: '22222222-2222-4222-8222-222222222222',
      threadId: '11111111-1111-4111-8111-111111111111',
      sourceTier: 'frontier-spec' as UiCapabilityTier,
      root: 'main',
      elements: {
        main: {
          type: 'StatRow',
          props: {
            title: '2025 YTD Summary',
            items: [{ value: '$7.30Mn', label: 'Total spend', delta: '+4.8%', deltaDir: 'up' }],
          },
        },
      },
      state: {},
      isComplete: true,
      status: 'ready',
    };

    const [quoteReq, setQuoteReq] = createSignal<GenUiQuoteRequest | null>(null);
    const [refs, setRefs] = createSignal<readonly GenUiQuotedReference[]>([]);

    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <InlineBlockHost<GenUiBlockPayload>
          id="quote-test"
          kind="genui-block"
          registry={registry}
          payload={{
            block,
            turnActive: true,
            onSubmit: async () => undefined,
            onLocalPatch: () => undefined,
            onQuote: (req) => setQuoteReq(req),
          }}
        />
        <GenUiQuotePopover
          request={quoteReq()}
          onClose={() => setQuoteReq(null)}
          onCommit={(ref) => setRefs((prev) => [...prev, ref])}
        />
        <GenUiReferencedTray
          references={refs()}
          onRemove={(id) => setRefs((prev) => prev.filter((r) => r.id !== id))}
          onClearAll={() => setRefs([])}
        />
      </PrimitiveI18nProvider>
    ));

    fireEvent.click(view.getByRole('button', { name: 'Quote' }));
    const commentBox = view.getByLabelText('Comment on referenced block') as HTMLTextAreaElement;
    fireEvent.input(commentBox, { target: { value: 'Break this down by region' } });
    fireEvent.click(view.getByRole('button', { name: 'Add to composer' }));

    expect(view.getByText('Referenced blocks (1)')).toBeTruthy();
    expect(view.getByText('Break this down by region')).toBeTruthy();
    expect(formatQuotedReferencesForPrompt(refs())).toContain('Break this down by region');

    fireEvent.click(view.getByRole('button', { name: 'Remove reference 2025 YTD Summary' }));
    expect(view.queryByText('Referenced blocks (1)')).toBeNull();
  });
});
