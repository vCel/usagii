import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
import { ComponentKitShowcase } from '../src/dev/ComponentKitShowcase';
import { DiffHunkActions } from '../src/features/diff/DiffHunkActions';
import { cn } from '../src/lib/cn';
import {
  Button,
  ChevronRight,
  DetentSlider,
  GlassToastHost,
  Icon,
  IconButton,
  PillButton,
  Plus,
  RangeSlider,
  ShieldCheck,
  SplitMenuButton,
  TagChipInput,
  toast,
} from '../src/primitives';
import { CommitGraph } from '../src/primitives/display';

afterEach(() => {
  cleanup();
});

describe('@usagii/ui premade component library', () => {
  test('cn() merges Tailwind utility overrides without duplicating conflicting tokens', () => {
    const isHidden = false;
    expect(cn('inline-flex px-4 mt-1', 'mt-4 w-full')).toBe('inline-flex px-4 mt-4 w-full');
    expect(cn('p-2', isHidden && 'p-4', undefined, 'gap-1.5')).toBe('p-2 gap-1.5');
  });

  test('Button and PillButton apply optical asymmetric padding and merge caller class overrides via cn()', () => {
    const view = render(() => (
      <div>
        <Button size="sm" leadingIcon={<Plus class="w-4 h-4" />}>
          Add
        </Button>
        <Button size="md" trailingIcon={<ChevronRight class="w-4 h-4" />}>
          Next
        </Button>
        <PillButton size="md" class="mt-4 w-full">
          Plain
        </PillButton>
        <Button radius="row" size="sm">
          Row
        </Button>
      </div>
    ));

    const addBtn = view.getByRole('button', { name: 'Add' });
    expect(addBtn.className).toContain('pl-2.5');
    expect(addBtn.className).toContain('pr-3.5');
    expect(addBtn.className).toContain('gap-1.5');
    expect(addBtn.className).toContain('leading-none');

    const nextBtn = view.getByRole('button', { name: 'Next' });
    expect(nextBtn.className).toContain('pl-4');
    expect(nextBtn.className).toContain('pr-3');

    const plainBtn = view.getByRole('button', { name: 'Plain' });
    expect(plainBtn.className).toContain('px-4');
    expect(plainBtn.className).toContain('mt-4');
    expect(plainBtn.className).toContain('w-full');

    const rowBtn = view.getByRole('button', { name: 'Row' });
    expect(rowBtn.getAttribute('data-radius')).toBe('row');
    expect(rowBtn.className).toContain('rounded-control');
  });

  test('IconButton renders an accessible equal-dimension icon-only button', () => {
    let clicks = 0;
    const view = render(() => (
      <IconButton
        ariaLabel="Toggle shield"
        size="sm"
        active
        icon={<ShieldCheck class="w-4 h-4" />}
        onClick={() => {
          clicks += 1;
        }}
      />
    ));

    const btn = view.getByRole('button', { name: 'Toggle shield' });
    expect(btn.className).toContain('ura-btn-icon-only');
    expect(btn.className).toContain('p-0');
    expect(btn.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(btn);
    expect(clicks).toBe(1);
  });

  test('Icon isolates opticalOffset onto a wrapper span so inner SVG hover scale never overwrites nudges', () => {
    const view = render(() => (
      <div>
        <ShieldCheck data-testid="shield" class="w-4 h-4" />
        <ChevronRight data-testid="chevron" class="w-4 h-4" />
        <Plus data-testid="plus" opticalOffset={{ x: 1, y: -1 }} class="w-4 h-4" />
      </div>
    ));

    const shield = view.getByTestId('shield');
    expect(shield.tagName.toLowerCase()).toBe('svg');
    expect(shield.getAttribute('class')).toContain('ura-icon-svg');
    expect(shield.getAttribute('class')).toContain('block');
    expect(shield.parentElement?.className).toContain('ura-icon-optical-wrap');
    expect(shield.parentElement?.getAttribute('data-optical-y')).toBe('-0.5');

    const chevron = view.getByTestId('chevron');
    expect(chevron.parentElement?.className).toContain('ura-icon-optical-wrap');
    expect(chevron.parentElement?.getAttribute('data-optical-x')).toBe('0.5');

    const plus = view.getByTestId('plus');
    expect(plus.parentElement?.className).toContain('ura-icon-optical-wrap');
    expect(plus.parentElement?.getAttribute('data-optical-x')).toBe('1');
    expect(plus.parentElement?.getAttribute('data-optical-y')).toBe('-1');
    expect(Icon).toBeDefined();
  });

  test('Motion and index stylesheets enforce stationary no-zoom buttons, optical SVG sizing, popover cascade, bounded Inspector scroll, and smooth DetentSlider transitions', () => {
    const motionCss = readFileSync(resolve(import.meta.dir, '../src/styles/motion.css'), 'utf8');
    const indexCss = readFileSync(resolve(import.meta.dir, '../src/styles/index.css'), 'utf8');

    expect(motionCss).toContain('.ura-icon-pressable svg');
    expect(motionCss).toContain('display: block;');
    expect(motionCss).not.toContain('scale(1.125)');
    expect(motionCss).not.toContain('scale(1.03)');

    expect(indexCss).toContain('.ura-cmp-trigger-icon > .ura-icon-optical-wrap');
    expect(indexCss).toContain('.ura-cmp-trigger-icon svg');
    expect(indexCss).toContain('[data-popover-surface="true"]');
    expect(indexCss).toContain('transform: translateY(6px);');
    expect(indexCss).toContain('.ura-ctx-diff-scroll');
    expect(indexCss).toContain('max-height: clamp(160px, 34vh, 260px);');
    expect(indexCss).toContain(
      '.ura-effort-slider[data-dragging="true"][data-snapping="true"] .ura-effort-fill',
    );
    expect(indexCss).toContain('left var(--ura-effort-snap-time)');
    expect(indexCss).toContain('width var(--ura-effort-snap-time)');
  });

  test('SplitMenuButton supports labeled Open primary half, section dividers, and checked toggle items', () => {
    let openedPrimary = 0;
    const picked: string[] = [];
    const view = render(() => (
      <SplitMenuButton
        label="Open in Visual Studio Code"
        textLabel="Open"
        icon={() => <Plus class="w-3.5 h-3.5" />}
        onClick={() => {
          openedPrimary += 1;
        }}
        menuLabel="Open in desktop app"
        items={[
          { id: 'vscode', label: 'Open in Visual Studio Code', section: 'IDEs', isDefault: true },
          { id: 'explorer', label: 'Open in File Explorer', section: 'Explorers' },
          { id: 'wrap', label: 'Wrap lines', section: 'View', checked: true },
        ]}
        onSelect={(id) => picked.push(id)}
      />
    ));

    fireEvent.click(view.getByRole('button', { name: 'Open in Visual Studio Code' }));
    expect(openedPrimary).toBe(1);

    fireEvent.click(view.getByRole('button', { name: 'Open in desktop app' }));
    expect(view.getByText('IDEs')).toBeTruthy();
    expect(view.getByText('Explorers')).toBeTruthy();
    fireEvent.click(view.getByRole('menuitem', { name: 'Open in File Explorer' }));
    expect(picked).toEqual(['explorer']);
  });

  test('CommitGraph honors laneHint to render a blue Lane 1 worktree curve beside main Lane 0', () => {
    const view = render(() => (
      <CommitGraph
        compact
        items={[
          {
            id: 'wt-live',
            shortId: 'worktree',
            title: 'Active worktree branch',
            author: 'Worktree',
            timeLabel: 'now',
            parents: ['main-head'],
            refs: ['usagii/feature-a'],
            laneHint: 1,
          },
          {
            id: 'main-head',
            shortId: 'd5f7d49',
            title: 'fix(ui): animate ThinkingBlock',
            author: 'Alice',
            timeLabel: '1d',
            parents: ['main-prev'],
            refs: ['main'],
          },
          {
            id: 'main-prev',
            shortId: '5a56fc1',
            title: 'fix(engine): isolate engine tests',
            author: 'Alice',
            timeLabel: '1d',
          },
        ]}
      />
    ));

    expect(view.container.querySelector('[data-lane-color="1"]')).toBeTruthy();
    expect(view.container.querySelector('[data-lane-color="0"]')).toBeTruthy();
  });

  test('DiffHunkActions compact mode renders icon-only Revert and Ask & Fix buttons with accessible names', () => {
    let reverted = 0;
    let asked = 0;
    const view = render(() => (
      <DiffHunkActions
        filePath="packages/ui/src/AppShell.tsx"
        startLine={42}
        compact
        onRevert={() => {
          reverted += 1;
        }}
        onAskFix={() => {
          asked += 1;
        }}
      />
    ));

    const revertBtn = view.getByRole('button', { name: 'Revert' });
    const askBtn = view.getByRole('button', { name: 'Ask & Fix' });
    expect(revertBtn.className).toContain('ura-icon-pressable');
    expect(askBtn.className).toContain('ura-icon-pressable');
    fireEvent.click(revertBtn);
    fireEvent.click(askBtn);
    expect(reverted).toBe(1);
    expect(asked).toBe(1);
  });

  test('RangeSlider supports keyboard increments, Home/End, and ARIA value attributes', () => {
    const [val, setVal] = createSignal(50);
    const view = render(() => (
      <RangeSlider
        ariaLabel="Zoom level"
        label="Zoom"
        valueText={`${val()}%`}
        min={25}
        max={100}
        step={5}
        value={val()}
        onChange={setVal}
      />
    ));

    const slider = view.getByRole('slider', { name: 'Zoom level' });
    expect(slider.getAttribute('aria-valuenow')).toBe('50');
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(val()).toBe(55);
    fireEvent.keyDown(slider, { key: 'End' });
    expect(val()).toBe(100);
    fireEvent.keyDown(slider, { key: 'Home' });
    expect(val()).toBe(25);
  });

  test('TagChipInput adds trimmed unique tags on Enter/comma and removes via Backspace or chip dismiss', () => {
    const [tags, setTags] = createSignal<readonly string[]>(['solid']);
    const view = render(() => (
      <TagChipInput label="Skills" tags={tags()} maxTags={3} onChange={setTags} />
    ));

    const input = view.getByLabelText('Skills') as HTMLInputElement;
    fireEvent.input(input, { target: { value: 'tailwind, solid, cn' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(tags()).toEqual(['solid', 'tailwind', 'cn']);

    fireEvent.click(view.getByRole('button', { name: 'Remove tailwind' }));
    expect(tags()).toEqual(['solid', 'cn']);

    fireEvent.keyDown(input, { key: 'Backspace' });
    expect(tags()).toEqual(['solid']);
  });

  test('toast controller spawns and dismisses notifications inside GlassToastHost', () => {
    const view = render(() => <GlassToastHost />);
    const id = toast.success('Component kit saved');
    expect(view.getByText('Component kit saved')).toBeTruthy();
    toast.dismiss(id);
    expect(view.queryByText('Component kit saved')).toBeNull();
  });

  test('DetentSlider updates CSS custom property smoothly on selection change', () => {
    const [value, setValue] = createSignal(0);
    const view = render(() => (
      <DetentSlider
        ariaLabel="Effort"
        value={value()}
        onChange={setValue}
        options={[
          { id: 'low', label: 'Low' },
          { id: 'med', label: 'Med' },
          { id: 'high', label: 'High' },
        ]}
      />
    ));

    const slider = view.getByRole('slider', { name: 'Effort' });
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(value()).toBe(1);
    expect(slider.style.getPropertyValue('--ura-effort-pct')).toBe('0.5');
  });

  test('ComponentKitShowcase renders primitives and switches Usagi Light / Usagi Dark mode', () => {
    document.documentElement.setAttribute('data-mode', 'dark');
    const view = render(() => <ComponentKitShowcase />);
    expect(view.getByText('@usagii/ui Component Kit')).toBeTruthy();
    expect(document.documentElement.getAttribute('data-mode')).toBe('dark');

    fireEvent.click(view.getByRole('button', { name: 'Usagi Light' }));
    expect(document.documentElement.getAttribute('data-mode')).toBe('light');
  });
});
