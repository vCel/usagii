import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import { PrimitiveI18nProvider } from '../src/components/primitives/shared';
import {
  type ProviderUsageMeterEntry,
  UsageLimitRings,
} from '../src/features/usage/UsageLimitRings';
import { createI18n } from '../src/i18n/catalog';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import {
  isUsageMeterOverflowActive,
  UsageMeter,
  UsageMeterBar,
  UsageMeterSparkbar,
  usageMeterTone,
} from '../src/primitives/display/UsageMeter';

afterEach(cleanup);

describe('UsageMeter primitive', () => {
  test('usageMeterTone maps thresholds consistently across green/yellow/red', () => {
    expect(usageMeterTone(100)).toBe('success');
    expect(usageMeterTone(50)).toBe('success');
    expect(usageMeterTone(49)).toBe('warning');
    expect(usageMeterTone(21)).toBe('warning');
    expect(usageMeterTone(20)).toBe('error');
    expect(usageMeterTone(0)).toBe('error');
    expect(usageMeterTone(-10)).toBe('error');
    expect(usageMeterTone(140)).toBe('success');
  });

  test('isUsageMeterOverflowActive prioritizes monthly depletion before morphing to overflow', () => {
    // Monthly still > 0%: stay solid even when weekly hits 0%
    expect(
      isUsageMeterOverflowActive({
        billing: 'quota',
        shortPctLeft: 0,
        weeklyPctLeft: 0,
        monthlyPctLeft: 40,
        overflowEnabled: true,
      }),
    ).toBe(false);

    // Monthly depleted to 0% with overflow enabled: overflow becomes active
    expect(
      isUsageMeterOverflowActive({
        billing: 'quota',
        shortPctLeft: 0,
        weeklyPctLeft: 0,
        monthlyPctLeft: 0,
        overflowEnabled: true,
      }),
    ).toBe(true);

    // Without monthly limit, weekly hitting 0% activates overflow
    expect(
      isUsageMeterOverflowActive({
        billing: 'quota',
        weeklyPctLeft: 0,
        overflowEnabled: true,
      }),
    ).toBe(true);

    // Prepaid credit activates overflow at 0% only when overflowEnabled is true
    expect(
      isUsageMeterOverflowActive({
        billing: 'credit',
        creditPctLeft: 12,
        overflowEnabled: true,
      }),
    ).toBe(false);
    expect(
      isUsageMeterOverflowActive({
        billing: 'credit',
        creditPctLeft: 0,
        overflowEnabled: false,
      }),
    ).toBe(false);
    expect(
      isUsageMeterOverflowActive({
        billing: 'credit',
        creditPctLeft: 0,
        overflowEnabled: true,
      }),
    ).toBe(true);
    // Backward-compatible fallback to weeklyPctLeft when creditPctLeft is omitted
    expect(
      isUsageMeterOverflowActive({
        billing: 'credit',
        weeklyPctLeft: 0,
        overflowEnabled: true,
      }),
    ).toBe(true);

    // Unbounded pay-as-you-go is always active
    expect(isUsageMeterOverflowActive({ billing: 'unbounded' })).toBe(true);
  });

  test('renders split-arc (short + weekly) with independent per-arc semantic tones', () => {
    const view = render(() => (
      <UsageMeter
        billing="quota"
        shortPctLeft={18}
        weeklyPctLeft={74}
        center={<span data-testid="center-logo">logo</span>}
      />
    ));

    const shortArc = view.container.querySelector('[data-arc="short"]');
    const weeklyArc = view.container.querySelector('[data-arc="weekly"]');
    expect(shortArc).toBeTruthy();
    expect(weeklyArc).toBeTruthy();
    expect(shortArc?.getAttribute('data-tone')).toBe('error');
    expect(weeklyArc?.getAttribute('data-tone')).toBe('success');

    // Center overlay sits inside dedicated flex wrapper, outside SVG transform layers
    const centerOverlay = view.container.querySelector('.ura-usage-meter-center');
    expect(centerOverlay?.contains(view.getByTestId('center-logo'))).toBe(true);
  });

  test('omits top short arc cleanly when shortPctLeft is null/undefined', () => {
    const view = render(() => <UsageMeter billing="quota" weeklyPctLeft={42} />);
    expect(view.container.querySelector('[data-arc="short"]')).toBeNull();
    const weeklyArc = view.container.querySelector('[data-arc="weekly"]');
    expect(weeklyArc?.getAttribute('data-tone')).toBe('warning');
  });

  test('morphs outer monthly solid ring into blue dashed overflow ring when monthly hits 0%', () => {
    const [monthly, setMonthly] = createSignal(65);
    const view = render(() => (
      <UsageMeter
        billing="quota"
        shortPctLeft={10}
        weeklyPctLeft={0}
        monthlyPctLeft={monthly()}
        overflowEnabled
      />
    ));

    const solidLayer = view.container.querySelector('[data-layer="outer-solid"]');
    const dashedLayer = view.container.querySelector('[data-layer="outer-dashed"]');
    expect(solidLayer?.getAttribute('data-active')).toBe('true');
    expect(dashedLayer?.getAttribute('data-active')).toBe('false');

    // Deplete monthly limit → solid ring fades out and blue dashed overflow ring animates in
    setMonthly(0);
    expect(solidLayer?.getAttribute('data-active')).toBe('false');
    expect(dashedLayer?.getAttribute('data-active')).toBe('true');
    expect(view.container.querySelector('[data-arc="overflow"]')?.getAttribute('data-tone')).toBe(
      'info',
    );
  });

  test('renders prepaid credit ring using creditPctLeft', () => {
    const view = render(() => <UsageMeter billing="credit" creditPctLeft={18} />);
    const creditArc = view.container.querySelector('[data-arc="credit"]');
    expect(creditArc).toBeTruthy();
    expect(creditArc?.getAttribute('data-tone')).toBe('error');
    expect(
      view.container.querySelector('[data-layer="outer-dashed"]')?.getAttribute('data-active'),
    ).toBe('false');
  });

  test('renders unbounded pay-as-you-go as a single blue dashed ring', () => {
    const view = render(() => <UsageMeter billing="unbounded" />);
    const unboundedArc = view.container.querySelector('[data-arc="unbounded"]');
    expect(unboundedArc).toBeTruthy();
    expect(unboundedArc?.getAttribute('data-tone')).toBe('info');
    expect(
      view.container.querySelector('[data-layer="outer-dashed"]')?.getAttribute('data-active'),
    ).toBe('false');
  });

  test('UsageMeterBar and UsageMeterSparkbar expose progress semantics and normalized bars', () => {
    const view = render(() => (
      <div>
        <UsageMeterBar pctLeft={34} />
        <UsageMeterSparkbar values={[2, 6, 4, 8, 5, 3, 9]} />
      </div>
    ));

    const bar = view.getByRole('progressbar');
    expect(bar.getAttribute('aria-valuenow')).toBe('34');
    const fill = view.container.querySelector('.ura-usage-bar-fill');
    expect(fill?.getAttribute('data-tone')).toBe('warning');

    const sparkCols = view.container.querySelectorAll('.ura-usage-sparkbar-col');
    expect(sparkCols.length).toBe(7);
    expect(sparkCols[6]?.getAttribute('data-current')).toBe('true');
  });
});

