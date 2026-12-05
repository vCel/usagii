import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
import { Button, SectionCard } from '../src/primitives';

afterEach(() => {
  cleanup();
});

describe('SectionCard primitive', () => {
  test('renders compact idle state with title and trailing metadata only', () => {
    const view = render(() => (
      <SectionCard
        ariaLabel="Task list"
        title="Task list"
        idle
        trailing={<span class="font-code ura-ctx-count">0/0</span>}
      >
        <div data-testid="hidden-body">Body content</div>
      </SectionCard>
    ));

    const section = view.getByRole('region', { name: 'Task list' });
    expect(section.getAttribute('data-section-card')).toBe('idle');
    expect(section.className).toContain('ura-ctx-card-idle');
    expect(section.textContent).toContain('Task list');
    expect(section.textContent).toContain('0/0');
    expect(view.queryByTestId('hidden-body')).toBeNull();
  });

  test('renders static titled card and custom header slot', () => {
    const view = render(() => (
      <div>
        <SectionCard
          ariaLabel="Task list"
          title="Task list"
          trailing={<span class="font-code ura-ctx-count">1/2</span>}
        >
          <div data-testid="task-body">Items</div>
        </SectionCard>
        <SectionCard ariaLabel="Project" header={<header data-testid="custom-head">usagii</header>}>
          <div data-testid="project-body">Branch</div>
        </SectionCard>
      </div>
    ));

    const tasks = view.getByRole('region', { name: 'Task list' });
    expect(tasks.getAttribute('data-section-card')).toBe('open');
    expect(view.getByTestId('task-body').textContent).toBe('Items');
    expect(view.getByTestId('custom-head').textContent).toBe('usagii');
    expect(view.getByTestId('project-body').textContent).toBe('Branch');
  });

  test('supports collapsible disclosure in uncontrolled and controlled modes', () => {
    const [open, setOpen] = createSignal(true);
    const view = render(() => (
      <div>
        <SectionCard
          ariaLabel="Subagents"
          title="Subagents"
          collapsible
          open={open()}
          onOpenChange={setOpen}
          trailing={<span>2 active</span>}
        >
          <div data-testid="subagents-body">Worker rows</div>
        </SectionCard>
        <SectionCard ariaLabel="Notes" title="Notes" collapsible defaultOpen={false}>
          <div data-testid="notes-body">Saved notes</div>
        </SectionCard>
      </div>
    ));

    const subagentsBtn = view.getByRole('button', { name: /Subagents/i });
    expect(subagentsBtn.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(subagentsBtn);
    expect(open()).toBe(false);
    expect(subagentsBtn.getAttribute('aria-expanded')).toBe('false');

    const notesBtn = view.getByRole('button', { name: /Notes/i });
    expect(notesBtn.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(notesBtn);
    expect(notesBtn.getAttribute('aria-expanded')).toBe('true');
  });

  test('Button supports fullWidth and info tone on standardized sm/md/lg scale', () => {
    const view = render(() => (
      <Button variant="secondary" tone="info" size="sm" fullWidth>
        Merge main
      </Button>
    ));

    const btn = view.getByRole('button', { name: 'Merge main' });
    expect(btn.getAttribute('data-size')).toBe('sm');
    expect(btn.getAttribute('data-tone')).toBe('info');
    expect(btn.className).toContain('w-full');
    expect(btn.className).toContain('ura-btn-sm');
    expect(btn.className).toContain('ura-btn-tone-info');
    expect(btn.parentElement?.className).toContain('w-full');
  });
});
