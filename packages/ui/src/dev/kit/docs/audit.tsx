import { DataTable } from '../../../primitives';
import type { ComponentDocEntry } from '../types';

export const auditDocs: readonly ComponentDocEntry[] = [
  {
    id: 'use-this-not-that',
    name: 'Use This, Not That',
    section: 'audit',
    status: 'canonical',
    summary:
      'Canonical primitive selection rules to prevent overlapping patterns and legacy imports.',
    importStatement: '// See docs/COMPONENT_LIBRARY.md §2',
    sourcePath: 'docs/COMPONENT_LIBRARY.md',
    playground: () => (
      <DataTable
        columns={['Need', 'Use This (Canonical)', 'Avoid (Legacy / Wrong Layer)', 'Why']}
        rows={[
          [
            'Base controls import',
            'primitives barrel',
            'components/primitives/*',
            'Single public layer',
          ],
          [
            'App modal',
            'ModalHost + ModalShell',
            'components/primitives/Dialog',
            'WebView2 screencast coordination',
          ],
          [
            'Floating popover',
            'GlassPopover / PopoverPortal',
            'Tooltip helper / raw fixed div',
            'Origin bloom + WebView2 cutouts',
          ],
          [
            'Dropdown menu',
            'GlassMenu',
            'components/primitives/Menu',
            'Unified glass surface & align',
          ],
          [
            'Side drawer / aside',
            'SecondaryDrawerHost / PaneAside',
            'components/primitives/Sheet',
            'Push-slide shell coordination',
          ],
          [
            'Workspace pane tabs',
            'PaneTabBar',
            'Tabs / custom tab strip',
            '36px scoops + registry + menu',
          ],
          [
            '2–5 mode toggle',
            'SegmentedControl',
            'Tabs / PillButton row',
            'Spring sliding indicator',
          ],
          [
            'Scrollable area',
            'SmartScrollArea / .smart-scroll',
            'FloatingScrollbar',
            'Auto-hiding 3px pill thumb',
          ],
          [
            'Destructive action',
            'HoldToConfirmButton / confirm-gate',
            'Instant destructive Button',
            'Prevents accidental data loss',
          ],
        ]}
      />
    ),
  },
  {
    id: 'typed-registries',
    name: 'Typed Registries (10)',
    section: 'audit',
    status: 'drift',
    summary: 'All 10 UI registries decoupling generic primitive hosts from domain feature views.',
    importStatement:
      "import { rightPaneRegistry, bottomPaneRegistry, inlineBlockRegistry } from '../registries';",
    sourcePath: 'packages/ui/src/registries/index.ts',
    driftNote:
      'Drift #7 & #8: terminalProfileRegistry and SettingsGroup are omitted from registries/index.ts; preview, new-tab, auto-verify-receipt, and git-graph are missing from literal union types.',
    playground: () => (
      <DataTable
        sortable
        columns={['Registry', 'In Barrel?', 'Registered Kinds / Notes']}
        rows={[
          [
            'rightPaneRegistry',
            ':badge[Yes|success]',
            'browser, terminal, side-chat, file-explorer, diff, git, git-history, context-inspector, subagent-chat (+preview, new-tab untyped)',
          ],
          ['bottomPaneRegistry', ':badge[Yes|success]', 'terminal, verify-output, code-mode'],
          [
            'inlineBlockRegistry',
            ':badge[Yes|success]',
            'reasoning-pill, subagent-card, inline-diff, inline_question, approval-gate, checklist, ephemeral-secret, jit-tool-install, mcp-ui, genui-block',
          ],
          [
            'drawerRegistry',
            ':badge[Yes|success]',
            'agents, workflows, checklist, usage, archive, skills',
          ],
          [
            'modalRegistry',
            ':badge[Yes|success]',
            'command-palette, settings-hub, confirm-gate, custom-provider-wizard, onboarding',
          ],
          [
            'settingsRegistry',
            ':badge[Partial|warning]',
            'Settings sections + search (SettingsGroup type omitted from barrel)',
          ],
          ['slashCommandRegistry', ':badge[Yes|success]', 'Composer slash commands & groups'],
          [
            'mentionProviderRegistry',
            ':badge[Yes|success]',
            '@file, @symbol, @diff, @terminal, @errors',
          ],
          ['usageMeterRegistry', ':badge[Yes|success]', 'Provider quota & credit meter feeds'],
          [
            'terminalProfileRegistry',
            ':badge[Missing|error]',
            'Omitted from registries/index.ts (direct path import in AppShell.tsx)',
          ],
        ]}
      />
    ),
  },
  {
    id: 'drift-audit',
    name: 'Drift Audit (11 Findings)',
    section: 'audit',
    status: 'drift',
    summary: 'Actionable list of inconsistencies found across packages/ui/src/ and docs/.',
    importStatement: '// See docs/COMPONENT_LIBRARY.md §11',
    sourcePath: 'docs/COMPONENT_LIBRARY.md',
    playground: () => (
      <DataTable
        sortable
        columns={['#', 'Severity', 'Inconsistency', 'Recommended Fix']}
        rows={[
          [
            '1',
            ':badge[High|error]',
            'Two parallel primitive layers (primitives/ 103 vs components/primitives/ 19)',
            'Consolidate public exports under primitives/; ban legacy feature imports',
          ],
          [
            '2',
            ':badge[High|error]',
            '5 incompatible tone unions across primitives',
            'Define shared SemanticTone base type & narrow via Extract<>',
          ],
          [
            '3',
            ':badge[High|error]',
            'Overlapping Dialog/ModalShell, Sheet/SecondaryDrawer, Tooltip/PopoverPortal',
            'Retire legacy duplicates & move Tooltip onto PopoverPortal',
          ],
          [
            '4',
            ':badge[Partial|info]',
            'Badge canonicalized in primitives/display/Badge.tsx (7 tones, xs/sm, subtle/solid, pill/square); dead .ura-thread-diff-badge removed',
            'Migrate remaining 6 specialized CSS badge classes onto <Badge /> over time',
          ],
          [
            '5',
            ':badge[Resolved|success]',
            'Concentric 4-step (+ pill) radius scale (row 8px, control 12px, floating 14px, panel 16px, pill 9999px)',
            'Consolidated in tokens.css/index.css and enforced by check:ui-tokens',
          ],
          [
            '6',
            ':badge[Med|warning]',
            '10 components/primitives files undocumented & missing @primitive TSDoc',
            'Add @primitive TSDoc headers & update docs/PRIMITIVES.md',
          ],
          [
            '7',
            ':badge[Med|warning]',
            'Barrel omissions: terminalProfileRegistry, SettingsGroup (VerticalTabList fixed)',
            'Export terminalProfileRegistry & SettingsGroup from registries/index.ts',
          ],
          [
            '8',
            ':badge[Med|warning]',
            'Registry union drift: preview, new-tab, auto-verify-receipt, git-graph',
            'Add literal union members to RightPaneKind & InlineBlockKind',
          ],
          [
            '9',
            ':badge[Resolved|success]',
            'All 68 active color tokens registered in COLOR_TOKEN_VARS; --ura-accent-blush pruned; safety tokens WCAG-AA clamped',
            'Recolourable via VS Code / GitHub themes with hue-preserving AA contrast clamping',
          ],
          [
            '10',
            ':badge[Resolved|success]',
            'Doc contradictions (RangeSlider, bloom 0.78, tab 36px, Solid 2.0, theme fallback hexes)',
            'Synced across PRIMITIVES.md, DESIGN_SYSTEM.md, vscode-theme-mapping.md, README.md',
          ],
          [
            '11',
            ':badge[Low|info]',
            '@primitive TSDoc tag misused on 14 feature modules',
            'Switch feature modules to @feature / @block tags',
          ],
        ]}
      />
    ),
  },
];
