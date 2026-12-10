import { afterEach, describe, expect, mock, test } from 'bun:test';
import { cleanup, fireEvent, render, within } from '@solidjs/testing-library';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import { RadioRowList, type RadioRowOption } from '../src/primitives/controls/RadioRowList';

afterEach(() => {
  cleanup();
});

const options: readonly RadioRowOption[] = [
  {
    id: 'direct',
    label: 'Direct (no harness)',
    description: 'Calls the endpoint without a harness.',
  },
  {
    id: 'codex',
    label: 'OpenAI Codex',
    description: 'Runs the Codex CLI against this endpoint.',
    disabledReason: 'Not installed',
  },
  { id: 'opencode', label: 'OpenCode', description: 'Runs OpenCode against this endpoint.' },
];

function renderList(onChange = mock((_id: string) => {})) {
  return render(() => (
    <RadioRowList label="Assigned Harnesses" options={options} value="direct" onChange={onChange} />
  ));
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function rowRadio(group: HTMLElement, label: string): HTMLElement {
  return within(group).getByRole('radio', { name: new RegExp(`^${escapeRegExp(label)}`) });
}

function rowFor(group: HTMLElement, label: string): HTMLElement {
  return rowRadio(group, label).closest('label') as HTMLElement;
}

function checkedValues(group: HTMLElement): string[] {
  return within(group)
    .getAllByRole('radio')
    .filter((radio) => (radio as HTMLInputElement).checked)
    .map((radio) => (radio as HTMLInputElement).value);
}

function renderControlled(onChange = mock((_id: string) => {})) {
  const [value, setValue] = createSignal<string | null>('direct');
  const [disabled, setDisabled] = createSignal(false);
  const view = render(() => (
    <RadioRowList
      label="Assigned Harnesses"
      options={options}
      value={value()}
      disabled={disabled()}
      onChange={onChange}
    />
  ));
  return { ...view, setValue, setDisabled };
}

describe('RadioRowList exclusive choice primitive', () => {
  test('renders one radio per option inside a named radiogroup, checks only the value, and has no checkboxes', () => {
    const view = renderList();
    const group = view.getByRole('radiogroup', { name: 'Assigned Harnesses' });
    const radios = within(group).getAllByRole('radio');
    expect(radios).toHaveLength(options.length);
    expect(view.queryAllByRole('checkbox')).toHaveLength(0);
    const checked = radios.filter(
      (radio) =>
        radio.getAttribute('aria-checked') === 'true' || (radio as HTMLInputElement).checked,
    );
    expect(checked).toHaveLength(1);
    expect(checked[0]).toBe(rowRadio(group, 'Direct (no harness)'));
  });

  test('choosing an enabled row calls onChange with its id', () => {
    const onChange = mock((_id: string) => {});
    const view = renderList(onChange);
    fireEvent.click(
      rowRadio(view.getByRole('radiogroup', { name: 'Assigned Harnesses' }), 'OpenCode'),
    );
    expect(onChange).toHaveBeenCalledWith('opencode');
  });

  test('a disabled row is read-only, shows its reason, and cannot be chosen', () => {
    const onChange = mock((_id: string) => {});
    const view = renderList(onChange);
    const group = view.getByRole('radiogroup', { name: 'Assigned Harnesses' });
    const codex = rowRadio(group, 'OpenAI Codex');
    expect(
      (codex as HTMLInputElement).disabled || codex.getAttribute('aria-disabled') === 'true',
    ).toBe(true);
    expect(within(group).getByText('Not installed')).toBeTruthy();
    fireEvent.click(codex);
    expect(onChange).not.toHaveBeenCalled();
  });

  test('arrow keys move focus to the next and previous enabled rows and skip the disabled row', () => {
    const view = renderList();
    const group = view.getByRole('radiogroup', { name: 'Assigned Harnesses' });
    const direct = rowRadio(group, 'Direct (no harness)');
    const opencode = rowRadio(group, 'OpenCode');
    direct.focus();
    fireEvent.keyDown(direct, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(opencode);
    fireEvent.keyDown(opencode, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(direct);
  });

  test('each row carries its name and its explanation, linked to the radio by aria-describedby', () => {
    const view = renderList();
    const group = view.getByRole('radiogroup', { name: 'Assigned Harnesses' });
    for (const option of options) {
      const radio = rowRadio(group, option.label);
      const describedBy = radio.getAttribute('aria-describedby')?.split(' ') ?? [];
      const explanation = describedBy
        .map((id) => document.getElementById(id)?.textContent ?? '')
        .join(' ');
      expect(explanation).toContain(option.description ?? '');
    }
  });

  test('an external change to value moves the checked radio and the row highlight', () => {
    const view = renderControlled();
    const group = view.getByRole('radiogroup', { name: 'Assigned Harnesses' });
    view.setValue('opencode');
    expect(checkedValues(group)).toEqual(['opencode']);
    expect(rowFor(group, 'OpenCode').getAttribute('data-checked')).toBe('true');
    expect(rowFor(group, 'Direct (no harness)').hasAttribute('data-checked')).toBe(false);
  });

  test('a staged click the consumer has not stored keeps the stored row checked and highlighted', () => {
    const onChange = mock((_id: string) => {});
    const view = renderControlled(onChange);
    const group = view.getByRole('radiogroup', { name: 'Assigned Harnesses' });
    fireEvent.click(rowRadio(group, 'OpenCode'));
    expect(onChange).toHaveBeenCalledWith('opencode');
    expect(checkedValues(group)).toEqual(['direct']);
    expect(rowFor(group, 'Direct (no harness)').getAttribute('data-checked')).toBe('true');
    expect(rowFor(group, 'OpenCode').hasAttribute('data-checked')).toBe(false);
  });

  test('a staged click moves the check once the consumer stores the new value', () => {
    const view = renderControlled();
    const group = view.getByRole('radiogroup', { name: 'Assigned Harnesses' });
    fireEvent.click(rowRadio(group, 'OpenCode'));
    view.setValue('opencode');
    expect(checkedValues(group)).toEqual(['opencode']);
    expect(rowFor(group, 'OpenCode').getAttribute('data-checked')).toBe('true');
    expect(rowFor(group, 'Direct (no harness)').hasAttribute('data-checked')).toBe(false);
  });

  test('a rejected async change restores the stored row and leaves exactly one radio checked', async () => {
    const asyncSpy = mock((_id: string) => Promise.resolve(false));
    const onChange = mock((id: string) => {
      void asyncSpy(id);
    });
    const view = renderControlled(onChange);
    const group = view.getByRole('radiogroup', { name: 'Assigned Harnesses' });
    fireEvent.click(rowRadio(group, 'OpenCode'));
    await Promise.resolve();
    expect(onChange).toHaveBeenCalledWith('opencode');
    expect(checkedValues(group)).toEqual(['direct']);
    expect(rowFor(group, 'Direct (no harness)').getAttribute('data-checked')).toBe('true');
  });

  test('an arrow key moves focus and asks for the next row, but keeps the stored row checked until it is stored', () => {
    const onChange = mock((_id: string) => {});
    const view = renderControlled(onChange);
    const group = view.getByRole('radiogroup', { name: 'Assigned Harnesses' });
    const direct = rowRadio(group, 'Direct (no harness)');
    direct.focus();
    fireEvent.keyDown(direct, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(rowRadio(group, 'OpenCode'));
    expect(onChange).toHaveBeenCalledWith('opencode');
    expect(checkedValues(group)).toEqual(['direct']);
  });

  test('disabled disables every row, keeps the reasons, and ignores clicks and arrow keys until it clears', () => {
    const onChange = mock((_id: string) => {});
    const view = renderControlled(onChange);
    const group = view.getByRole('radiogroup', { name: 'Assigned Harnesses' });
    view.setDisabled(true);
    expect(group.getAttribute('aria-disabled')).toBe('true');
    for (const radio of within(group).getAllByRole('radio')) {
      expect((radio as HTMLInputElement).disabled).toBe(true);
    }
    expect(rowFor(group, 'OpenCode').getAttribute('data-disabled')).toBe('true');
    expect(within(group).getByText('Not installed')).toBeTruthy();
    fireEvent.click(rowRadio(group, 'OpenCode'));
    fireEvent.keyDown(rowRadio(group, 'Direct (no harness)'), { key: 'ArrowDown' });
    expect(onChange).not.toHaveBeenCalled();

    view.setDisabled(false);
    expect(group.hasAttribute('aria-disabled')).toBe(false);
    fireEvent.click(rowRadio(group, 'OpenCode'));
    expect(onChange).toHaveBeenCalledWith('opencode');
  });
});