describe('UsageLimitRings feature', () => {
  test('renders nothing at all without meters (no fabricated defaults)', () => {
    const i18n = createI18n('en');
    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <UsageLimitRings />
      </PrimitiveI18nProvider>
    ));
    expect(view.container.innerHTML).toBe('');

    const empty = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <UsageLimitRings meters={() => []} />
      </PrimitiveI18nProvider>
    ));
    expect(empty.container.querySelector('fieldset')).toBeNull();
    expect(empty.container.querySelectorAll('button')).toHaveLength(0);
  });

  test('renders one ring per meter in the given order and hides when meters empty out', () => {
    const i18n = createI18n('en');
    const [meters, setMeters] = createSignal<readonly ProviderUsageMeterEntry[]>([
      {
        id: 'b',
        providerId: 'gemini-subscription',
        label: 'Beta',
        billing: 'quota',
        weeklyLimit: { pctLeft: 40, resetLabel: '2d' },
      },
      {
        id: 'a',
        providerId: 'claude-subscription',
        label: 'Alpha',
        billing: 'quota',
        weeklyLimit: { pctLeft: 70, resetLabel: '3d' },
      },
    ]);
    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <UsageLimitRings meters={meters} />
      </PrimitiveI18nProvider>
    ));
    const labels = Array.from(view.container.querySelectorAll('button')).map((b) =>
      b.getAttribute('aria-label'),
    );
    expect(labels).toEqual(['Beta usage', 'Alpha usage']);
    setMeters([]);
    expect(view.container.querySelector('fieldset')).toBeNull();
  });

  test('popover has no cache-savings footer and offers Customize meters…', async () => {
    const i18n = createI18n('en');
    let customized = 0;
    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <UsageLimitRings
          meters={() => [
            {
              id: 'claude-quota',
              providerId: 'claude-subscription',
              label: 'Claude',
              billing: 'quota',
              shortLimit: { pctLeft: 80, resetLabel: '1h' },
              weeklyLimit: { pctLeft: 60, resetLabel: '4d' },
            },
          ]}
          onCustomize={() => {
            customized += 1;
          }}
        />
      </PrimitiveI18nProvider>
    ));
    fireEvent.click(view.getByRole('button', { name: 'Claude usage' }));
    const customize = await waitFor(() => view.getByRole('button', { name: 'Customize meters…' }));
    expect(view.queryByText(/Local cache saved/)).toBeNull();
    expect(view.queryByText(/tokens$/)).toBeNull();
    fireEvent.click(customize);
    expect(customized).toBe(1);
  });

  test('triggers have no resting box (bg-transparent border-transparent) and open provider popover on click', async () => {
    const i18n = createI18n('en');
    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <UsageLimitRings
          meters={() => [
            {
              id: 'claude-quota',
              providerId: 'claude-subscription',
              label: 'Claude',
              billing: 'quota',
              shortLimit: { pctLeft: 90, resetLabel: '2h 15m' },
              weeklyLimit: { pctLeft: 90, resetLabel: '6d 22h' },
            },
          ]}
        />
      </PrimitiveI18nProvider>
    ));

    const claudeBtn = view.getByRole('button', { name: 'Claude usage' });
    expect(claudeBtn.className).toContain('bg-transparent');
    expect(claudeBtn.className).toContain('border-transparent');
    expect(claudeBtn.className).toContain('w-control-height');
    expect(claudeBtn.className).toContain('h-control-height');
    expect(claudeBtn.className).not.toContain('hover:border-border-subtle');
    expect(claudeBtn.className).not.toContain('aria-expanded:border-border-subtle');

    fireEvent.click(claudeBtn);
    await waitFor(() => {
      expect(view.getByText('Claude')).toBeTruthy();
      expect(view.getByText('5-hour')).toBeTruthy();
      expect(view.getByText('Weekly')).toBeTruthy();
    });
  });

  test('renders unbounded pay-as-you-go and credit+overflow meters inside GlassPopover', async () => {
    const i18n = createI18n('en');
    const [meters] = createSignal<readonly ProviderUsageMeterEntry[]>([
      {
        id: 'openai-api',
        providerId: 'openai',
        label: 'OpenAI API',
        billing: 'unbounded',
        sessionSpend: '$0.42',
        monthSpend: '$18.70',
        sevenDaySpend: [1.2, 2.4, 1.8, 3.1, 2.0, 1.5, 4.2],
      },
      {
        id: 'openrouter',
        providerId: 'openrouter',
        label: 'OpenRouter',
        billing: 'credit',
        creditBalance: { pctLeft: 0, resetLabel: '$0 / $50' },
        overflowEnabled: true,
        overflowSpend: '$3.85',
      },
    ]);

    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <UsageLimitRings meters={meters} />
      </PrimitiveI18nProvider>
    ));

    fireEvent.click(view.getByRole('button', { name: 'OpenAI API usage' }));
    await waitFor(() => {
      expect(view.getByText('Pay-as-you-go')).toBeTruthy();
      expect(view.getByText('$0.42')).toBeTruthy();
      expect(view.getByText('$18.70')).toBeTruthy();
      expect(view.getByText('7-day spend')).toBeTruthy();
    });

    fireEvent.click(view.getByRole('button', { name: 'OpenRouter usage' }));
    await waitFor(() => {
      expect(view.getByText('Overflow active')).toBeTruthy();
      expect(view.getByText('Billing pay-as-you-go')).toBeTruthy();
      expect(view.getByText('$3.85')).toBeTruthy();
    });
  });
});
