import './setup-dom';
import { afterEach, describe, expect, mock, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import type { UiCapabilityTier } from '@usagii/shared';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { type GenUiBlockPayload, registerGenUiInlineBlocks } from '../src/features/genui';
import { createI18n } from '../src/i18n/catalog';
import type { GenUiBlockState } from '../src/lib/genui-store';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import { InlineBlockHost, sanitizeMediaSrc } from '../src/primitives';
import { createInlineBlockRegistry } from '../src/registries/inlineBlockRegistry';

afterEach(cleanup);

function renderBlock(
  macro: GenUiBlockState['elements'][string],
  overrides: Partial<GenUiBlockPayload> & { readonly autoAcceptSubmit?: boolean } = {},
) {
  const i18n = createI18n('en');
  const registry = createInlineBlockRegistry();
  registerGenUiInlineBlocks(registry);
  const { autoAcceptSubmit, onSubmit, ...rest } = overrides;
  const [block, setBlock] = createSignal<GenUiBlockState>({
    blockId: 'blk-s4',
    turnId: '22222222-2222-4222-8222-222222222222',
    threadId: '11111111-1111-4111-8111-111111111111',
    sourceTier: 'frontier-spec' as UiCapabilityTier,
    root: 'main',
    elements: { main: macro },
    state: {},
    isComplete: true,
    status: 'ready',
  });

  const view = render(() => (
    <PrimitiveI18nProvider i18n={i18n}>
      <InlineBlockHost<GenUiBlockPayload>
        id="test-s4"
        kind="genui-block"
        registry={registry}
        payload={{
          block: block(),
          turnActive: true,
          onSubmit: async (val) => {
            await onSubmit?.(val);
            if (autoAcceptSubmit !== false) {
              setBlock((prev) => ({ ...prev, status: 'submitted', submittedValue: val }));
            }
          },
          onLocalPatch: () => undefined,
          ...rest,
        }}
      />
    </PrimitiveI18nProvider>
  ));
  return { ...view, setBlock };
}

describe('Slice 4 GenUI components', () => {
  test('SecretInput invokes native credential entry and submits only its reference', async () => {
    const globals = window as unknown as Record<string, unknown>;
    const previous = globals.__TAURI_INTERNALS__;
    const inputRef = 'genui:0123456789abcdef0123456789abcdef';
    const nativePrompt = mock(async (_command: string) => inputRef);
    globals.__TAURI_INTERNALS__ = { invoke: nativePrompt };
    const submitted: unknown[] = [];
    try {
      const view = renderBlock(
        {
          type: 'SecretInput',
          props: { title: 'Staging Stripe Key', envVar: 'STRIPE_SECRET_KEY' },
        },
        {
          onSubmit: async (value) => {
            submitted.push(value);
          },
        },
      );
      expect(view.container.querySelector('input[type="password"]')).toBeNull();
      fireEvent.click(view.getByRole('button', { name: 'Provide secret' }));
      await waitFor(() => {
        expect(submitted).toEqual([{ inputRef, envVar: 'STRIPE_SECRET_KEY' }]);
        expect(view.container.querySelector('[data-secret-redacted="true"]')).toBeTruthy();
      });
      expect(nativePrompt).toHaveBeenCalledTimes(1);
      expect(nativePrompt.mock.calls[0]?.[0]).toBe('genui_secret_prompt');
      expect(view.container.textContent).not.toContain(inputRef);
    } finally {
      if (previous === undefined) delete globals.__TAURI_INTERNALS__;
      else globals.__TAURI_INTERNALS__ = previous;
    }
  });

  test('PagedPrompt steps through multi-page grill session and submits all answers', async () => {
    const submitted: unknown[] = [];
    const view = renderBlock(
      {
        type: 'PagedPrompt',
        props: {
          title: 'Architecture Grill',
          pages: [
            {
              id: 'routing',
              question: 'Pick quote wiring',
              kind: 'choice',
              opts: [
                { id: 'callback', label: 'Host callback' },
                { id: 'context', label: 'Shared context' },
              ],
            },
            {
              id: 'notes',
              question: 'Any hard constraint?',
              kind: 'text',
              placeholder: 'Type constraint...',
            },
          ],
        },
      },
      {
        onSubmit: async (val) => {
          submitted.push(val);
        },
      },
    );

    expect(view.getByText('Question 1 of 2')).toBeTruthy();
    fireEvent.click(view.getByText('Host callback'));
    fireEvent.click(view.getByRole('button', { name: 'Next' }));
    expect(view.getByText('Question 2 of 2')).toBeTruthy();
    const ta = view.getByLabelText('Any hard constraint?') as HTMLTextAreaElement;
    fireEvent.input(ta, { target: { value: 'Zero chart deps' } });
    fireEvent.click(view.getByRole('button', { name: 'Submit all (2/2)' }));

    await waitFor(() => {
      expect(submitted).toEqual([{ answers: { routing: 'callback', notes: 'Zero chart deps' } }]);
    });
    expect(view.getByText('Completed (2/2)')).toBeTruthy();
  });

  test('PagedPrompt stays open and retryable if engine rejects submission', async () => {
    const view = renderBlock(
      {
        type: 'PagedPrompt',
        props: {
          title: 'Single Page',
          pages: [
            {
              id: 'p1',
              question: 'Pick one',
              kind: 'choice',
              opts: [{ id: 'a', label: 'Option A' }],
            },
          ],
        },
      },
      {
        autoAcceptSubmit: false,
        onSubmit: async () => {
          view.setBlock((prev) => ({
            ...prev,
            status: 'rejected',
            rejectionCode: 'invalid_value',
          }));
        },
      },
    );

    fireEvent.click(view.getByText('Option A'));
    fireEvent.click(view.getByRole('button', { name: 'Submit all (1/1)' }));

    await waitFor(() => {
      expect(view.queryByText('Completed (1/1)')).toBeNull();
    });
    expect(view.getByRole('button', { name: 'Submit all (1/1)' })).toBeTruthy();
  });

  test('StatRow, Chart (bar/line/donut/radar), InfoCardGrid, MediaCards, and CodeSnippet render cleanly', () => {
    const stat = renderBlock({
      type: 'StatRow',
      props: {
        items: [
          { value: '$7.30Mn', label: 'Total spend', delta: '+4.8%', deltaDir: 'up' },
          { value: '121.8%', label: 'ROI' },
        ],
      },
    });
    expect(stat.getByText('$7.30Mn')).toBeTruthy();
    expect(stat.getByText('+4.8%')).toBeTruthy();
    cleanup();

    for (const kind of ['bar', 'line', 'donut', 'radar'] as const) {
      const chart = renderBlock({
        type: 'Chart',
        props: {
          title: `Demo ${kind}`,
          kind,
          labels: ['Jan', 'Feb', 'Mar'],
          series: [{ name: 'Revenue', values: [10, 20, 30], tone: 'accent' }],
        },
      });
      expect(chart.getByRole('img', { name: `Demo ${kind}` })).toBeTruthy();
      cleanup();
    }

    const grid = renderBlock({
      type: 'InfoCardGrid',
      props: {
        title: 'Release Snapshot',
        chips: ['dev', '0 errors'],
        items: [{ title: 'Primitives', metric: '42', metricContext: 'zero classList' }],
      },
    });
    expect(grid.getByText('Release Snapshot')).toBeTruthy();
    expect(grid.getByText('42')).toBeTruthy();
    cleanup();

    expect(sanitizeMediaSrc('https://evil.example/tracker.png')).toBeNull();
    expect(sanitizeMediaSrc('//evil.example/tracker.png')).toBeNull();
    expect(sanitizeMediaSrc('/\\evil.example/tracker.png')).toBeNull();
    expect(sanitizeMediaSrc('/assets/preview\t1.png')).toBeNull();
    expect(sanitizeMediaSrc('/assets/preview\n1.png')).toBeNull();
    expect(sanitizeMediaSrc('javascript:alert(1)')).toBeNull();
    expect(sanitizeMediaSrc('/assets/preview.png')).toBe('/assets/preview.png');
    expect(sanitizeMediaSrc('asset://localhost/thumb.webp')).toBe('asset://localhost/thumb.webp');

    const media = renderBlock({
      type: 'MediaCards',
      props: {
        title: 'Snapshots',
        layout: 'stack',
        items: [{ variant: 'split', title: 'Dark Mode', src: '/assets/dark.png', chips: ['Dark'] }],
      },
    });
    expect(media.getByText('Dark Mode')).toBeTruthy();
    cleanup();

    const code = renderBlock({
      type: 'CodeSnippet',
      props: {
        filename: 'EmbeddedSection.tsx',
        language: 'TSX',
        code: 'const a = 1;\nconst b = 2;',
        highlightLines: [2],
      },
    });
    expect(code.getByText('EmbeddedSection.tsx')).toBeTruthy();
    expect(code.container.querySelectorAll('[data-highlighted="true"]').length).toBe(1);
  });
});
