# Spec: Embedded Apple-Polish GenUI Component Family Redesign

> **Status:** Approved (Phase 1 complete — ready for Impeccable HTML mockup)  
> **Related PR (paused):** PR #43 (`feat/openui-solid-renderer`, `e3046d3`)  
> **Design & Architecture Authorities:** [docs/DESIGN_SYSTEM.md](../DESIGN_SYSTEM.md) · [docs/PRIMITIVES.md](../PRIMITIVES.md) · `AGENTS.md`

---

## Assumptions

Before we move to the Impeccable HTML mockup and implementation plan, this spec assumes:

1. **Both legacy ```` ```spec ```` and OpenUI ```` ```openui ```` consume the same redesigned components:** All 10 GenUI components (`Choice`, `Form`, `Table`, `Tabs`, `Diagram`, `KeyValueCard`, `ArchitectureStack`, `Steps`, `MetricBars`, `StatusCards`) will be redesigned once and wired into both `<GenUiBlock />` and `usagiiOpenUiLibrary` (when PR #43 resumes).
2. **Protocol schemas stay backwards-compatible (additive only):** Existing `UiMacro` prop shapes in `@usagii/shared` remain valid. New optional capabilities are strictly additive: `multiple?: boolean` on `Choice`, plus optional `note?: string` and `dismissed?: boolean` in `ui_interaction_submit` payloads.
3. **Theme parity:** Every redesigned component must render cleanly in **Light**, **Dark**, **High Contrast**, and **Windows Forced Colors** using `--ura-*` tokens only.
4. **Impeccable-first mocking:** No production `.tsx` or `index.css` changes will be made until an interactive HTML mockup (`docs/design/mocks/genui-embedded-redesign-mock.html`) is reviewed and approved.
5. **PR #43 remains untouched for now:** This spec targets `dev` (`f2e65d4`+, including PR #42's `@shadcn/lint` and `CN_THEME_EXTENSION` contracts). PR #43 can be rebased onto the redesigned components later.

---

## 1. Objective

### Problem Diagnosis
Today's 10 GenUI components in `packages/ui/src/features/genui/` read like unrelated widgets bolted onto the chat timeline:
- **Split container grammar:** `GenUiTable` and `GenUiSteps` render bare (`.ura-genui-bare`) while the other 8 wrap themselves in boxed `.ura-genui-surface` cards. Nesting inside OpenUI `Card` produces double-bordered boxes-inside-boxes.
- **Fragmented headers & badges:** `GenUiChoice` uses `<Badge />`, while `GenUiDiagram`, `GenUiSteps`, and `GenUiStatusCards` render bespoke `.ura-genui-tag` spans. Some components use `.ura-genui-header`, others drop a bare `.ura-genui-title`, and `GenUiTabs` has no header grammar at all.
- **Visual noise vs. chat prose:** Heavy boxed borders, inconsistent padding, and bespoke per-component row styles make GenUI blocks feel foreign next to Usagii's calm chat prose and recent Apple-design polish (`subagents-apple-polish`).
- **Uneven interactivity:** Some components lack useful interactions (e.g., diagram zoom/reset or copyable values), while adding ornamental controls to purely informational output would add clutter.

### Desired Outcome
Unify all **10 structured GenUI components** plus **3 OpenUI layout wrappers (`Stack`, `Grid`, `Card`)** into **one cohesive, Apple-polish component family** that sits **embedded** directly in the chat prose column — feeling native to the conversation rather than like foreign widget boxes — with **purposeful interactivity only** where the content genuinely calls for it.

### Out of Scope
- Merging or modifying PR #43 right now.
- Sandboxed inline HTML/CSS/JS mockup rendering (OpenChamber / Artifacts-style) — explicitly deferred to a separate later track.
- Changing engine-side GenUI routing, token budgets, or Tier 2 MCP tool schemas.

---

## 2. Shared Embedded Surface Grammar

Every GenUI component inherits one unified **embedded-in-prose** grammar derived from [docs/DESIGN_SYSTEM.md](../DESIGN_SYSTEM.md) and `subagents-apple-polish`:

### 2.1 Surface & Elevation Rules
- **Embedded by default (no heavy outer box):** Top-level GenUI blocks sit flush with the chat prose column width (`--ura-message-max`), separated from surrounding prose by calm vertical rhythm (`--ura-space-3` / `12px` top/bottom) and subtle hairline structure (`1px solid var(--ura-border-subtle)`) rather than heavy card frames or drop shadows.
- **Subtle inset wells only when grouping demands it:** Interactive input containers (`Choice` rows, `Form` fields), diagram viewports, and `Card` wrappers use `--ura-bg-surface` or `--ura-element-fill-rest` with `1px solid var(--ura-border-subtle)` and `12px` (`--ura-radius-field` / `--ura-radius-control`) corners — never `--ura-bg-elevated` drop-shadowed cards.
- **Anti-double-boxing invariant:** When a component renders inside an OpenUI `Card`, `Stack`, or `Grid` container (via a shared `EmbeddedSurfaceContext`), inner components drop redundant outer hairlines/margins so nested compositions stay crisp and flat.

### 2.2 Shared Header, Body & Footer Rhythm
All blocks use a single shared structural primitive (`<EmbeddedSection />`, see Section 3):
- **Header (optional, omitted when no title/meta/actions):** Single compact horizontal row (`min-height: 28px`, `gap: var(--ura-space-2)`):
  - Leading: title in `--ura-font-ui`, `--ura-type-body` (`13.5px`), weight `--ura-label-weight` (`500`), `--ura-fg-primary`.
  - Inline status: canonical `<Badge />` primitive (replaces bespoke `.ura-genui-tag`).
  - Trailing actions: quiet `24px` (`size="xs"`) `variant="ghost"` `<Button />` or `<IconButton />` controls when purposeful (e.g., `Copy`, `Source` / `Visual`, plus a quiet `Quote` button to reference the block into the composer with an optional comment via `<GlassPopover />`).
- **Body:** Content-specific layout using `4px` grid tokens (`--ura-space-2` `8px` between rows, `--ura-space-3` `12px` between logical sections).
- **Footer / Caption (optional):** Quiet footnote (`--ura-type-caption`, `--ura-fg-muted`) or, on response-requiring components (`Choice`, `Form`), a unified **Response Action Bar**:
  - Leading: quiet **`+ Add note`** ghost pill toggle that smoothly expands an inline note textarea (`12px` radius) so the user can attach extra context before submitting.
  - Trailing: quiet **`Dismiss`** ghost pill (notifies the agent `{ dismissed: true }` and settles into a calm `Dismissed` receipt) alongside the primary **`Submit`** pill (`9999px`).

### 2.3 Geometry, Typography & Motion Invariants
- **Radii:**
  - `9999px` (`rounded-pill`): standalone action buttons (`Submit`, `Copy`, `Visual/Source`), `<Badge />`, `<SegmentedControl />`, `<Switch />`.
  - `8px`: stacked interactive rows (`RadioRowList`, key-value rows, status items).
  - `12px` (`rounded-field` / `rounded-control`): inputs, selects, diagram viewport, `Card` container.
- **Zero layout-jitter font-weight shifts:** Hover, active, and selected states never change `font-weight` (consistent with `fbe12cf` on `dev`); emphasis uses fill (`--ura-element-fill-hover` / `--ura-element-fill-selected`), hairline border (`--ura-border-strong` / `--ura-accent-solid`), and color (`--ura-fg-primary`).
- **Tabular numbers:** All metric values, step ordinals, and numeric table cells use `font-variant-numeric: tabular-nums` (`--ura-font-code` for mono metadata/values).
- **Motion:** Uses only `--ura-spring-snappy` / `--ura-ease-expo-out` / `--ura-ease-spring-soft` via CSS tokens or `primitives/motion/*`; settles to `0ms` under `prefers-reduced-motion: reduce` and `data-instant-motion="true"`.

---

## 3. Primitive-First Architecture & Layer Mapping

### 4-Point Architecture Check (`AGENTS.md` Gate)
1. **Primitives reused & created:**
   - **New generic primitives:**
     - `<EmbeddedSection />` (and `EmbeddedSectionContext`) in `packages/ui/src/primitives/inline-block/EmbeddedSection.tsx` — owns embedded prose-column spacing, optional hairline header/action slot, optional caption/footer slot, and nested surface de-duplication (`data-nested="true"`).
     - `<ProgressBar />` in `packages/ui/src/primitives/display/ProgressBar.tsx` — owns the slim `6px` rounded-pill allocation/metric track and dynamic percentage width so `GenUiMetricBars` has zero inline `style={{ ... }}` under `shadcn/no-inline-styles`.
     - `<Pagination />` in `packages/ui/src/primitives/controls/Pagination.tsx` — quiet embedded pagination bar (`Prev`/`Next` pills, tabular page buttons, item range readout) shared by `DataTable`, `GenUiTable`, and long lists.
     - `<DatePicker />` & `<ColorPicker />` in `packages/ui/src/primitives/controls/` — `12px` field triggers opening flat frosted `<GlassPopover />` pickers: a monthly calendar grid for dates, and a **full 2D Saturation/Value + Hue spectrum + Hex/RGB color picker** (not just preset swatches), automatically inheriting WebView2 `SetWindowRgn` cutout coordination.
     - `<InfoCardGrid />` & `<MediaCard />` in `packages/ui/src/primitives/display/` — informational bento/snapshot card grid (tinted icon squircle, title, subtitle, bottom figure) and flexible, content-agnostic `<MediaCard variant="overlay" | "split" | "compact" />` composable inside `Grid`/`Stack`/`Carousel` (local/data/allowlisted assets only, preserving Usagii's zero-beacon CSP).
   - **Existing primitives reused:** `<InlineBlockHost />`, `<CollapsibleCard />` (streaming skeleton only), `<Badge />`, `<Button />`, `<IconButton />`, `<SegmentedControl />`, `<RadioRowList />`, `<Input />`, `<Select />`, `<Switch />`, `<Tabs />`, `<DataTable />`, `<SmartScrollArea />`, `<Icon />`, and `cn()` from `packages/ui/src/lib/cn.ts`.
2. **Multi-feature reuse (3+ consumers):** `<EmbeddedSection />` will serve all 10 GenUI blocks, OpenUI `Card`, `AutoVerifyReceipt`, and `ChecklistBlock` (and future inline chat blocks).
3. **Strict layer boundary confirmation:** `packages/ui/src/primitives/inline-block/EmbeddedSection.tsx` has **zero** imports from `features/*`, `adapters/*`, or domain schemas; `packages/ui/src/features/genui/*` renders **zero** layout chrome (`position: fixed`, custom backdrops, custom scrollbars, resize handles) and **zero** `classList` or inline `style={{ ... }}` literals.
4. **Tokens & curves:** `--ura-bg-canvas`, `--ura-bg-surface`, `--ura-element-fill-rest/hover/selected`, `--ura-border-subtle/strong`, `--ura-fg-primary/secondary/muted`, `--ura-accent-solid/subtle/fg`, `--ura-safety-*`, radii `9999px` / `8px` / `12px`, curves `--ura-ease-expo-out`, `--ura-ease-spring-soft`, `--ura-spring-snappy`.

---

## 4. Per-Component Specification & Purposeful Interactivity Matrix

> **Rule of restraint:** Interactivity is included *only* when it directly helps the user act on or inspect the output. Purely informational outputs stay calm and non-interactive.

| Component | Surface Role | Primitives Used | Purposeful Interactivity | Explicitly Non-Interactive |
| :--- | :--- | :--- | :--- | :--- |
| **`Choice`** | Interactive decision prompt (single, multi-select, or card grid) | `<EmbeddedSection />`, `<RadioRowList />`, checkbox rows (`5px` box), `<ChoiceCardGrid />` (card buttons), `<Button />`, `<Badge />`, `<Textarea />` | Single-select (`radio`), multi-select (`multiple: true`, checkbox rows + live selected count), or visual card buttons (`layout: 'cards'`), **`+ Add note`** expandable context field, **`Dismiss`** (notifies agent), and **`Submit`** pill; locks cleanly into a calm settled receipt (`Submitted` or `Dismissed` badge + chosen option(s) + attached note). | No edit-after-submit; no extraneous reset/copy buttons. |
| **`Form`** | Interactive structured input | `<EmbeddedSection />`, `<Input />`, `<Textarea />`, `<NumberStepper />`, `<DetentSlider />`, `<Select />`, `<SegmentedControl />`, `<Switch />`, `<Checkbox />`, `<TagChipInput />`, `<DatePicker />`, `<ColorPicker />`, `<Button />`, `<Badge />` | Full input primitive coverage (`text`, `textarea`, `number`, `stepper`, `range`, `select`, `segmented`, `boolean`, `checkbox`, `tags`, `date` calendar popover, `color` swatch/hex popover), inline validation, **`+ Add note`** expandable context field, **`Dismiss`** (notifies agent), and **`Submit`** pill; locked settled state preserving submitted values + note (or `Dismissed` receipt). | No multi-step wizard chrome or unrequested draft-clear buttons. |
| **`PagedPrompt`** | Multi-step / grill session paged input | `<EmbeddedSection />`, `<ProgressBar />`, `Choice` / `Form` per page, `<Button />`, `<Badge />`, `<Textarea />` | Step indicator (`Question 1 of N`) + slim progress bar + clickable visited step dots, `Back` / `Next` / `Submit all` navigation, **`+ Add note`**, and **`Dismiss`**; settles into one compact summary receipt of all page answers. | Zero modal hijack; stays embedded inline in chat. |
| **`InfoCardGrid`** | Embedded informational tile grid | `<EmbeddedSection />`, `<InfoCardGrid />`, `<Icon />` | **Informational by default:** optional top summary pill chips + 2–3 column quiet tiles (tinted `28×28px` icon squircle, title, muted subtitle, crisp bottom `tabular-nums` figure + context). | Zero fake click handlers or hover lifts on static info tiles. |
| **`MediaCard`** | Flexible inline visual card (`overlay` \| `split` \| `compact`) | `<EmbeddedSection />`, `<MediaCard />`, `<SmartScrollArea />`, `<Badge />`, `<Button />` | Content-agnostic visual building block composed freely by the AI in `Stack`, `Grid`, or horizontal `Carousel` (not locked to one template). Supports `overlay`, `split`, and `compact` layouts with local/data/allowlisted image sources only (zero-beacon CSP). | Cards without `href`/action omit interactive arrows and stay calm visual displays. |
| **Live Reactive Calculators** *(via OpenUI `$variables`)* | Client-side reactive computation | `<OpenUiRenderer />` `$variables` store + `DetentSlider` / `NumberStepper` / `SegmentedControl` + `StatRow` / `MetricBars` | Changing inputs bound to `$variables` recomputes dependent `StatRow` totals, `MetricBars`, and labels live at 60fps inside the chat turn with **zero LLM round-trip**. | No network calls or automatic turn submission while dragging sliders. |
| **`StatRow`** | Embedded KPI / metric strip | `<EmbeddedSection />` | **Informational by default:** borderless embedded strip with `1px` vertical hairline dividers between stats, crisp large `tabular-nums` values, quiet labels, and inline semantic delta (`+4.8%` / `-2.1%`). | Zero boxed cards or fake click handlers. |
| **`Chart`** | Embedded data visualization (SVG) | `<EmbeddedSection />`, `<SegmentedControl />` (optional series/view switch when multi-view), `<SmartScrollArea />` | Lightweight pure-SVG themed charts supporting **Grouped/Stacked Bar**, **Line/Area**, **Donut**, and **Radar** with inline dot legend, hairline gridlines/web, `tabular-nums` axes, and quiet hover value readout. | Zero heavy runtime chart libraries; no drag-editing or decorative 3D/glow effects. |
| **`CodeSnippet`** | Embedded code / diff snippet (inside GenUI compositions) | `<EmbeddedSection />`, `<Button />` (`Copy`), `<SmartScrollArea />` | Complements (does **not** replace) standard Markdown fenced code blocks — shares the exact same visual chrome (filename + language badge, optional line numbers & highlighted lines, **`Copy`**, **`Quote`** into composer) when code is composed inside GenUI `Tabs`/`Card`/`Grid`. | Read-only (no inline editor chrome); ordinary prose code fences stay standard Markdown. |
| **`Table`** | Structured data comparison | `<EmbeddedSection />`, `<DataTable />`, `<Pagination />`, `<SmartScrollArea />` | Column sorting (`asc`/`desc`/none, persisted via `/state`) **only when `sortable` is true**; `<Pagination />` shown **only when rows exceed page size**; horizontal scroll on narrow panes. | Non-sortable tables have plain, non-clickable headers (no fake sort cursors/chevrons); short tables show no pagination bar. |
| **`Tabs`** | Multi-view prose/content | `<EmbeddedSection />`, `<Tabs variant="compact" />` (quiet underline hairline tab bar) | Switching active tab (persisted via `/state/activeTab`), keyboard Left/Right nav, smooth panel swap. | Tab content itself stays clean embedded GFM markdown; no nested card chrome. |
| **`Diagram`** | Technical visual (Pele SVG) | `<EmbeddedSection />`, `<SegmentedControl />` (`Visual`/`Source`), `<IconButton />`, `<SmartScrollArea />` | Wraps `pele` (`obsidianmd/pele`, synchronous MIT SVG — does **not** replace Pele) with `Visual` ↔ `Source` toggle, one-click `Copy` source, `Quote`, and horizontal scroll. *(Zoom controls deferred — keep in mind for a later pass.)* | No external links/images (zero-beacon security invariant preserved); no drag-editing. |
| **`KeyValueCard`** | Structured metadata summary | `<EmbeddedSection />`, `<IconButton />` | Quiet header `Copy` action (copies `k: v` lines); optional per-row hover copy only if value is mono/code-like — otherwise calm tabular alignment. | Rows themselves are not clickable buttons; no expand/collapse on flat key-value pairs. |
| **`ArchitectureStack`** | Layered system diagram | `<EmbeddedSection />`, `<Badge />`, `<Icon />` | **Informational by default:** clean hairline-separated layers, muted directional connectors (`ArrowDown` / `ArrowUpDown`), subtle side-by-side column splits, quiet mono chips. | No fake click handlers or expanders on layers. |
| **`Steps`** | Sequential process / lifecycle | `<EmbeddedSection />`, `<Badge />` | **Informational by default:** crisp vertical hairline rail with tabular step numbers aligned to chat prose, optional semantic `<Badge />` (suppressing redundant `"Step 1"` ordinals). | No fake checkboxes (interactive checklists belong to `ChecklistBlock`, not `Steps`). |
| **`MetricBars`** | Allocation / comparison bars | `<EmbeddedSection />`, `<ProgressBar />` | **Informational by default:** clean label + right-aligned `tabular-nums` value over slim `6px` rounded-pill tracks (`--ura-element-fill-rest` + semantic tone fill) owned by `<ProgressBar />` (zero inline styles in `features/**`). | No fake sliders or filter controls. |
| **`StatusCards`** | Comparison / status list | `<EmbeddedSection />`, `<Badge />`, `<Icon />` | **Informational + safe links only:** hairline-divided stacked items with title, optional `<Badge />`, summary, bullets, and allowlisted external links (`target="_blank" rel="noopener noreferrer"`) *only* when `linkUrl` is present. | Items without `linkUrl` are calm non-interactive rows (no hover lift or fake click cursor). |
| **`Stack` / `Grid` / `Card`** *(OpenUI wrappers)* | Composition containers | `<EmbeddedSection />` (`Card` only), layout flex/grid (`Stack`/`Grid`) | Pure layout composition; `Card` provides a single subtle `--ura-bg-surface` container and sets `EmbeddedSectionContext` `nested = true` so child components suppress outer chrome. | Zero interactive chrome of their own. |

### Quote / Reference to Composer Flow
- Every top-level `<EmbeddedSection />` exposes a quiet header **`Quote`** button (muted at rest, full contrast on hover/focus).
- Clicking **`Quote`** opens a flat frosted `<GlassPopover />` (`14px` radius, `blur(24px)`, `1px solid var(--ura-border-subtle)`) displaying the referenced block's kind + title and a comment `<Textarea />`.
- Submitting the popover appends a removable **Reference Chip** (component kind, title, and user comment) into a docked **Referenced Blocks** tray directly above the chat `<Composer />` input (matching the docked no-harness notice pattern on `dev`).

### Streaming & Settled Lifecycle States
- **Streaming (no root yet):** Calm embedded skeleton bar inside `<EmbeddedSection />` (replacing the heavy `<CollapsibleCard />` chrome for streaming GenUI so it doesn't visually jump when content arrives).
- **Streaming (OpenUI incremental updates):** Leaf-level updates via SolidJS `createStore` + `reconcile` without remounting or jumping scroll position.
- **Settled (`submitted` / `dismissed` / `aborted` / `rejected`):** Interactive `Choice` and `Form` lock inputs cleanly, display a calm `<Badge />` status (`Submitted` / `Dismissed`) in the header, preserve any attached note, and show inline `--ura-safety-error-fg` alert text on recoverable rejection without breaking layout.

---

## 5. Tech Stack & Commands

- **Stack:** SolidJS `2.0`, TypeScript `7.0` (`tsc -b`), Tailwind CSS v4 (`@theme inline`), `@kobalte/core`, `pele` (SVG diagrams), `cn` via `packages/ui/src/lib/cn.ts`, Bun `1.4`, Biome `2.6`, Oxlint `1.96` + `@shadcn/lint` + `eslint-plugin-solid`.
- **Verification commands (from repo root):**
  ```powershell
  # Targeted UI tests (isolated per file — never --no-isolate for UI)
  bun test --isolate ./packages/ui/test/genui-components.test.tsx ./packages/ui/test/no-raw-literals.test.ts ./packages/ui/test/ui-primitive-alignment.test.tsx ./packages/ui/test/cn.test.ts

  # Lint & token guardrails
  bun run check:ui-tokens
  bun run check:motion-boundaries
  bunx biome check --write <touched-files>
  bun run lint:oxlint
  bunx tsc -b

  # Final gate before PR
  bun run verify
  ```

---

## 6. Project Structure

```text
docs/
  specs/genui-component-redesign.md            ← This specification
  design/mocks/genui-embedded-redesign-mock.html ← Interactive Impeccable mockup (next phase)
  PRIMITIVES.md                                ← Updated with <EmbeddedSection /> contract
packages/ui/src/
  primitives/inline-block/
    EmbeddedSection.tsx                        ← New generic embedded inline-section primitive
    index.ts                                   ← Barrel export
  features/genui/
    GenUiChoice.tsx ... GenUiStatusCards.tsx   ← Redesigned consumers mounted via InlineBlockHost
    GenUiBlock.tsx                             ← Dispatcher (legacy spec + future OpenUI)
  styles/index.css                             ← Unified .ura-embedded-* & refined .ura-genui-* rules
packages/ui/test/
  genui-components.test.tsx                    ← Updated behavior + accessibility assertions
  no-raw-literals.test.ts                      ← Token & raw-literal guardrail
```

---

## 7. Code Style Example

```tsx
/**
 * @primitive EmbeddedSection
 * @invariants
 * - Renders inline chat content embedded in the prose column with calm hairline rhythm.
 * - Reads `EmbeddedSectionContext` so nested sections suppress redundant outer chrome.
 * - Uses `cn()` from `packages/ui/src/lib/cn.ts` exclusively (zero `classList`, zero feature imports).
 * @consumers `GenUi*`, `OpenUiCardComponent`, `AutoVerifyReceipt`, `ChecklistBlock`
 */
export function EmbeddedSection(props: EmbeddedSectionProps): JSX.Element {
  const isNested = useContext(EmbeddedSectionContext);
  return (
    <section
      class={cn('ura-embedded-section', isNested && 'ura-embedded-section-nested', props.class)}
      data-nested={isNested ? 'true' : undefined}
    >
      <Show when={props.title || props.badge || props.actions}>
        <header class="ura-embedded-header">
          <div class="ura-embedded-heading">
            <Show when={props.title}>{(title) => <h4 class="ura-embedded-title">{title()}</h4>}</Show>
            <Show when={props.badge}>{props.badge}</Show>
          </div>
          <Show when={props.actions}>
            <div class="ura-embedded-actions">{props.actions}</div>
          </Show>
        </header>
      </Show>
      <div class="ura-embedded-body">{props.children}</div>
      <Show when={props.caption}>{(cap) => <p class="ura-embedded-caption">{cap()}</p>}</Show>
    </section>
  );
}
```

---

## 8. Testing Strategy

- **Unit & DOM behavior (`packages/ui/test/genui-components.test.tsx`):** Verify every component renders inside `<EmbeddedSection />`, preserves all existing interaction contracts (`Choice` submit/lock/rejection, `Form` validation/submit, `Table` sort `/state` patch, `Tabs` activeTab `/state` patch + XSS sanitization, `Diagram` Pele SVG + `Visual`/`Source` toggle + copy, `KeyValueCard` copy, `Steps` ordinal badge suppression, `StatusCards` link sanitization), and verifies nested `Card` sets `data-nested="true"`.
- **Static guardrails:** `bun run check:ui-tokens`, `bun run check:motion-boundaries`, `packages/ui/test/no-raw-literals.test.ts`, `bun run lint:oxlint` (zero errors, zero `solid/reactivity` warnings), `bun run lint`, and `bunx tsc -b`.
- **Visual verification:** Interactive Impeccable HTML mockup reviewed across Light and Dark modes (plus narrow/compact widths) before writing `.tsx`.

---

## 9. Boundaries

- **Always:**
  - Build and get approval on the interactive Impeccable HTML mockup before editing `.tsx` or `index.css`.
  - Use `cn()` from `packages/ui/src/lib/cn.ts` and semantic `--ura-*` tokens exclusively.
  - Update `docs/PRIMITIVES.md` and TSDoc (`@primitive`, `@invariants`, `@consumers`) for `<EmbeddedSection />`.
  - Run targeted isolated UI tests + `check:ui-tokens` + `lint:oxlint` + `tsc -b` on every slice.
- **Ask first:**
  - Adding any new npm dependency or changing `@usagii/shared` `UiMacro` schemas.
  - Changing `oxlint.config.ts` contracts or adding new CSS custom properties to `tokens.css`.
  - Re-opening or rebasing PR #43.
- **Never:**
  - Import from `features/*`, `adapters/*`, or domain schemas inside `packages/ui/src/primitives/*`.
  - Use JSX `classList=`, raw hex/rgb/hsl/oklch colors, arbitrary Tailwind brackets (`[...]`), inline `style={{ ... }}` in `features/**`, or state-driven `font-weight` shifts.
  - Add ornamental interactive controls to purely informational GenUI components.

---

## 10. Success Criteria

1. All 10 GenUI components + `Stack`/`Grid`/`Card` share one unified embedded Apple-polish visual language (no `.ura-genui-tag`, no inconsistent `.ura-genui-surface` vs `.ura-genui-bare` split, no double-boxed nesting).
2. Interactive components (`Choice`, `Form`, `Table` when sortable, `Tabs`, `Diagram`, `KeyValueCard` copy, `StatusCards` with `linkUrl`) work smoothly with tactile Apple-polish feedback; purely informational outputs (`ArchitectureStack`, `Steps`, `MetricBars`, non-sortable `Table`, linkless `StatusCards`) carry zero fake/ornamental controls.
3. All components pass Light, Dark, High Contrast, and Reduced Motion checks with zero layout jitter.
4. `bun run check:ui-tokens`, `bun run check:motion-boundaries`, `bun run lint`, `bun run lint:oxlint`, `bunx tsc -b`, and `packages/ui/test/genui-components.test.tsx` + `no-raw-literals.test.ts` all pass with **0 errors**.
5. Interactive Impeccable mockup (`docs/design/mocks/genui-embedded-redesign-mock.html`) is approved by the user before implementation starts.

---

## 11. Resolved Decisions

1. **`Tabs` header style:** Quiet **underline hairline tab bar** (most embedded in chat prose).
2. **`Diagram` controls:** **`Visual / Source` + `Copy` + horizontal scroll** for now; keep subtle zoom controls in mind for a future iteration.
3. **`MetricBars` bar track:** Extract `<ProgressBar />` into `packages/ui/src/primitives/display/` so `GenUiMetricBars` has zero inline styles under `shadcn/no-inline-styles` (previewed in the mockup first).
