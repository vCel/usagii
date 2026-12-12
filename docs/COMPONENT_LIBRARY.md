# Uraura Component Library & UI Reference

> **Living catalog of every UI primitive, control, layout host, registry, chat component, inline block, and GenUI macro in `packages/ui/src/`.**
>
> - **Live Interactive Component Library (Zero-Drift):** run `bun run --filter @usagii/ui dev` and open `http://localhost:1420/?dev=kit` (`packages/ui/src/dev/ComponentKitShowcase.tsx` + `packages/ui/src/dev/kit/stories/*`) to interact with the **real Solid 2.0 primitives, Hugeicons, and live Light / Dark / High-Contrast tokens** with search and a "Drift / legacy only" filter.
> - **Sources of Truth:** `packages/ui/src/styles/tokens.css`, `packages/ui/src/styles/index.css`, `packages/shared/src/theme-tokens.ts`, `docs/DESIGN_SYSTEM.md`, `docs/PRIMITIVES.md`.
> - **Status:** Snapshot of current codebase as-is, paired with canonical **"Use This, Not That"** rules and a **[Consistency & Drift Audit](#11-consistency--drift-audit)** so future work converges on one grammar.

---

## Table of Contents

1. [Design Foundations & Tokens](#1-design-foundations--tokens)
2. [Use This, Not That (Canonical Decision Guide)](#2-use-this-not-that-canonical-decision-guide)
3. [Layout & Workspace Hosts](#3-layout--workspace-hosts)
4. [Navigation & Tabs](#4-navigation--tabs)
5. [Overlays, Modals & Feedback](#5-overlays-modals--feedback)
6. [Form & Input Controls](#6-form--input-controls)
7. [Cards, Lists & Display](#7-cards-lists--display)
8. [Motion & Presence](#8-motion--presence)
9. [Typed UI Registries](#9-typed-ui-registries)
10. [Chat Components, Inline Blocks & GenUI Macros](#10-chat-components-inline-blocks--genui-macros)
11. [Consistency & Drift Audit](#11-consistency--drift-audit)

---

## 1. Design Foundations & Tokens

All UI components consume `--ura-*` CSS custom properties defined in `packages/ui/src/styles/tokens.css` and bridged to Tailwind utilities in `packages/ui/src/styles/index.css`. **Zero hardcoded hex/rgb values in `.tsx`** (enforced by `packages/ui/test/no-raw-literals.test.ts`).

### 1.1 Surfaces & Palette

| Role | Token | Light (`[data-mode="light"]`) | Dark (`[data-mode="dark"]`) | Usage |
|---|---|---|---|---|
| Recessed Shell | `--ura-bg-surface` | `#F3F1EC` | `#0D0C0E` | Outer chrome, `56px` ActivityRail, titlebar |
| Elevated Canvas | `--ura-bg-canvas` | `#FCFBF9` | `#131214` | Main chat, split panes, bottom drawer (`16px` radius, `1px` border, zero shadow) |
| Elevated Card | `--ura-bg-elevated` | `#FFFFFF` | `#1D1C20` | Raised cards, active tabs, pills on recessed surfaces |
| Subtle Surface | `--ura-bg-subtle` | `#F7F5F0` | `#17161A` | Recessed wells, inset sections, table headers |
| Frosted Surface | `--ura-surface-frosted-bg` | `#FCFBF9ED` | `#131214EF` | `blur(16px)` sheets & backdrops |
| Glass Floating | `--ura-glass-floating-bg` | `#FCFBF98F` | `#17161A8A` | `blur(24px) saturate(120%/125%)` popovers & menus |
| Control Fill (Rest / Hover / Selected) | `--ura-element-fill-{rest,hover,selected}` | `#26221D0A` / `12` / `1A` | `#F5F2EC0D` / `14` / `1D` | Translucent hover/press fills for buttons, rows, icons |
| Opaque Control Fill | `--ura-element-opaque-{rest,hover,selected}` | `#DFD8D0` / `#D9D2CA` / `#D5CEC6` | `#332D28` / `#3A3530` / `#413C37` | Non-translucent fills where glass/layer bleed is unwanted |
| Borders (Subtle / Strong) | `--ura-border-{subtle,strong}` | `#26221D14` / `#787066` | `#F5F2EC14` / `#908A82` | `1px` hairlines vs active/emphasis outlines |
| Text (Primary / Secondary / Muted / Disabled) | `--ura-fg-{primary,secondary,muted,disabled}` | `#181614` / `#433E38` / `#575049` / `#9E968D` | `#F4F2EE` / `#CBC5BC` / `#ADA79E` / `#5B5650` | Hierarchy across chrome and chat |

### 1.2 Accent, Status, Safety & Role Tints

| Group | Tokens | Light | Dark | Notes |
|---|---|---|---|---|
| **Honey-Gold Accent** | `--ura-accent-solid` / `-hover` / `-on-solid` / `-fg` / `-subtle` / `-blush` | `#E5A31A` / `#D19110` / `#1B1508` / `#784A00` / `#FDF2D6` / `#E26D5C` | `#F5C451` / `#F8D273` / `#191408` / `#F5C451` / `#2B2416` / `#F29B89` | Primary CTA, active rings, brand emphasis |
| **Success** | `--ura-status-success-{bg,fg,border}` | `#E8F5EE` / `#146C43` / `#1E8A56` | `#11251B` / `#4ADE80` / `#299D69` | Diff additions, healthy quota, pass badges |
| **Info** | `--ura-status-info-{bg,fg,border}` | `#EAF2FB` / `#1B5EA6` / `#2D7CD1` | `#111E2F` / `#60A5FA` / `#3B82CE` | Informational banners, progress bars |
| **Locked Safety (Warning)** | `--ura-safety-warning-{bg,fg,border}` | `#FCF0D9D9` / `#6E4300` / `#B06A0A` | `#2B1F08D9` / `#FBBF24` / `#C9951F` | Locked WCAG-AA; custom themes cannot weaken |
| **Locked Safety (Error)** | `--ura-safety-error-{bg,fg,border,solid,on-solid}` | `#FBE9E6D9` / `#8C1D1D` / `#C93B3B` / `#C93B3B` / `#FFFFFF` | `#2E1513D9` / `#F87171` / `#D45454` / `#F87171` / `#141312` | Destructive actions, error alerts |
| **Locked Safety (Elevated)** | `--ura-safety-elevated-{bg,fg,border}` | `#F3E8FDD9` / `#59208A` / `#7B35B8` | `#28153BD9` / `#D6ADFF` / `#A86EE6` | Elevated permission / privilege gates |
| **Locked Focus Ring** | `--ura-safety-focus-ring` | `#9E6600` | `#F5C451` | `2px` width, `2px` offset (`--ura-focus-ring-*`) |
| **Role Tints (8)** | `--ura-role-{honey,sky,emerald,violet,coral,amber,rose,slate}-{bg,fg,dot}` | Pastel bg + AA fg + dot | Deep tinted bg + bright fg + dot | Subagent/role tags, category chips (not yet themeable — see [Drift #11](#11-consistency--drift-audit)) |

### 1.3 Radii Grammar (Concentric 4-Step + Pill Scale)

| Radius | Token / Utility | Value | Canonical Surfaces |
|---|---|---|---|
| **Stacked Row / Tooltip** | `--ura-radius-row` / `rounded-row` | `8px` | Stacked list rows, menu items (`14px` popover − `6px` pad = `8px`), tooltips (`[role="tooltip"]`), thinking chips |
| **Control / Field** | `--ura-radius-control` / `rounded-control` | `12px` | `Input`, `Textarea`, `Select`, `InlineAlert`, `ChoiceCardGrid`, `ActionCardGrid` (`16px` panel − `4px` inset = `12px`) |
| **Floating Overlay / Group** | `--ura-radius-floating` / `rounded-floating` | `14px` | `GlassPopover`, `GlassMenu`, `Select` listboxes, settings `PropertyGroup` |
| **Workspace Panel / Modal / Card** | `--ura-radius-panel` / `rounded-panel` | `16px` | Main Chat canvas, `RightSplitHost` panes, `BottomDrawerHost`, `ModalShell`, `SectionCard`, Composer shell |
| **Pill / Circle** | `--ura-radius-pill` / `rounded-pill` | `9999px` | Standalone buttons, icon buttons, segmented controls, switches, badges, search/close pills, scrollbars |
| **Checkbox** | *(inline)* | `5px` | `16×16px` checkboxes |

### 1.4 Spacing, Typography & Motion

- **4px Grid:** `--ura-space-1` (`4px`) through `--ura-space-10` (`40px`), with half-steps `1_5` (`6px`), `2_5` (`10px`), `3_5` (`14px`).
- **Fonts:** UI `--ura-font-ui` (`Inter`, `12–13px`, weight `500`, lh `1.25`); Chat `--ura-chat-body-size` (`13.5px`, weight `400`, lh `1.65–1.7`); Code `--ura-font-code` (`JetBrains Mono`, `13px`, `tabular-nums`).
- **Motion Curves & Springs:**
  - Runtime springs (`packages/ui/src/primitives/motion/springs.ts`, published as `--ura-spring-<name>` + `-duration`):
    `snappy` (`220ms`, bounce `0.14`), `popover` (`300ms`, `0.18`), `soft` (`300ms`, `0.08`), `pane` (`380ms`, `0`), `expand` (`340ms`, `0`), `exit` (`240ms`, `0`).
  - CSS easings (`index.css`): `--ura-ease-expo-out` (`cubic-bezier(0.16, 1, 0.3, 1)`), `--ura-ease-spring-tactile`, `--ura-ease-spring-soft`, `--ura-ease-spring-expressive`, `--ura-ease-snap-in`, `--ura-ease-whip`.
  - Origin Bloom (`bloom.ts`): `385ms` open `[0.34, 1.32, 0.64, 1]` from `scale(0.78)` / `225ms` close `[0.7, 0, 0.84, 0]`.
  - Accordions (`Collapse.tsx`): `ACCORDION_OPEN_DURATION_MS = 480ms` / `CLOSE = 360ms`, `cubic-bezier(0.16, 1, 0.3, 1)`.
  - Press micro-interaction: `--ura-press-scale: 0.96` (`80ms`). Reduced motion (`[data-reduced-motion="true"]` / `prefers-reduced-motion: reduce`) collapses durations to `0ms` and press scale to `1`.

---

## 2. Use This, Not That (Canonical Decision Guide)

When multiple primitives look similar, follow this table so every new surface matches the rest of the app.

| Need | ✅ Use This (Canonical) | ❌ Not This (Legacy / Wrong Layer) | Why |
|---|---|---|---|
| **Import base controls (`Button`, `Input`, `Select`, `Switch`, `SegmentedControl`)** | `packages/ui/src/primitives` barrel | `packages/ui/src/components/primitives/*` | `primitives/` is the public surface; `components/primitives/` is an internal/legacy layer being phased behind the barrel. |
| **Modal dialog** | `ModalHost` + `modalRegistry` + `ModalShell` | `components/primitives/Dialog.tsx` | `ModalHost` coordinates `setModalOverlayActive(true)` for native `WebView2` panes and enforces split/palette sizing. `Dialog` is non-modal (`aria-modal="false"`). |
| **Popover / Floating Panel** | `GlassPopover` (or `PopoverPortal` for custom content) | Custom `position: fixed` div or `Tooltip`'s `clampFloatingPopover` | `GlassPopover` applies `14px` frosted glass, `BLOOM_FROM_SCALE = 0.78` origin bloom, and registers WebView2 `SetWindowRgn` cutouts. |
| **Dropdown Action Menu** | `GlassMenu` | Raw `components/primitives/Menu.tsx` | `GlassMenu` wraps `Menu` with standardized glass surface, `GlassMenuAlign`, and `PopoverPortal` integration. |
| **Side Drawer / Slide-over** | `SecondaryDrawerHost` (left rail) or `PaneAside` (in-pane aside) | `components/primitives/Sheet.tsx` | `SecondaryDrawerHost` respects `WorkspaceShell` push-slide motion and `220–420px` resize bounds; `Sheet` is an uncoordinated floating panel. |
| **Workspace Pane Tabs** | `PaneTabBar` (inside `RightSplitHost` / `BottomDrawerHost`) | Custom tab strips or `components/primitives/Tabs.tsx` | `PaneTabBar` enforces corner-pinned `36px` height, `10×10` outward scoops, and the `+` registry bloom menu. |
| **Settings / Section Navigation** | `IndexTabsHost` (with `VerticalTabList`) or `ListDetailHost` | Hand-rolled sidebar + content divs | Shared search, subpage navigation (`useIndexSubpage`), and unsaved leave-guard (`useLeaveGuard`). |
| **2–5 Mutually Exclusive Mode Toggle** | `SegmentedControl` (`32px` pill track) | `Tabs` or row of `PillButton`s | Built-in sliding spring indicator (`--ura-spring-soft`) and proper radio/segment semantics. |
| **Inline Pill Tabs (within a card/panel)** | `Tabs` (`variant="pills" \| "compact"`) | `PaneTabBar` | `PaneTabBar` is strictly for workspace split/drawer hosts. |
| **Icon-only Action Button** | `IconButton` (content/cards) or `ChromeIconButton` (`rail \| nav \| toolbar`) | Raw `<button>` or `<Button iconOnly>` directly | Enforces required `ariaLabel`, consistent `24/28/32/38px` square sizing, and chrome pressed states. |
| **Destructive Confirmation** | `HoldToConfirmButton` (inline) or `confirm-gate` via `ModalHost` | Instant click destructive `<Button>` | Prevents accidental data loss with tactile `1150ms` hold-to-confirm or modal confirmation. |
| **Scrollable Region** | `SmartScrollArea` (or `POPOVER_SURFACE_CLASS` with `.smart-scroll`) | `FloatingScrollbar` or raw `overflow-y-auto` | `.smart-scroll` hides thumbs when cursor is outside or at scroll edges. |
| **Chat Inline Card / Widget** | Register in `inlineBlockRegistry` + render via `InlineBlockHost` (or `CollapsibleCard` / `EmbeddedSection`) | Ad-hoc JSX inside `Timeline.tsx` | Keeps `Timeline` decoupled from feature blocks and ensures consistent hairline/collapse motion. |
| **AI-Generated Rich UI** | `GenUiBlock` + `OpenUiRenderer` (`usagii-genui` library) | Custom HTML strings or one-off chat widgets | Schema-validated Zod props, safe action plans (`@Set`, `@ToAssistant`, `@OpenUrl`), and native token parity. |

---

## 3. Layout & Workspace Hosts

All workspace layout hosts live in `packages/ui/src/primitives/`. **Zero `features/*` imports allowed.**

| Primitive | Import / Path | Key Props & Constants | Invariants & Role |
|---|---|---|---|
| `WorkspaceShell` | `primitives/shell/WorkspaceShell.tsx` | `rail`, `drawer`, `sidebarToggle`, `drawerRevealPx`, `topBar`, `main`, `rightSplit`, `overlays`, `splitFocused` | Root recessed shell (`--ura-bg-surface`, `56px` rail) framing elevated `--ura-bg-canvas` (`16px` radius). |
| `WindowControls` | `primitives/shell/WindowControls.tsx` | `labels`, minimize/maximize/close handlers | Native-style titlebar window buttons. |
| `ActivityRail` | `primitives/rail/ActivityRail.tsx` | `items: ActivityRailActionItem[]`, active state | `56px` vertical icon rail driving `SecondaryDrawerHost`. |
| `ActivityRailItem` | `primitives/rail/ActivityRailItem.tsx` | `entry: ActivityRailItemEntry` | Single rail slot (internal to rail; not in top barrel). |
| `SecondaryDrawerHost` | `primitives/rail/SecondaryDrawerHost.tsx` | `DEFAULT=264px`, `MIN=220px`, `MAX=420px`, `drawerRegistry` | Push-sliding left drawer beside `ActivityRail`; horizontal drag-resize. |
| `RightSplitHost` | `primitives/split-pane/RightSplitHost.tsx` | `MAX_RIGHT_PANES = 2`, `panes`, `registry`, `fused`, `overlay`, `expanded`, `primarySplitter`, `resolveSpawnEntries` | Manages up to **2 concurrent right panes** (`1 Main + 2 Right = 3 Panes max`); auto-collapses when last tab closes. |
| `PaneContainer` | `primitives/split-pane/PaneContainer.tsx` | `PANE_KEEP_ALIVE_MAX = 4`, `RightPaneColumnState`, `RightPaneTabState` | Single right-pane column with `PaneTabBar` and keep-alive tab slots. |
| `PaneLauncher` | `primitives/split-pane/PaneLauncher.tsx` | `items: PaneLauncherItem[]` | Empty-pane / new-tab launcher surface. |
| `PaneAside` | `primitives/split-pane/PaneAside.tsx` | `DEFAULT=160px`, `MIN=120px`, `MAX=360px` | Resizable secondary aside docked inside a pane. |
| `BottomDrawerHost` | `primitives/bottom-drawer/BottomDrawerHost.tsx` | `MIN=140px`, `DEFAULT=220px`, `MAX=560px`, `MAX_RATIO=0.65`, `open`, `tabs`, `activeTabId`, `registry`, `onToggleShortcut` (`Ctrl+\``) | Docks **strictly inside Main Chat column** (never spans under `RightSplitHost`); shares `PaneTabBar`. |
| `ListDetailHost` | `primitives/list-detail/ListDetailHost.tsx` | `items: ListDetailItem[]`, `addAction?: ListDetailAddAction` | Master-detail split layout (e.g., Agents, Subagents, Workflows) using `VerticalTabList`. |
| `Splitter` | `components/primitives/Splitter.tsx` | Orientation, drag-resize callbacks | Resizable divider handle (⚠️ lives in `components/primitives/` instead of `primitives/`). |

---

## 4. Navigation & Tabs

| Primitive | Import / Path | Key Props & Variants | Notes |
|---|---|---|---|
| `PaneTabBar` | `primitives/tabs/PaneTabBar.tsx` | `tabs: PaneTabItem[]`, `spawnEntries: PaneSpawnEntry[]`, `+` bloom menu | Shared by `RightSplitHost` and `BottomDrawerHost`. Flush corner-pinned hybrid, `36px` height, `10×10` outward scoops, auto-disables `Split Right ◫` at 2 right panes. |
| `IndexTabsHost` | `primitives/tabs/IndexTabsHost.tsx` | `tabs: IndexTab[]`, `groups: IndexTabGroup[]`, `search: IndexSearchConfig`, `useIndexSubpage`, `useIndexHeaderSearch`, `useLeaveGuard` | Settings Hub & multi-section modal navigator with live search and subpage stack. |
| `VerticalTabList` | `primitives/tabs/VerticalTabList.tsx` *(re-exported from `primitives`)* | `items: VerticalTabItem[]`, `variant?: 'list' \| 'index'`, `activeLine?` | Vertical grouped tab rail with soft-spring sliding accent line. |
| `Tabs` | `components/primitives/Tabs.tsx` | `ariaLabel`, `tabs: TabItem<T>[]`, `value`, `size?: 'regular' \| 'compact'` (`'regular'`; legacy `variant="compact"` supported), `onChange` | Unified hairline-underlined tab switcher in two sizes (`36px` / `28px`) with `VerticalTabList`-matched hover/active tint and soft-spring horizontal accent line. |
| `SubpageBackButton` | `primitives/controls/SubpageBackButton.tsx` | Back navigation label & click handler | Standardized back button for `IndexTabsHost` subpages. |
| `Pagination` | `primitives/controls/Pagination.tsx` | Page index, page count, `onChange` | Compact page stepper (used in paginated `DataTable` / GenUI `Table`). |

---

## 5. Overlays, Modals & Feedback

### 5.1 Modals, Popovers & Menus

| Primitive | Path | Key Props & Variants | WebView2 & Glass Behavior |
|---|---|---|---|
| `ModalHost` | `primitives/modal/ModalHost.tsx` | `activeModal: ActiveModalEntry`, `registry` | Signals `setModalOverlayActive(true)` so native WebView2 panes park/screencast under the backdrop. |
| `ModalShell` | `primitives/modal/ModalShell.tsx` | `open`, `title`, `description?`, `size?: 'sm'\|'md'\|'lg'\|'xl'\|'palette'`, `layout?: 'default'\|'split'`, `dismissible?`, `modal?`, `origin?`, `footer?` | Canonical modal frame. Split layout: `min(1300px, …) × min(860px, …)` with `--ura-modal-gutter`. |
| `GlassPopover` | `primitives/overlay/GlassPopover.tsx` | Anchor, placement, open state, bloom origin | Frosted glass (`blur(24px)`, `14px` radius, `6px` pad, `max-h: 360px`), origin bloom `0.78 → 1`, registers `SetWindowRgn` cutout. |
| `GlassMenu` | `primitives/overlay/GlassMenu.tsx` | `items: GlassMenuItem[]`, `variant: GlassMenuVariant`, `align: GlassMenuAlign` | Canonical dropdown action menu; wraps `components/primitives/Menu`. |
| `PopoverPortal` | `primitives/overlay/PopoverPortal.tsx` | `placement ('down'\|'up')`, `align ('start'\|'end')`, `createPopoverBloom` | Low-level portal + positioning + bloom engine shared by `Select`, `Menu`, `GlassPopover`. |
| `GlassToastHost` | `primitives/overlay/GlassToastHost.tsx` | `toast`, `spawnToast`, `dismissToast`, `ToastTone` | Floating toast stack (`16px` radius, frosted glass). |
| `Dialog` ⚠️ | `components/primitives/Dialog.tsx` | `open`, `title`, `description?`, `actions?`, `closeOnEscape? (true)` | Non-modal (`aria-modal="false"`). **Prefer `ModalHost` + `ModalShell`** for app modals. |
| `Sheet` ⚠️ | `components/primitives/Sheet.tsx` | Same props as `Dialog`; scrollable body | Uncoordinated slide-over. **Prefer `SecondaryDrawerHost` or `PaneAside`.** |
| `Menu` ⚠️ | `components/primitives/Menu.tsx` | `items: MenuItem[]`, `variant?: 'default'\|'ghost'`, `placement`, `align` | Internal base wrapped by `GlassMenu`. **Prefer `GlassMenu`.** |
| `Tooltip` | `primitives/overlay/Tooltip.tsx` | `content`, `placement?`, `align?`, `maxWidth?`, `open?`, `defaultOpen?`, `children: (triggerProps) => JSX` | Portaled `8px` frosted tooltip via `PopoverPortal` + `createPopoverBloom` (`snappy` spring), viewport-clamped `280px` max-width wrapping (`components/primitives/Tooltip.tsx` re-exports). |

### 5.2 Feedback & Native WebView2 Bridges

| Primitive | Path | Key Props / Exports | Purpose |
|---|---|---|---|
| `InlineAlert` | `primitives/controls/InlineAlert.tsx` | `message`, `tone?: 'error'\|'warning'` (`'error'`), `variant?: 'boxed'\|'docked'` (`'boxed'`), `action?` | Locked safety-token alert banner (`ErrorIcon`, `WarningIcon`). |
| `ErrorBoundaryCard` | `primitives/controls/ErrorBoundaryCard.tsx` | Fallback title, error details, retry handler | Standardized Solid `<Errored>` fallback surface. |
| `WebView2Surface` | `primitives/webview-surface/WebView2Surface.tsx` | `mode: WebView2SurfaceMode`, `viewportInset`, `liveBloomCutout`, `insetTransformOrigin` | Native WebView2 host with screencast fallback & cutout syncing. |
| `WebViewPopoverBackdrop` | `primitives/webview-surface/WebViewPopoverBackdrop.tsx` | `BackdropRect`, `computeInnerBackdropStyle`, `createClonedBackdropBitmap` | Cloned backdrop bitmap for frosted popovers over WebView2. |
| `OverlayBoundsRegistry` | `primitives/overlay/OverlayBoundsRegistry.ts` | `registerOverlayBounds`, `registerSurfaceBounds`, `getSurfaceIntersection` | Tracks popover/surface geometry for WebView2 cutouts. *(Missing `@primitive` header)* |
| `modal-overlay-bridge` | `primitives/modal/modal-overlay-bridge.ts` | `setModalOverlayActive`, `setPopoverOverlayActive`, `getOverlappingPopoverCutouts` | Global bridge coordinating native WebView2 visibility. *(Missing `@primitive` header)* |

---

## 6. Form & Input Controls

### 6.1 Buttons & Actions

| Control | Path | Variants / Sizes / Defaults | Notes |
|---|---|---|---|
| `Button` | `primitives/controls` *(re-exports `components/primitives/Button.tsx`)* | `variant?: 'primary'\|'secondary'\|'ghost'\|'destructive'` (**default `'secondary'`**), `tone?: 'default'\|'info'`, `size?: 'xs'(24px)\|'sm'(28px)\|'md'(32px)\|'lg'(38px)` (default `'md'`), `radius?: 'pill'\|'row'` (default `'pill'`), `leadingIcon?`, `trailingIcon?`, `loading?`, `iconOnly?`, `ripple?`, `shine?` | Primary button primitive. Note default variant is `'secondary'`, not `'primary'`. |
| `IconButton` | `primitives/controls/IconButton.tsx` | `ariaLabel` (req), `icon` (req), `variant?: 'primary'\|'secondary'\|'ghost'\|'destructive'` (`'ghost'`), `size?: 'xs'\|'sm'\|'md'\|'lg'` (`'sm'`), `radius?: 'pill'\|'row'` (`'pill'`), `active?` | Square icon-only button wrapping `<Button iconOnly>`. |
| `PillButton` | `primitives/controls/PillButton.tsx` | Extends `ButtonProps` with `radius="pill"` locked | Explicit pill button wrapper. |
| `ChromeIconButton` | `primitives/controls/ChromeIconButton.tsx` | `variant: 'rail'\|'nav'\|'toolbar'` (req), `size?` (`toolbar→sm 28px`, `rail/nav→md 32px`, `lg 38px`), `pressed?`, `quietPressed?`, `shortcut?` | Window/rail/toolbar chrome icon button with quiet pressed state. |
| `DashedAddButton` | `primitives/controls/DashedAddButton.tsx` | `label`, `empty?`, `emptyTitle?`, `emptyDescription?`, `icon?`, `bare?`, `onClick` | Dashed slot button for adding items (e.g., subagents, providers, rules). |
| `HoldToConfirmButton` | `primitives/controls/HoldToConfirmButton.tsx` | `variant?: 'destructive'\|'secondary'` (`'destructive'`), `durationMs?` (`1150`), `holdingLabel?`, `confirmedLabel?`, `onConfirm` | Tactile press-and-hold fill confirmation for dangerous actions. |
| `SplitMenuButton` | `primitives/controls/SplitMenuButton.tsx` | `label`, `icon`, `onClick`, `menuLabel`, `items: SplitMenuItem[]`, `onSelect`, `defaultTag?` | Primary action button fused with a chevron dropdown menu. |
| `ActionRow` | `primitives/controls/ActionRow.tsx` | Row label, description, trailing action | Clickable `8px`-radius action row. |
| `UnstyledButton` | `primitives/controls/UnstyledButton.tsx` | `UnstyledButton.recipes.ts` | Accessible reset button + shared recipe helpers. |

### 6.2 Text, Selection & Value Inputs

| Control | Path | Key Props & Geometry | Notes |
|---|---|---|---|
| `Input` | `primitives/form` *(re-exports `components/primitives/Input.tsx`)* | `label` (req), `hideLabel?`, `value`, `type?: 'text'\|'search'\|'url'\|'email'\|'password'`, `clearable?`, `helperText?`, `error?`, `onInput` | `36px` height, `rounded-field` (`12px`). |
| `Textarea` | `components/primitives/Textarea.tsx` | `label` (req), `value`, `mono?`, `maxLength?`, `helperText?`, `error?`, `onInput`, `onPaste?` | Auto-grows `120–360px` (`ura-autogrow`), `12px` radius. |
| `UnstyledInput` | `primitives/controls/UnstyledInput.tsx` | Bare accessible input reset | For custom composite fields (e.g., search bars, tag inputs). |
| `Select` | `primitives/form` *(re-exports `components/primitives/Select.tsx`)* | `label`, `value`, `options: SelectOption<T>[]`, `variant?: 'default'\|'ghost'\|'icon'`, `compact?` (`28px` vs `36px`), `placement`, `align`, `onChange` | `PopoverPortal`-backed listbox with groups, details, and badges. |
| `Checkbox` | `components/primitives/Checkbox.tsx` | `label?`, `ariaLabel?`, `checked`, `indeterminate?`, `disabled?`, `error?`, `onChange` | `16×16px`, `5px` radius, supports `aria-checked="mixed"`. |
| `Switch` | `primitives/form` *(re-exports `components/primitives/Switch.tsx`)* | `label?`, `ariaLabel?`, `checked`, `disabled?`, `error?`, `onChange` | `36×20px` pill track, `role="switch"`. |
| `SegmentedControl` | `primitives/controls/SegmentedControl.tsx` *(re-exports `components/primitives/SegmentedControl.tsx`)* | `ariaLabel`, `options: SegmentOption<T>[]`, `value`, `variant?: 'neutral'\|'accent'` (`'neutral'`), `compact?` (`28px` vs `32px`), `onChange` | Pill track (`3px` inset) with `--ura-spring-soft` sliding indicator. |
| `RadioRowList` | `primitives/controls/RadioRowList.tsx` | `label`, `options: RadioRowOption[]` (`id`, `label`, `description?`, `disabledReason?`), `value`, `onChange` | Stacked `8px` radio rows with inline disabled reasons. |
| `DetentSlider` | `primitives/controls/DetentSlider.tsx` | `ariaLabel`, `options: DetentOption[]` (`≥2`), `value`, `tone?: 'default'\|'low'\|'medium'\|'high'\|'xhigh'\|'max'`, `sparkles?`, `hideTicks?`, `onChange` | Magnetic detent slider with effort gradient fills & breakaway physics. |
| `RangeSlider` | `primitives/controls/RangeSlider.tsx` | `ariaLabel`, `value`, `min? (0)`, `max? (100)`, `step? (1)`, `label?`, `valueText?`, `onChange` | Continuous numeric range slider. *(⚠️ `docs/PRIMITIVES.md:169` still claims none exists!)* |
| `NumberStepper` | `primitives/controls/NumberStepper.tsx` | `ariaLabel`, `value`, `min`, `max`, `step? (1)`, `unit?`, `defaultValue?`, `onChange` | Increment/decrement stepper with optional reset-to-default button. |
| `DatePicker` | `primitives/controls/DatePicker.tsx` | Date value, min/max, `onChange` | Calendar popover date selector. |
| `ColorPicker` | `primitives/controls/ColorPicker.tsx` | Hex/color value, swatches, `onChange` | Theme/color picker control. |
| `TagChipInput` | `primitives/controls/TagChipInput.tsx` | `tags`, `placeholder?`, `maxTags?`, `error?`, `onChange` | Multi-tag pill chip editor. |
| `InlineAttachmentBar` | `primitives/controls/InlineAttachmentBar.tsx` | `attachments`, `disabled?`, `onAdd`, `onRemove`, `maxAttachments?` | Compact file/image attachment chip strip. |

### 6.3 Form Layout & Persistence

| Control | Path | Exports & Purpose |
|---|---|---|
| `PropertyGroup` / `PropertyRow` / `PropertyIdentity` | `primitives/form/PropertyRow.tsx` | Settings card (`14px` `--ura-radius-group`) with aligned label/description/control rows. |
| `StickyActionBar` | `primitives/form/StickyActionBar.tsx` | Pinned bottom bar for contextual form actions. |
| `StickySaveBar` | `primitives/form/StickySaveBar.tsx` | Dirty-state save/discard bar paired with `useLeaveGuard`. |

---

## 7. Cards, Lists & Display

| Primitive | Path | Key Props & Variants | Visual Grammar |
|---|---|---|---|
| `SectionCard` | `primitives/display/SectionCard.tsx` | `ariaLabel`, `title?`, `trailing?`, `header?`, `idle?`, `collapsible?`, `open?`, `defaultOpen? (true)` | `--ura-radius-card` (`20px`) card with idle / static / `<Collapse>` modes; base for Inspector cards. |
| `CollapsibleCard` | `primitives/inline-block/CollapsibleCard.tsx` | Header, open/defaultOpen, children | Collapsible inline card using `Collapse` (`480ms`/`360ms`). |
| `EmbeddedSection` | `primitives/inline-block/EmbeddedSection.tsx` | `EmbeddedSectionContext` | Hairline-framed embedded section for GenUI / inline chat blocks. |
| `ChoiceCardGrid` | `primitives/controls/ChoiceCardGrid.tsx` | `ariaLabel`, `value`, `items: ChoiceCardItem[]`, `busyId?`, `onChange` | `148px` tall, `min 260px` cards (`12px` radius) with `2px` selection ring & badges (`neutral\|info\|success`). |
| `ActionCardGrid` | `primitives/controls/ActionCardGrid.tsx` | `ariaLabel`, `items: ActionCardItem[]`, `onOpen`, `leadingAction?`, `density?: 'default'(72px)\|'tall'(120px)` | Actionable card grid with optional dashed leading add-card. |
| `InfoCardGrid` | `primitives/display/InfoCardGrid.tsx` | `chips?`, `items: InfoCardItem[]`, `InfoCardTone ('neutral'\|'accent'\|'info'\|'success'\|'warning'\|'error')` | 2–3 column metric/info cards with `28×28px` icon squircles. |
| `MediaCard` | `primitives/display/MediaCard.tsx` | `variant?: 'overlay'\|'split'\|'compact'` (`'split'`), `src?`, `title`, `subtitle?`, `badge?`, `chips?`, `href?`, `actionLabel?` | Sanitized media card (`sanitizeMediaSrc`, http/https only). |
| `DataTable` | `primitives/display/DataTable.tsx` | `columns`, `rows`, `sortable?`, `sort?`, `onSortChange?`, `caption?`, `emptyMessage?` | Cycles `asc → desc → unsorted`; parses inline `:badge[...]` syntax. |
| `CommitGraph` | `primitives/display/CommitGraph.tsx` | `items: CommitGraphItem[]`, `variant?: 'default'\|'inline'`, `compact?`, `onSelectCommit?` | Multi-lane (`MAX_LANES = 5`) SVG git commit rail with diff stats & refs. |
| `UsageMeter` family | `primitives/display/UsageMeter.tsx` | `UsageMeter` (`billing: 'quota'\|'credit'\|'unbounded'`, `size: 'sm'26\|'md'36\|'lg'44px`), `UsageMeterIcon`, `UsageMeterBar`, `UsageMeterSparkbar`, `usageMeterTone` | Threshold tones: `≥50%` success, `21–49%` warning, `≤20%` error. |
| `ProgressBar` | `primitives/display/ProgressBar.tsx` | `value` (`0–100`), `tone?: 'neutral'\|'accent'\|'info'\|'success'\|'warning'\|'error'` (`'info'`) | `6px` pill progress track. |
| `Badge` | `primitives/display/Badge.tsx` | `tone?` (7 tones incl. `accent`), `size?: 'xs'\|'sm'`, `variant?: 'subtle'\|'solid'`, `shape?: 'pill'\|'square'`, `showIcon?`, `interactive?` | Borderless tonal/solid badge. `warning` tone always renders the warning icon and prefixes localized `"Warning:"` (R6 accessibility rule). `components/primitives/Badge.tsx` re-exports. |
| `EmptyState` | `primitives/display/EmptyState.tsx` | `icon?`, `title?`, `description` (req), `action?`, `compact?` | Centered empty placeholder with `40×40px` icon well. |
| `ThemeSwatchPreview` | `primitives/display/ThemeSwatchPreview.tsx` | `palette: SwatchPalette` | Mini multi-color swatch preview for theme pickers. |
| `MiddleTruncate` | `primitives/controls/MiddleTruncate.tsx` | Text string | Preserves start & end of long file paths / IDs. |
| `List` / `VirtualList` | `components/primitives/{List,VirtualList}.tsx` | `ListProps`, `ListItemRenderState`, `createVirtualizer` (`primitives/virtual/`) | Keyboard-navigable list + virtualized list. |
| `ReorderList` | `primitives/reorder/ReorderList.tsx` | `ReorderListProps`, `ReorderItemRenderContext` | Drag-to-reorder list with FLIP animation. |
| `SmartScrollArea` | `primitives/controls/SmartScrollArea.tsx` | Children, scroll props | `.smart-scroll` container (`3px` pill thumb hidden at edges / outside hover). |
| `FloatingScrollbar` ⚠️ | `components/primitives/FloatingScrollbar.tsx` | Scroll container ref | Legacy custom scrollbar; **prefer `SmartScrollArea` / `.smart-scroll`**. |
| `Icon` + `icons.tsx` | `primitives/icon/{Icon,icons}.tsx` | `IconProps` (`opticalOffset`), ~110 semantic icons (`Activity`, `ArrowUp`, `ChevronDown`, `History`, `TextWrap`, …) | Unified `2px` stroke icon system (`--ura-icon-stroke`). |

---

## 8. Motion & Presence

All `motion/mini` imports are strictly confined to `packages/ui/src/primitives/motion/*` (verified by `bun run verify`).

| Primitive / Utility | Path | Contract |
|---|---|---|
| `Collapse` | `primitives/motion/Collapse.tsx` | Smooth height accordion (`ACCORDION_OPEN_DURATION_MS = 480`, `CLOSE = 360`, `cubic-bezier(0.16, 1, 0.3, 1)`). |
| `OrbitalIconSpinner` | `primitives/motion/OrbitalIconSpinner.tsx` | Orbiting spinner wrapping `<Lightbulb />` for live thinking indicators (no yellow circle). |
| `Presence` | `primitives/motion/RetainedPresence.tsx` | Retains unmounting DOM until exit animation finishes. |
| `StreamingText` | `primitives/motion/StreamingText.tsx` | Token-by-token streaming text reveal (`--ura-stream-token-enter: 240ms`). |
| `springs.ts` | `primitives/motion/springs.ts` | `SPRING_PRESETS` (`snappy`, `popover`, `soft`, `pane`, `expand`, `exit`), `installSpringTokens`. |
| `bloom.ts` | `primitives/motion/bloom.ts` | `animateOriginBloom`, `BLOOM_FROM_SCALE = 0.78`, `BLOOM_OPEN_DURATION_MS = 385`, `BLOOM_CLOSE_DURATION_MS = 225`. |
| `animate.ts` / `presence.ts` / `flip.ts` / `flat-pill.ts` | `primitives/motion/*.ts` | `motionAnimate`, `createPresence`, `sizePresence`, `flexPresence`, `createFlipList`, pill indicator transitions. |

---

## 9. Typed UI Registries

All registries live in `packages/ui/src/registries/` and decouple generic primitive hosts from domain features.

| Registry | File | Exported in `registries/index.ts`? | Registered Kinds / Slot Contract |
|---|---|---|---|
| `rightPaneRegistry` | `rightPaneRegistry.ts` | ✅ Yes | `RightPaneComponentProps { paneId, tabId, kind, hidden?, onClose }` — `browser`, `terminal`, `side-chat`, `file-explorer`, `diff`, `git`, `git-history`, `context-inspector`, `subagent-chat` *(+ runtime `preview`, `new-tab` via escape hatch)* |
| `bottomPaneRegistry` | `bottomPaneRegistry.ts` | ✅ Yes | `BottomPaneComponentProps { tabId, kind, hidden?, onClose }` (+ `headerActions?`, `floatingAccessory?`) — `terminal`, `verify-output`, `code-mode` |
| `inlineBlockRegistry` | `inlineBlockRegistry.ts` | ✅ Yes | `InlineBlockComponentProps { id, kind, resourceUri?, payload }` — `reasoning-pill`, `subagent-card`, `inline-diff`, `inline_question`, `approval-gate`, `checklist`, `ephemeral-secret`, `jit-tool-install`, `jit_install`, `mcp-ui`, `genui-block` *(+ runtime `auto-verify-receipt`, `git-graph`)* |
| `drawerRegistry` | `drawerRegistry.ts` | ✅ Yes | `DrawerComponentProps { drawerId, onClose }` — `agents`, `workflows`, `checklist`, `usage`, `archive`, `skills` |
| `modalRegistry` | `modalRegistry.ts` | ✅ Yes | `ModalComponentProps { modalId, payload, onClose }` — `command-palette`, `settings-hub`, `confirm-gate`, `custom-provider-wizard`, `onboarding` |
| `settingsRegistry` | `settingsRegistry.ts` | ✅ Yes *(omits `SettingsGroup` type)* | Sections `{ id, label, description?, icon?, group?, tint?, component, entries? }` + `groups()`, `search()` |
| `slashCommandRegistry` | `slashCommandRegistry.ts` | ✅ Yes | `{ id, command, group, description?, detail?, glyph?, tone?, acceptsArgs?, run? }` |
| `mentionProviderRegistry` | `mentionRegistry.ts` | ✅ Yes | Triggers `@file`, `@symbol`, `@diff`, `@terminal`, `@errors` |
| `usageMeterRegistry` | `usageMeterRegistry.ts` | ✅ Yes | `{ id, providerId, label, sourceKind: 'quota'\|'credit', meter }` |
| `terminalProfileRegistry` | `terminalProfileRegistry.ts` | ❌ **No** *(direct path import)* | `{ id, label, icon? }` |

---

## 10. Chat Components, Inline Blocks & GenUI Macros

### 10.1 Core Chat Surface (`packages/ui/src/components/chat/`)

- **Timeline & Messages:** `Timeline.tsx`, `timeline/UserPromptBubble.tsx`, `timeline/MarkdownReplyBody.tsx`, `timeline/PendingSteersList.tsx`, `timeline/PromptNavigator.tsx`, `PassageToolbar.tsx`.
- **Thinking & Tool Trail:** `thinking/ThinkingBlock.tsx` (`OrbitalIconSpinner` + semantic chapter grouping + live open / auto-collapse on completion; internal tool rows & `FullOutputBlock` — no standalone exported tool-call block).
- **Composer (`composer/`):** `Composer.tsx`, `ModelPicker`, `ModelPickerGroup`, `ModelHarnessStrip`, `ModelEffortCapsule`, `EffortSlider`, `EffortPopover`, `IconPillMenu`, `ComposerPopover`, `ComposerSendButton`, `ComposerDraftParts`, `ComposerContextRing`, `ComposerAttachMenu`, `MicButton`, `SlashCommandMenu`.
- **Navigation:** `sidebar/ThreadSidebar.tsx`, `ThreadRow`, `ProjectThreadGroup`, `SidebarEnvSwitcher`, `AddProjectPopover`, `SideChatDrawer`.

### 10.2 Chat Inline Blocks (`features/chat/` & `InlineBlockHost`)

Rendered via `<InlineBlockHost id kind resourceUri payload registry={inlineBlockRegistry} />`:

| Block | File | Registry Kind | Purpose |
|---|---|---|---|
| `ReasoningPillBlock` | `features/chat/ChatInlineBlocks.tsx` | `reasoning-pill` | Compact collapsible reasoning summary card. |
| `ApprovalGateBlock` | `features/chat/ChatInlineBlocks.tsx` | `approval-gate` | Inline tool/command approval card (Allow / Deny / Always Allow). |
| `InlineDiffBlock` | `features/chat/ChatInlineBlocks.tsx` | `inline-diff` | Compact file diff card embedded in timeline. |
| `ChecklistBlock` | `features/chat/ChatInlineBlocks.tsx` | `checklist` | Interactive task checklist card. |
| `GitGraphBlock` | `features/chat/ChatInlineBlocks.tsx` | `git-graph` *(untyped in union)* | Inline `CommitGraph` embedded in chat. |
| `SubagentCard` | `features/chat/blocks/SubagentCard.tsx` | `subagent-card` | Live subagent status card with `Now / Next` pill & side-chat launch. |
| `InlineQuestionCard` | `features/chat/blocks/InlineQuestionCard.tsx` | `inline_question` | Structured agent question prompt inside timeline. |
| `AutoVerifyReceiptBlock` | `features/chat/blocks/AutoVerifyReceipt.tsx` | `auto-verify-receipt` *(untyped in union)* | Verification command receipt & pass/fail summary. |
| `QueuedFollowUpStrip` | `features/chat/QueuedFollowUpStrip.tsx` | *(standalone strip)* | Queued follow-up prompt chips above composer. |

### 10.3 GenUI / OpenUI Macro Library (`features/genui/openui-library.tsx`, `id: 'usagii-genui'`)

Rendered by `<GenUiBlock />` → `<OpenUiRenderer />` (`primitives/genui/openui-solid/`). **23 components are registered** (header docstring says 20 — `Slider`, `Toggle`, `ActionButton` were added after):

| Category | Registered Macros |
|---|---|
| **Layout (3)** | `Stack` (`direction`, `gap: sm\|md\|lg`), `Grid` (`columns: 1–3`, `gap`), `Card` (`title`, hairline `EmbeddedSection`) |
| **Interactive Inputs (6)** | `Choice` (single/multi/card-grid + custom answer), `Form` (text/textarea/number/stepper/range/select/segmented/boolean/checkbox/date/color), `SecretInput` (ephemeral masked input, scrubbed on submit), `PagedPrompt` (multi-step wizard), `Slider` (reactive `$var`), `Toggle` (reactive `$var`) |
| **Actions (1)** | `ActionButton` (`variant: primary\|secondary\|ghost`, runs `@Set`, `@Reset`, `@ToAssistant`, `@OpenUrl`) |
| **Data & Viz (7)** | `Table` (wraps `DataTable`, sortable + paginated), `Chart` (pure-SVG `bar\|line\|donut\|radar`), `Diagram` (Pele SVG `flowchart\|sequence\|er`), `StatRow` (KPI strip + deltas), `MetricBars` (horizontal percentage bars), `KeyValueCard` (copyable KV list), `ArchitectureStack` (layered stack diagram) |
| **Content & Status (6)** | `Tabs` (hairline-underlined markdown panels), `Steps` (numbered vertical timeline), `StatusCards` (card grid with bullets/links), `InfoCardGrid` (wraps primitive `InfoCardGrid`), `MediaCards` (`carousel\|stack\|grid`), `CodeSnippet` (filename, line numbers, highlights, copy) |

### 10.4 Other Domain Feature Blocks

- **Diff:** `features/diff/{DiffWalkthroughPane, DiffHunkActions, DiffCommentBar}.tsx`
- **Inspector:** `ProjectDetailsCard`, `TaskListCard`, `SubagentsListCard`, `ProjectChangesAccordion` (all composed on `SectionCard`)
- **Terminal / Browser / Explorer:** `TerminalView`, `TerminalChrome`, `BrowserToolbar`, `BrowserTabStrip`, `BrowserOverflowMenu`, `FindBar`, `LoadingBar`, `DeviceEmulationBar`, `FileExplorerPane`
- **Other:** `UsageLimitRings`, `JitInstallCard`, `SubagentSideChatPane`, `SubagentInspectorCard`, `AnnotationOverlay`, `AnnotationSendPreviewDialog`, `AutoVerifySettings`

---

## 11. Consistency & Drift Audit

These are the exact inconsistencies found across `packages/ui/src/` and `docs/`. Fixing these will make the component library genuinely uniform.

| # | Severity | Issue | Exact Locations | Recommended Fix |
|---|---|---|---|---|
| **1** | High | **Two parallel primitive layers** (`primitives/` vs `components/primitives/`), with re-export shims and direct legacy imports | `packages/ui/src/primitives/` (103 files) vs `packages/ui/src/components/primitives/` (19 files); e.g. `features/browser/DeviceEmulationBar.tsx:3` imports legacy path | Move or re-export all canonical primitives under `packages/ui/src/primitives/` and ban direct imports from `components/primitives/*` in features. |
| **2** | High | **5 incompatible tone vocabularies** across display/control primitives | `BadgeTone` (`+elevated`), `InfoCardTone`/`ProgressBarTone` (`+accent`), `ChoiceCardBadgeTone` (`neutral\|info\|success`), `InlineAlertTone` (`error\|warning`), `UsageMeterTone` (`success\|warning\|error\|info`) | Define a shared `SemanticTone` base union in `primitives/types.ts` and narrow via `Extract<SemanticTone, ...>` per component. |
| **3** | High | **Overlapping overlay, drawer, tab & list primitives** | `Dialog` vs `ModalShell`; `Sheet` vs `SecondaryDrawerHost`/`PaneAside`; `FloatingScrollbar` vs `.smart-scroll`; `Tabs` vs `PaneTabBar`/`VerticalTabList`/`SegmentedControl` (`Tooltip` migrated onto `PopoverPortal`) | Deprecate/remove unused `Dialog`, `Sheet`, `FloatingScrollbar`; enforce [Section 2](#2-use-this-not-that-canonical-decision-guide). |
| **4** | Low (partial) | **Specialized badge CSS classes alongside canonical `<Badge />`** | Canonical `<Badge />` (`primitives/display/Badge.tsx`, 7 tones incl. `accent`, `xs\|sm`, borderless `subtle\|solid`, `pill\|square`); dead `.ura-thread-diff-badge` removed; 6 specialized CSS classes remain | Migrate remaining specialized CSS badge classes onto `<Badge />` over time (`.ura-inline-badge` stays for markdown HTML output). |
| **5** | ✅ Resolved | **Consolidated concentric 4-step (+ pill) radius scale** (`row 8px`, `control 12px`, `floating 14px`, `panel 16px`, `pill 9999px`) | `tokens.css`, `index.css`, `theme-tokens.ts`, `cn.ts`, `scripts/check-ui-tokens.ts` | Enforced by `bun run check:ui-tokens` (zero role-based `.rounded-floating` overrides or `20px–24px` radii). |
| **6** | Medium | **8 `components/primitives/` files undocumented in `docs/PRIMITIVES.md` & missing `@primitive` TSDoc** | `Dialog`, `Menu`, `Sheet`, `Tabs`, `List`, `VirtualList`, `FloatingScrollbar`, `shared.tsx` (+ utility files in `motion/`, `overlay/`, `modal/`, `virtual/`, `genui/`; `Tooltip` & `Badge` canonicalized under `primitives/`) | Add `@primitive` TSDoc headers (AGENTS §5.2) to all public primitives and update `docs/PRIMITIVES.md`. |
| **7** | Medium | **Barrel omissions forcing direct path imports** | `registries/index.ts` omits `terminalProfileRegistry` & `SettingsGroup`; `primitives/tabs/index.ts` omits `VerticalTabList` | Export `terminalProfileRegistry`, `SettingsGroup`, and `VerticalTabList` from their respective barrels. |
| **8** | Medium | **Registry union drift** (runtime kinds relying on `(string & {})` escape hatch) | `RightPaneKind` missing `'preview' \| 'new-tab'` (registered in `AppShell.tsx:1142,1454`); `InlineBlockKind` missing `'auto-verify-receipt' \| 'git-graph'` | Add those literal kinds to `RightPaneKind` and `InlineBlockKind`. |
| **9** | Medium | **Theme token reachability & Drift #9** (only 22/69 color tokens reachable from GitHub/VS Code themes; 12 safety tokens hard-locked; 7 `COLOR_TOKEN_VARS` unmapped; 28 unregistered: 1 unused `accent-blush` + 3 opaque fills + 24 role tints) | `tokens.css`, `packages/shared/src/theme-tokens.ts`, `packages/shared/src/contrast.ts`, `packages/engine/src/theme/color-mapper.ts`, `store.ts`, `packages/ui/src/theme/apply-theme.ts` | **Planned for batch pass:** prune `--ura-accent-blush`; register 27 active tokens in `COLOR_TOKEN_VARS`; add `adjustForContrast` (WCAG AA 4.5:1 text / 3:1 border & focus) in `contrast.ts`; unlock & AA-clamp the 12 `--ura-safety-*` tokens from VS Code `errorForeground`/`editorWarning.foreground`/`focusBorder`; map/derive the 7 unmapped tokens (`diff-*`, `glass-floating-bg`, `element-fill-*`) and add `@media (forced-colors: active)` role remaps. |
| **10** | Low | **Doc contradictions & stale metadata** | `docs/PRIMITIVES.md:169` says `RangeSlider` doesn't exist (it does); bloom scale `0.94` vs `0.78`; tab height `30px` vs `36px`; `genui-component-redesign.md:127` says SolidJS `1.9`; `openui-library.tsx` header says 20 macros (23 registered); `usagi-duo-palette.json` uses legacy `--bg-shell` names | Overhaul `docs/PRIMITIVES.md` and `docs/DESIGN_SYSTEM.md` after cleanup decisions are finalized. |
| **11** | Low | **`@primitive` TSDoc tag misused on feature modules** | 14 files in `features/*` and `components/chat/composer/ComposerPopover.tsx` carry `@primitive` headers | Replace `@primitive` on feature modules with `@feature` / `@block` so primitive audits stay accurate. |
