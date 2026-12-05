import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, render } from '@solidjs/testing-library';
import { Input } from '../src/components/primitives/Input';
import { PropertyGroup, PropertyRow } from '../src/primitives/form';

afterEach(cleanup);

describe('connection form surfaces', () => {
  test('an inset group keeps its heading and stacked field inside one surface', () => {
    const view = render(() => (
      <PropertyGroup label="Connection" inset>
        <PropertyRow label="Base URL" layout="stacked">
          <Input
            label="Base URL"
            hideLabel
            value="https://api.example"
            readOnly
            onInput={() => {}}
          />
        </PropertyRow>
      </PropertyGroup>
    ));
    const group = view.getByRole('region', { name: 'Connection' });
    expect(group.dataset.inset).toBe('true');
    const field = view.getByLabelText('Base URL') as HTMLInputElement;
    expect(field.readOnly).toBe(true);
    expect(field.disabled).toBe(false);
    field.focus();
    expect(document.activeElement).toBe(field);
    expect(field.closest('.ura-prop-row')?.getAttribute('data-layout')).toBe('stacked');
  });

  test('bare groups retain their surface-free contract even when inset was requested', () => {
    const view = render(() => (
      <PropertyGroup label="Catalog" bare inset>
        Entries
      </PropertyGroup>
    ));
    const group = view.getByRole('region', { name: 'Catalog' });
    expect(group.dataset.inset).toBeUndefined();
    expect(group.querySelector('[data-bare="true"]')).not.toBeNull();
  });

  test('a read-only input cannot offer a clear action', () => {
    const view = render(() => (
      <Input
        label="Fixed endpoint"
        value="https://api.example"
        readOnly
        clearable
        onInput={() => {}}
      />
    ));
    expect(view.queryByRole('button')).toBeNull();
    expect((view.getByLabelText('Fixed endpoint') as HTMLInputElement).value).toBe(
      'https://api.example',
    );
  });
});
