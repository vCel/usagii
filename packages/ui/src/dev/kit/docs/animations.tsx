import { createEffect, createSignal, For, Show } from 'solid-js';
import {
  Badge,
  Button,
  Collapse,
  CollapsibleCard,
  createFlipList,
  motionAnimate,
  OrbitalIconSpinner,
  Presence,
  SPRING_PRESETS,
  type SpringPresetName,
  StreamingText,
  Switch,
} from '../../../primitives';
import { BrainIcon, Plus, RotateCcw, Sparkles, Trash2 } from '../../../primitives/icon';
import type { ComponentDocEntry } from '../types';

const STREAM_CHUNKS = [
  'Analyzing ',
  'the layout ',
  'invariants ',
  'across ',
  'WorkspaceShell, ',
  'PopoverPortal, ',
  'and RightSplitHost. ',
  'Every surface ',
  'keeps a ',
  'single motion ',
  'owner so ',
  'rapid toggles ',
  'reverse cleanly ',
  'mid-flight without ',
  'layout jitter.',
];

const SPRING_NAMES: readonly SpringPresetName[] = [
  'snappy',
  'popover',
  'soft',
  'pane',
  'expand',
  'exit',
];

export const animationDocs: readonly ComponentDocEntry[] = [
  {
    id: 'text-animations',
    name: 'Text Animations',
    section: 'animations',
    status: 'canonical',
    summary:
      'Word-by-word rAF-paced <StreamingText /> with bounded 24-node sliding window, plus live thinking shimmer text.',
    importStatement: "import { StreamingText } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/motion/StreamingText.tsx',
    keywords: ['text', 'streaming', 'shimmer', 'typing', 'thinking', 'raf'],
    props: [
      {
        name: 'text',
        type: 'string',
        description: 'Full accumulated text; newly appended words pace in smoothly when live.',
      },
      {
        name: 'live',
        type: 'boolean',
        description: 'When false (or under reduced motion), reveals full plain text immediately with zero spans.',
      },
      { name: 'class', type: 'string', description: 'Optional typography classes.' },
    ],
    playground: () => {
      const [chunkCount, setChunkCount] = createSignal(STREAM_CHUNKS.length);
      const [live, setLive] = createSignal(true);
      const [runId, setRunId] = createSignal(0);

      createEffect(
        () => ({ id: runId(), isLive: live() }),
        ({ isLive }) => {
          if (!isLive) {
            setChunkCount(STREAM_CHUNKS.length);
            return;
          }
          setChunkCount(1);
          const timer = window.setInterval(() => {
            setChunkCount((n) => {
              if (n >= STREAM_CHUNKS.length) {
                window.clearInterval(timer);
                return n;
              }
              return n + 1;
            });
          }, 120);
          return () => window.clearInterval(timer);
        },
      );

      const streamedText = () => STREAM_CHUNKS.slice(0, chunkCount()).join('');

      return (
        <div class="flex flex-col gap-4">
          <div class="rounded-control border border-solid border-border-subtle bg-bg-canvas p-4 min-h-24">
            <p class="m-0 text-body text-fg-primary leading-relaxed">
              <StreamingText text={streamedText()} live={live()} />
            </p>
          </div>
          <div class="flex flex-wrap items-center gap-3">
            <Button
              size="sm"
              variant="secondary"
              leadingIcon={<RotateCcw class="w-3.5 h-3.5" />}
              onClick={() => setRunId((n) => n + 1)}
            >
              Replay stream
            </Button>
            <Switch label="Live pacing" checked={live()} onChange={setLive} />
          </div>
        </div>
      );
    },
    examples: [
      {
        title: 'Thinking Label Shimmer',
        description: 'Sweeping contrast shimmer used while reasoning streams are active.',
        render: () => (
          <div class="flex items-center gap-2.5 rounded-control border border-solid border-border-subtle bg-bg-canvas px-4 py-3">
            <OrbitalIconSpinner active>
              <BrainIcon class="w-3.5 h-3.5" />
            </OrbitalIconSpinner>
            <span class="ura-thinking-label text-caption font-label" data-text="Reasoning through architecture…">
              Reasoning through architecture…
            </span>
          </div>
        ),
      },
    ],
  },
  {
    id: 'open-close-animations',
    name: 'Open & Close (Presence & Collapse)',
    section: 'animations',
    status: 'canonical',
    summary:
      'Retained-exit <Presence /> origin bloom (scale 0.9 ↔ 1, interruptible mid-flight) and <Collapse /> 480ms/360ms accordion height glide.',
    importStatement: "import { Collapse, CollapsibleCard, Presence } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/motion/Collapse.tsx',
    keywords: ['presence', 'collapse', 'accordion', 'bloom', 'open', 'close', 'modal', 'popover'],
    props: [
      {
        name: 'Presence.when',
        type: 'boolean',
        description: 'Controls mount/unmount while retaining the node through its exit animation.',
      },
      {
        name: 'Collapse.open',
        type: 'boolean',
        description: 'Animates height + opacity via WAAPI (480ms open / 360ms close, cubic-bezier(0.16, 1, 0.3, 1)).',
      },
      {
        name: 'Collapse.fade',
        type: 'boolean',
        defaultValue: 'true',
        description: 'Pairs opacity fade with height reveal.',
      },
    ],
    playground: () => {
      const [expanded, setExpanded] = createSignal(true);
      const [shown, setShown] = createSignal(true);
      return (
        <div class="flex flex-col gap-4">
          <div class="flex flex-col gap-2">
            <div class="flex items-center gap-2">
              <Button size="sm" variant="secondary" onClick={() => setExpanded((v) => !v)}>
                {expanded() ? 'Collapse accordion' : 'Expand accordion'}
              </Button>
              <Badge size="xs" tone="info" showIcon={false}>
                480ms / 360ms
              </Badge>
            </div>
            <div class="rounded-control bg-bg-subtle p-3">
              <div class="text-caption font-label text-fg-primary">WAAPI Collapse Surface</div>
              <Collapse open={expanded()}>
                <p class="m-0 pt-2 text-caption text-fg-secondary leading-relaxed">
                  Measures live scrollHeight, animates height &amp; opacity smoothly on cubic-bezier(0.16, 1, 0.3, 1), and reverses mid-flight if toggled rapidly.
                </p>
              </Collapse>
            </div>
          </div>

          <div class="flex flex-col gap-2">
            <div class="flex items-center gap-2">
              <Button size="sm" variant="secondary" onClick={() => setShown((v) => !v)}>
                {shown() ? 'Bloom out' : 'Bloom in'}
              </Button>
              <Badge size="xs" tone="accent" showIcon={false}>
                Origin bloom
              </Badge>
            </div>
            <div class="min-h-14 flex items-center">
              <Presence when={shown()}>
                <div class="rounded-floating border border-solid border-border-subtle bg-bg-elevated px-4 py-2.5 text-caption text-fg-primary shadow-floating">
                  Retained-exit Presence surface — click rapidly to test mid-flight reversal.
                </div>
              </Presence>
            </div>
          </div>
        </div>
      );
    },
    examples: [
      {
        title: 'CollapsibleCard',
        description: 'Inline card combining header toggle with <Collapse />.',
        render: () => (
          <CollapsibleCard title="Tool execution log" defaultOpen={false}>
            <div class="font-code text-caption text-fg-secondary">
              bun run check:ui-tokens → 0 violations
            </div>
          </CollapsibleCard>
        ),
      },
    ],
  },
  {
    id: 'list-flip-animations',
    name: 'List & FLIP (createFlipList & Cascade)',
    section: 'animations',
    status: 'canonical',
    summary:
      'Layout-preserving FLIP list choreography (createFlipList) for smooth adds, removes, and reorders, plus staggered row cascade.',
    importStatement: "import { createFlipList } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/motion/flip.ts',
    keywords: ['flip', 'list', 'reorder', 'stagger', 'cascade', 'add', 'remove'],
    props: [
      {
        name: 'spring',
        type: 'SpringPresetName',
        defaultValue: '"soft"',
        description: 'Spring preset driving sibling position glides.',
      },
      {
        name: 'data-flip-item',
        type: 'string (attribute)',
        description: 'Marks each keyed child element tracked by the FLIP observer.',
      },
    ],
    playground: () => {
      let nextId = 5;
      const [items, setItems] = createSignal([
        { id: 'a', label: 'WorkspaceShell', tag: 'layout' },
        { id: 'b', label: 'GlassPopover', tag: 'overlay' },
        { id: 'c', label: 'TagChipInput', tag: 'forms' },
        { id: 'd', label: 'SectionCard', tag: 'display' },
      ]);
      const flipRef = createFlipList({ spring: 'soft' });

      const addItem = () => {
        const id = `item-${nextId++}`;
        setItems((prev) => [{ id, label: `New Primitive #${nextId - 1}`, tag: 'added' }, ...prev]);
      };
      const shuffle = () => {
        setItems((prev) => [...prev].sort(() => Math.random() - 0.5));
      };
      const removeItem = (id: string) => {
        setItems((prev) => prev.filter((item) => item.id !== id));
      };

      return (
        <div class="flex flex-col gap-3">
          <div class="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="primary" leadingIcon={<Plus class="w-3.5 h-3.5" />} onClick={addItem}>
              Prepend item
            </Button>
            <Button size="sm" variant="secondary" leadingIcon={<Sparkles class="w-3.5 h-3.5" />} onClick={shuffle}>
              Shuffle order
            </Button>
          </div>
          <div ref={flipRef} class="flex flex-col gap-1.5">
            <For each={items()}>
              {(item) => (
                <div
                  data-flip-item={item.id}
                  class="flex items-center justify-between gap-2 rounded-row bg-bg-subtle px-3 py-2 text-caption text-fg-primary"
                >
                  <div class="flex items-center gap-2">
                    <span class="font-label">{item.label}</span>
                    <Badge size="xs" tone="neutral" showIcon={false}>
                      {item.tag}
                    </Badge>
                  </div>
                  <Button
                    size="xs"
                    variant="ghost"
                    iconOnly
                    ariaLabel={`Remove ${item.label}`}
                    onClick={() => removeItem(item.id)}
                  >
                    <Trash2 class="w-3.5 h-3.5" />
                  </Button>
                </div>
              )}
            </For>
          </div>
        </div>
      );
    },
    examples: [
      {
        title: 'Row Cascade Stagger (.ura-cascade-row)',
        description: '28ms per-row stagger used in menus and lists on entrance.',
        render: () => {
          const [key, setKey] = createSignal(0);
          return (
            <div class="flex flex-col gap-2.5">
              <Button size="xs" variant="secondary" onClick={() => setKey((k) => k + 1)}>
                Replay cascade
              </Button>
              <Show when={key() >= 0} keyed>
                <div class="flex flex-col gap-1.5">
                  <For each={[0, 1, 2, 3]}>
                    {(idx) => (
                      <div
                        class="ura-cascade-row rounded-row bg-bg-subtle px-3 py-1.5 text-caption text-fg-secondary"
                        style={{ '--ura-row-i': String(idx) }}
                      >
                        Cascaded row #{idx + 1} (delay {30 + idx * 28}ms)
                      </div>
                    )}
                  </For>
                </div>
              </Show>
            </div>
          );
        },
      },
    ],
  },
  {
    id: 'spring-physics',
    name: 'Springs & Press Physics',
    section: 'animations',
    status: 'canonical',
    summary:
      'All 6 named SPRING_PRESETS mirrored to --ura-spring-* CSS tokens so JS WAAPI and CSS transitions share one physical curve.',
    importStatement: "import { motionAnimate, SPRING_PRESETS } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/motion/springs.ts',
    keywords: ['spring', 'snappy', 'popover', 'soft', 'pane', 'expand', 'exit', 'physics'],
    props: [
      { name: 'snappy', type: '220ms · bounce 0.14', description: 'Direct button press rebound, checkboxes, icon toggles.' },
      { name: 'popover', type: '300ms · bounce 0.18', description: 'Origin-blooming popovers and menus.' },
      { name: 'soft', type: '300ms · bounce 0.08', description: 'Sliding indicators (Tabs, Pagination, RadioRowList, ChoiceCardGrid, FLIP).' },
      { name: 'pane', type: '380ms · bounce 0', description: 'Workspace split panes and drawers (zero overshoot).' },
      { name: 'expand / exit', type: '340ms / 240ms · bounce 0', description: 'Accordions and smooth exits.' },
    ],
    playground: () => {
      const [flipped, setFlipped] = createSignal(false);
      const puckRefs: Partial<Record<SpringPresetName, HTMLDivElement>> = {};

      const triggerOne = (name: SpringPresetName, toEnd: boolean) => {
        const el = puckRefs[name];
        if (!el) return;
        const from = toEnd ? 'translate3d(0px, 0, 0)' : 'translate3d(180px, 0, 0)';
        const to = toEnd ? 'translate3d(180px, 0, 0)' : 'translate3d(0px, 0, 0)';
        void motionAnimate(el, { transform: [from, to] }, { spring: name, settle: 'keep' });
      };

      const triggerAll = () => {
        const next = !flipped();
        setFlipped(next);
        for (const name of SPRING_NAMES) {
          triggerOne(name, next);
        }
      };

      return (
        <div class="flex flex-col gap-3">
          <div class="flex items-center gap-2">
            <Button size="sm" variant="primary" onClick={triggerAll}>
              Run all 6 springs
            </Button>
            <span class="text-caption text-fg-muted">
              Click to compare overshoot &amp; settle speed side-by-side.
            </span>
          </div>
          <div class="flex flex-col gap-2">
            <For each={SPRING_NAMES}>
              {(name) => {
                const preset = SPRING_PRESETS[name];
                return (
                  <div class="flex items-center gap-3 rounded-row bg-bg-subtle px-3 py-2">
                    <div class="w-24 shrink-0">
                      <div class="text-caption font-label text-fg-primary">{name}</div>
                      <div class="font-code text-caption text-fg-muted">
                        {Math.round(preset.visualDuration * 1000)}ms · b={preset.bounce}
                      </div>
                    </div>
                    <div class="relative flex-1 h-6 rounded-pill bg-element-fill-rest flex items-center px-1 overflow-hidden">
                      <div
                        ref={(el) => {
                          puckRefs[name] = el;
                        }}
                        class="w-4 h-4 rounded-pill bg-accent-solid"
                        style={{ 'will-change': 'transform' }}
                      />
                    </div>
                  </div>
                );
              }}
            </For>
          </div>
        </div>
      );
    },
  },
  {
    id: 'orbital-spinner',
    name: 'OrbitalIconSpinner',
    section: 'animations',
    status: 'canonical',
    summary:
      '28×28 SVG whip-spinning dash arc + counter-orbiting dot with generous inner clearance wrapping Hugeicons <BrainIcon /> for live thinking states.',
    importStatement:
      "import { OrbitalIconSpinner } from '../primitives';\nimport { BrainIcon } from '../primitives/icon';",
    sourcePath: 'packages/ui/src/primitives/motion/OrbitalIconSpinner.tsx',
    keywords: ['spinner', 'orbital', 'thinking', 'loading', 'brain'],
    props: [
      {
        name: 'active',
        type: 'boolean',
        description: 'Renders the orbiting SVG arcs and pulses the inner icon.',
      },
      {
        name: 'children',
        type: 'JSX.Element',
        description: 'Center icon (canonical thinking icon: <BrainIcon />).',
      },
    ],
    playground: () => {
      const [spinning, setSpinning] = createSignal(true);
      return (
        <div class="flex flex-wrap items-center justify-between gap-3 rounded-control border border-solid border-border-subtle bg-bg-canvas px-4 py-3">
          <div class="flex items-center gap-2.5">
            <OrbitalIconSpinner active={spinning()}>
              <BrainIcon class="w-3.5 h-3.5" />
            </OrbitalIconSpinner>
            <span class="text-caption font-label text-fg-primary">
              {spinning() ? 'Thinking through layout invariants…' : 'Thought completed'}
            </span>
          </div>
          <Switch
            ariaLabel="Toggle orbital spinner"
            label="Active"
            checked={spinning()}
            onChange={setSpinning}
          />
        </div>
      );
    },
  },
];
