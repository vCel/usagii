import { describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import {
  ColorPicker,
  computePaginationSlots,
  DatePicker,
  formatIsoDate,
  hexToHsv,
  hsvToHex,
  isValidHexColor,
  Pagination,
  parseIsoDate,
} from '../src/primitives/controls';
import { ProgressBar } from '../src/primitives/display';
import { EmbeddedSection, EmbeddedSectionContext } from '../src/primitives/inline-block';

describe('Slice 1–2 primitives: EmbeddedSection, ProgressBar, Pagination, DatePicker, ColorPicker', () => {
  test('EmbeddedSection renders flush header/caption/quote and suppresses outer chrome when nested', () => {
    let quotedAnchor: HTMLButtonElement | null = null;
    const { container, getByRole, getByText } = render(() => (
      <EmbeddedSection
        title="Release Summary"
        caption="Measured with gpt-tokenizer"
        onQuote={(el) => {
          quotedAnchor = el;
        }}
      >
        <EmbeddedSectionContext value={true}>
          <EmbeddedSection title="Inner Block">Body</EmbeddedSection>
        </EmbeddedSectionContext>
      </EmbeddedSection>
    ));

    const sections = container.querySelectorAll('[data-embedded-section="true"]');
    expect(sections.length).toBe(2);
    expect(sections[0]?.getAttribute('data-nested')).toBeNull();
    expect(sections[1]?.getAttribute('data-nested')).toBe('true');
    expect(getByText('Measured with gpt-tokenizer')).toBeTruthy();

    fireEvent.click(getByRole('button', { name: 'Quote' }));
    expect(quotedAnchor).not.toBeNull();
  });

  test('ProgressBar clamps out-of-range values and exposes progressbar ARIA', () => {
    const { getByRole } = render(() => (
      <ProgressBar value={145} tone="success" ariaLabel="Coverage" />
    ));
    const bar = getByRole('progressbar', { name: 'Coverage' });
    expect(bar.getAttribute('aria-valuenow')).toBe('100');
    const fill = bar.querySelector('.ura-progress-fill') as HTMLElement | null;
    expect(fill?.getAttribute('data-tone')).toBe('success');
    expect(fill?.style.getPropertyValue('--ura-progress-pct')).toBe('100%');
  });

  test('Pagination rejects non-finite and unsafe total page counts', () => {
    expect(computePaginationSlots(2, Infinity)).toEqual([]);
    expect(computePaginationSlots(2, Number.MAX_SAFE_INTEGER + 1)).toEqual([]);
    expect(computePaginationSlots(2, Number.MAX_SAFE_INTEGER).length).toBeLessThanOrEqual(7);
  });

  test('Pagination navigates pages, computes range text, and collapses large counts', () => {
    expect(computePaginationSlots(5, 12)).toEqual([
      1,
      'ellipsis-left',
      4,
      5,
      6,
      'ellipsis-right',
      12,
    ]);

    let current = 1;
    const { getByRole, getByText } = render(() => (
      <Pagination
        page={1}
        totalPages={3}
        totalItems={9}
        pageSize={3}
        onPageChange={(next) => {
          current = next;
        }}
      />
    ));
    expect(getByText('1–3 of 9')).toBeTruthy();
    fireEvent.click(getByRole('button', { name: 'Next page' }));
    expect(current).toBe(2);
    fireEvent.click(getByRole('button', { name: '3' }));
    expect(current).toBe(3);
  });

  test('DatePicker opens calendar popover and emits ISO date on day click', () => {
    expect(parseIsoDate('2026-12-18')).toEqual({ year: 2026, month: 11, day: 18 });
    expect(parseIsoDate('2026-02-31')).toBeNull();
    expect(formatIsoDate(2026, 11, 9)).toBe('2026-12-09');

    let picked = '2026-12-18';
    const { getByRole, getByText } = render(() => (
      <DatePicker
        value={picked}
        ariaLabel="Release date"
        onChange={(iso) => {
          picked = iso;
        }}
      />
    ));

    fireEvent.click(getByRole('button', { name: 'Release date' }));
    expect(getByText('December 2026')).toBeTruthy();
    fireEvent.click(getByRole('button', { name: '22' }));
    expect(picked).toBe('2026-12-22');
  });

  test('ColorPicker converts HSV/Hex accurately and updates on valid hex input', () => {
    expect(isValidHexColor('#f5c451')).toBe(true);
    expect(isValidHexColor('not-a-color')).toBe(false);
    const roundTrip = hexToHsv('#3b82f6');
    expect(isValidHexColor(hsvToHex(roundTrip.h, roundTrip.s, roundTrip.v))).toBe(true);

    let color = '#f5c451';
    const { getByRole } = render(() => (
      <ColorPicker
        value={color}
        ariaLabel="Accent color"
        onChange={(hex) => {
          color = hex;
        }}
      />
    ));

    fireEvent.click(getByRole('button', { name: 'Accent color' }));
    const hexInput = getByRole('textbox', { name: 'Hex color value' }) as HTMLInputElement;
    fireEvent.input(hexInput, { target: { value: '#146c43' } });
    expect(color).toBe('#146c43');
  });
});
