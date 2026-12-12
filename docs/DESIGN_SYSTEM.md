# usagii — Design System

> **Authoritative Design System Specification.**
> Live interactive component library: `bun run --filter @usagii/ui dev` → `http://localhost:1420/?dev=kit` · Component catalog & drift audit: [docs/COMPONENT_LIBRARY.md](./COMPONENT_LIBRARY.md) · Primitive contracts: [docs/PRIMITIVES.md](./PRIMITIVES.md) · Token sources: [tokens.css](../packages/ui/src/styles/tokens.css), [index.css](../packages/ui/src/styles/index.css), [theme-tokens.ts](../packages/shared/src/theme-tokens.ts)

---

## 1. Color Palette & Built-In Themes

Usagii uses the **Usagi Alabaster & Honey (Palette A)** multi-mode semantic palette across Light, Dark, and High Contrast (plus Windows Forced Colors) with **Hugeicons (`stroke-rounded`, `1.75px` stroke)** via `<Icon />`. Components **never** hardcode hex or RGB values in `.tsx`; they reference semantic CSS custom properties (`--ura-*`) via Tailwind v4 `@theme inline` tokens:

- **Workspace Hierarchy:** Recessed outer shell & chrome (`--ura-bg-surface`: `#F3F1EC` Light / `#0D0C0E` Dark) framing the elevated flat workspace canvas (`--ura-bg-canvas`: `#FCFBF9` Light / `#131214` Dark, zero outer drop shadow), elevated cards (`--ura-bg-elevated`), and subtle recessed wells (`--ura-bg-subtle`).
- **Interactive Fills & Borders:** Neutral ink-tinted control fills (`--ura-element-fill-rest`, `--ura-element-fill-hover`, `--ura-element-fill-selected`), subtle hairline seams (`--ura-border-subtle`), and crisp focus/hover edges (`--ura-border-strong`).
- **Brand & Safety Accents:** Usagi honey-gold accent (`--ura-accent-solid`, `--ura-accent-solid-hover`, `--ura-accent-on-solid`, `--ura-accent-fg`, `--ura-accent-subtle`) paired with WCAG AA safety tokens (`--ura-safety-warning-*`, `--ura-safety-error-*`, `--ura-safety-elevated-*`, `--ura-safety-focus-ring`). Currently hard-locked in `color-mapper.ts`; target spec is **WCAG-AA contrast-clamped recolourable derivation** (4.5:1 text / 3:1 border & focus) so imported themes harmonize without weakening contrast (`--ura-accent-blush` is retired/unused and queued for pruning).
- **Retired Settings tints:** `--ura-section-1` … `--ura-section-7` stay defined in `tokens.css` (Light, Dark, High Contrast; `CanvasText` under Forced Colors) for compatibility only. The binder colour bands that used them are retired: the Settings navigation draws no tint, so do not use these tokens in new UI. The active navigation row uses `--ura-accent-subtle` and heavier weight.

---

## 2. Typography & 4px Grid

Fonts are bundled locally via `@fontsource/inter` and `@fontsource/jetbrains-mono` (zero external network fetches, Tauri `'self'` CSP compliant) with native CJK fallbacks:

- **Base Grid:** `4px` (`--ura-space-1: 4px`, `--ura-space-1_5: 6px`, `--ura-space-2: 8px`, `--ura-space-2_5: 10px`, `--ura-space-3: 12px`, `--ura-space-3_5: 14px`, `--ura-space-4: 16px`, ..., `--ura-space-10: 40px`).
- **Optical Weight Balance:** Pill buttons with a leading icon pull the icon edge tighter (`pl-2.5 pr-3.5` for `xs`/`sm`, `pl-3 pr-4` for `md`/`lg`, `gap-1.5`, `leading-none`); trailing-icon pills use the inverse (`pl-3.5 pr-2.5` / `pl-4 pr-3`); text-only pills stay symmetric (`px-3.5` / `px-4`); icon-only buttons (`<IconButton />` / `iconOnly`) enforce `w === h` and `p-0`. Directional or bottom-heavy glyphs (`ShieldCheck`, `Chevron*`, `ArrowUp`) carry `0.5px` optical nudges via `<Icon opticalOffset />` (`--ura-icon-nudge-x`/`-y`). Compact `28px` composer dock circles use unified `1px` borders and even-pixel hover scaling (`scale(1.07)` → `30px`) so border and glyph expand concentrically.
- **UI Controls (`--ura-font-ui`):** `Inter`, `"Segoe UI Variable"`, `system-ui`, `sans-serif` — `12px–13px` weight `500` (`--ura-label-weight`), line-height `1.25`.
- **Chat & Prose:** `13.5px` weight `400` (`--ura-chat-body-size`), line-height `1.65`–`1.7`.
- **Monospace Meta & Code (`--ura-font-code`):** `"JetBrains Mono"`, `"Cascadia Code"`, `"Consolas"`, `monospace`, `tabular-nums`.
- **CJK Bindings:** `:lang(zh-Hans)` (`Microsoft YaHei UI`), `:lang(zh-Hant)` (`Microsoft JhengHei UI`), `:lang(ja)` (`Yu Gothic UI`) paired with `Inter` Latin glyphs.

---

## 3. Shape & Radius Grammar (Concentric 4-Step + Pill Scale)

Every surface uses the consolidated 4-step (+ pill) radius scale defined in `packages/ui/src/styles/tokens.css` and bridged in `packages/ui/src/styles/index.css` (`outerRadius − inset = innerRadius`). Legacy `20px`/`22px`/`24px` radii and role-based `.rounded-floating` overrides are forbidden (enforced by `bun run check:ui-tokens`).

| Surface / Control | Radius | CSS / Tailwind Token | Where Used |
| :--- | :--- | :--- | :--- |
| **List Row / Tooltip** | `8px` | `rounded-row` / `--ura-radius-row` | Dropdown options (`role="option"`), menu items (`role="menuitem"`, `role="menuitemradio"`), stacked rows (`14px` popover − `6px` pad = `8px`), floating tooltips (`[role="tooltip"]`) |
| **Control / Field / Squircle** | `12px` | `rounded-control` / `--ura-radius-control` | `<Select />` trigger, `<Input />`, `<Textarea />`, `<InlineAlert />`, `<ChoiceCardGrid />`, `<ActionCardGrid />`, concentric inner controls (`16px` panel − `4px` inset = `12px`) |
| **Floating Glass Overlay / Group** | `14px` | `rounded-floating` / `--ura-radius-floating` | `<GlassPopover />`, `<GlassMenu />`, `<Select />` listboxes (`6px` padding + `8px` inner rows = concentric corners), settings `<PropertyGroup />` |
| **Workspace Panel / Modal / Card** | `16px` | `rounded-panel` / `--ura-radius-panel` | Chat canvas, `<RightSplitHost />`, `<PaneContainer />`, `<BottomDrawerHost />`, `<SecondaryDrawerHost />`, `<ModalShell />`, `<SectionCard />`, Composer shell. **Zero-Shift Corner-Pinned Concentric Tab Hybrid:** outer pane shells carry the single `16px` (`--ura-radius-panel`) outer stroke; `<PaneTabBar />` tablist docks flush (`height: 36px`, `padding: 0 12px 0 0`, `gap: 2px`, `align-items: flex-end`); all tabs reserve `1px solid transparent` resting borders (`Δx = 0px`, `Δy = 0px`) and `36px` height; `:first-child` docks flush into the top-left corner (`height: 36px`, `border-left/top: 0`, `15px` flush top-left / `10px` concentric top-right, right-foot `10px × 10px` scoop only when active) alongside subsequent `36px` tabs (`16px - 6px = 10px` concentric top corners, both `10px × 10px` outward bottom scoops when active with a `1.3px` Skia anti-aliasing ramp (`transparent 9.6px → var(--ura-tab-active-bg, var(--ura-bg-canvas)) 10.9px`), `margin-bottom: -1px`). Pane shells and `.ura-strip-tab` set `background-clip: padding-box` (preventing fill bleed into 45° border pixels), `corner-shape: superellipse(1.35)` mirrored onto `:first-child`, and a `3%` `--ura-fg-primary` inset top specular hairline. |
| **Pill / Circle** | `9999px` | `rounded-pill` / `--ura-radius-pill` | Standalone actions (`Button` / `PillButton`), segmented tracks & sliding indicator, switch track/thumb, icon buttons, search pills, badges, close pills, scrollbars (`--ura-scrollbar-radius`) |
| **Checkbox Box** | `5px` | CSS `5px` (`.ura-check-input`) | `<Checkbox />` (`16×16px`) |

---

## 4. Component Specification & Dimensions

| Component | Height / Size | Padding | Radius | Surface / Visual Behavior |
| :--- | :--- | :--- | :--- | :--- |
| **`Button` (`md` default)** | `32px` (`xs` `24px`, `sm`/`compact` `28px`, `lg` `38px` — even integer heights) | `0 14px` (`xs` `0 10px`, `sm` `0 12px`, `lg` `0 16px`) | `9999px` (`rounded-pill`) | **Zero-shift compositor lock:** reserves `1px solid transparent` border at rest and pins a persistent `translate3d(0, 0, 0) scale(1); backface-visibility: hidden` plane so `:active` shrinks to `scale(0.95)` (`90ms --ura-ease-snap-in`) and rebounds via `--ura-spring-snappy` without GPU promote/demote snap (disabled under reduced motion). **Primary:** `bg-accent-solid`. **Secondary:** borderless elevated `bg-bg-elevated` + `shadow-floating`. **Destructive:** borderless soft tinted `bg-safety-error-bg` (`hover` → solid). **Ripple:** on by default (`ripple={false}` to opt out); **Shine:** opt-in |
| **`Button` (`iconOnly`)** | `24px` / `28px` / `32px` / `38px` square | `0` | `9999px` | Centered glyph + tooltip via `title` / `data-tooltip` |
| **`Select`** | `36px` (`compact` `28px`) | `0 12px` (`compact` `0 10px`) | `12px` (`rounded-control`) | Recessed `bg-bg-canvas` field + `border-border-subtle` + `180°` rotating chevron; opens `14px` flat frosted listbox with `8px` rows (`22ms` stagger cascade, right-aligned `detail`), registers with `modal-overlay-bridge`, and dismisses on outside pointerdown or `window` `blur` (e.g. clicking a live WebView2 pane) |
| **`Input`** | `36px` (`ura-input-field`) | `0 12px` | `12px` (`rounded-control`) | Recessed `bg-bg-canvas` field + `border-border-subtle`, focus border `--ura-accent-solid` + focus ring, invalid error shake (`320ms --ura-ease-expo-out`) |
| **`SegmentedControl`** | `32px` (`compact` `28px`) | `3px` (`compact` `2px`) | `9999px` | Equal-width grid pill track with borderless sliding spring pill indicator (`260ms --ura-ease-spring-soft`) gliding behind labels (`variant="neutral"` uses `bg-element-fill-selected` or elevated `bg-bg-elevated` in Light mode; `variant="accent"` uses `bg-accent-solid` + `text-accent-on-solid`). The track is a `<fieldset>`, so the pill and segments use explicit heights (`24px`, compact `22px`) rather than `height: 100%`, which collapses inside a fieldset |
| **`NumberStepper`** | `36px` (`ura-stepper-track`) | `2px` | `9999px` | Recessed `bg-bg-canvas` pill with `-` / `tabular-nums` value / `+` buttons, optional trailing `unit`, and circular reset button when `defaultValue` is supplied |
| **`Switch`** | `36 × 20px` (`ura-switch-track`) | `2px` | `9999px` | Borderless pill track (`bg-element-fill-selected` → `bg-accent-solid`), `16×16px` thumb with press squash (`19px` width) & `snappy` spring |
| **`ChoiceCardGrid`** card | fixed `--ura-choice-card-height` (`148px`), min width `--ura-choice-card-min` (`260px`) | `--ura-space-*` inner | `12px` (`--ura-radius-field`) | Hairline `--ura-border-subtle` card on element fill; hover fill; checked = `--ura-choice-card-ring` (`2px`) accent ring eased with `--ura-ease-spring-soft`; focus-visible solid ring; forced colours → solid outline; reduced motion → no transition. Footer row: one-line label + description left, small mono status chips (`--ura-font-code`, caption size, `4px` radius) right |
| **`ActionCardGrid`** card | `--ura-action-card-height` (`72px`); `density="tall"` uses `--ura-action-card-tall-height` (`120px`); min width `--ura-choice-card-min` | `--ura-space-3`; tall split cards `--ura-space-4` | `12px` | Stretched native open button covering the full split card surface, with independent top-right control (`z-index: 1`) and divided footer; never nest interactive controls. Provider cards and Built-in Catalog cards use locally bundled vendor SVGs rendered purely in their brand tint (no colored background box), monospace endpoint and metadata (`API`/`LOCAL`/`IAM` + status pills left, `N models` right), and a compact top-right `Enable` / `Disable` pill button (no Configure button). Disabled-provider surfaces are toned toward the canvas, not globally faded: Enable buttons and focus rings remain full-contrast and operable. Unavailable is a distinct record state. |
| **`StickySaveBar`** | content height | `8px 12px 8px 16px` | `9999px` | Sticky bottom frosted pill (`--ura-glass-floating-bg`, accent hairline border, amber indicator dot, `Unsaved changes` + `Discard` / `Save Changes` pills). Appears whenever a provider or endpoint form has staged edits, backed by the 3-action `<ModalHost />` leave gate (`Discard` / `Stay` / `Save & Continue`). |
| **`PropertyGroup inset`** | content height | `--ura-space-5`, field gaps `--ura-space-4` | `--ura-radius-group` | Heading inside the bordered `--ura-bg-surface` surface. Stacked labels above full-width controls; no row hairlines. Used by connection/authentication, routing, and model lists. Read-only Input fields retain normal contrast and text selection; disabled controls retain their unavailable styling. |
| **`RadioRowList`** row | content height; padding `--ura-space-2` / `--ura-space-3`; rows `--ura-space-2` apart; full width | `--ura-space-2` / `--ura-space-3` | `8px` | Hairline `--ura-border-subtle` on element fill, hover fill; label (body, `600`) with caption description and disabled reason below; native `16px` radio in an aligned trailing column (`--ura-accent-solid`); checked = hairline `--ura-accent-solid` inset edge; focus-visible = `--ura-focus-ring-width` solid `--ura-safety-focus-ring`; disabled = `--ura-fg-disabled` text, not choosable |
| **`ThemeSwatchPreview`** | `compact` content height (accent bar + row), `card` 5:2, `hero` 4:1 aspect | none | inherits container radius | Mini app mockup painted from `--sw-*` palette vars only; `null` palette = dashed `--ura-border-subtle` placeholder |
| **`Checkbox`** | `16 × 16px` (`ura-check-input`) | `0` | `5px` | Recessed `bg-bg-canvas` box + `border-border-strong` → `bg-accent-solid`, `12×12` checkmark stroke-draw (`200ms --ura-ease-expo-out`) |
| **Flat Glass Popover / Menu** | auto (max `360px`) | `6px` | `14px` | `--ura-glass-floating-bg`, `backdrop-filter: blur(24px) saturate(125%)`, flat `1px` `--ura-border-subtle` (`--ura-border-strong` when intersecting `<WebView2Surface />`), `box-shadow: none` by default (opt-in `shadow` prop), zero inset top bevel |
| **Tooltip & Toast** | auto (`max-width: 280px`, wraps via `overflow-wrap: anywhere`) | `6px 12px` / `8px 12px` | `8px` / `16px` | Flat frosted glass (`<Tooltip />` via `PopoverPortal` + `snappy` spring bloom, or `<GlobalGlassTooltip />` + shortcut pill) / stacked bottom-right toast cards (max `3`, hover-pause progress) |
| **Settings modal (`layout: 'split'`)** | `min(1440px, 100vw - 2 * --ura-modal-gutter)` x `min(940px, 100vh - 2 * --ura-modal-gutter)` (`--ura-modal-gutter: clamp(12px, 2vmin, 24px)`), centred; `clamp(220px, 19cqi, 256px)` sidebar, `56px` sidebar-title and page-header rows | Page header `56px` with no hairline at rest — a `16px` canvas-to-transparent soft scroll edge fades in (`--ura-motion-base`) only once the body is scrolled — and `48px` reserve for the floating close; group labels are sentence case in the UI face (`--ura-type-caption`, `--ura-label-weight`, `--ura-fg-muted`); body padding `--ura-space-5` / `--ura-space-6` | `8px` navigation rows; `9999px` search and nav-disclosure controls; property groups `14px` (`--ura-radius-group`) | Opaque `--ura-bg-surface` sidebar beside opaque `--ura-bg-canvas` page sheet split by one `--ura-border-subtle` hairline (zero scrim bleed-through in Light mode); "Settings" heads the sidebar and the page title (`--ura-type-title` `17px`) heads the page, sub-pages read "Section / Sub-page"; navigation and page body scroll independently; the frame never resizes between sections. Below a `640px` **container** width (`.ura-index`, not the viewport) the navigation collapses behind a disclosure button and the active page stays visible |

### Raw-Literal & Contrast Guardrails

- `packages/ui/test/no-raw-literals.test.ts` forbids raw `#hex`, `rgb(...)`, raw `px`/`rem` inside `.tsx` `style` objects, arbitrary Tailwind brackets (`[...]`), and unregistered utility classes. Fixed px component rules belong in `.ura-*` classes in [index.css](../packages/ui/src/styles/index.css).
- `@shadcn/lint` in [oxlint.config.ts](../oxlint.config.ts) enforces `shadcn/no-restyle` (`allow: ['layout']`), `shadcn/no-raw-colors`, `shadcn/no-arbitrary-values`, `shadcn/no-inline-styles`, and `shadcn/no-unknown-classes` on `packages/ui/src/features/**` and `packages/ui/src/dev/**`, paired with `shadcn-ui/cn` (`packages/ui/src/lib/cn.ts`) across primitives and [scripts/check-ui-tokens.ts](../scripts/check-ui-tokens.ts).
- `packages/ui/test/contrast.test.ts` verifies WCAG 2.1 AA contrast across Light, Dark, and High-Contrast themes, 1:1 `@theme inline` aliases, and `STRUCTURAL_TOKENS` parity with [theme-tokens.ts](../packages/shared/src/theme-tokens.ts).

---

## Motion

usagii runs a **hybrid** motion model: CSS owns simple state transitions and one-shot decorative keyframes;
`motion/mini` (via `packages/ui/src/primitives/motion/animate.ts`) drives interruptible motion that needs
imperative lifecycle, measurement, or coordination. Both use the same spring tokens.

| Kind of motion | Owner | How |
| :-- | :-- | :-- |
| Decorative one-shots (cascade, shimmer, aurora, sparkle) | CSS `@keyframes` | `styles/index.css`, easing `--ura-ease-expo-out` / `--ura-ease-spring-soft` / `--ura-ease-snap-in` |
| Origin bloom helper | `animateOriginBloom`, default motion of `<Presence />` | `M3 · Playful yui540 Pop` (`Expressive 1.25×`): opacity and uniform scale (`0.78` ↔ `1`) about the trigger centre clamped to the surface (`BLOOM_OPEN_DURATION_MS = 385ms` `[0.34, 1.32, 0.64, 1]` open, `BLOOM_CLOSE_DURATION_MS = 225ms` `[0.7, 0, 0.84, 0]` exit); retain the same inert, pointer-disabled root on exit so reversal does not remount it |
| Modal entry | `ModalShell` → `motionAnimate` | `soft` for scrim opacity and frame opacity/transform; current close has no visual exit tail after the native overlay hook releases |
| Docked panel open / close (left drawer, right split, split columns, bottom drawer) | `createPresence` presets | `pane` in both directions; `sizePresence` (width/height), `flexPresence` (flex/layout reveal), inert ghost on exit. Right split overlay mode uses `pane` opacity only |
| Tabs: add / close / reorder | `createFlipList` | `soft` FLIP transforms on `[data-flip-item]`; new items rise/scale and fade in, eligible exit ghosts shrink/fade in 160ms without taking layout space |
| `CollapsibleCard` expand / collapse | `styles/motion.css` | `.ura-accordion` goes from `0fr` to `1fr` on `data-open="true"` using `expand`; the closed body remains mounted and is inert and `aria-hidden` |
| Press feedback and disclosure chevrons | `styles/motion.css` | `.ura-pressable` scales to `0.97` when enabled and pressed; `.ura-chevron` rotates `180deg` when open; both use `snappy` |
| `DetentSlider` and switch feedback | `motionAnimate` | `snappy`; magnetic detent tug is immediate under the pointer, then position and width settle from the rendered values. The thumb is a flat pill: width and horizontal centre change, not height or scale |
| Scroll-linked effects | CSS | native `animation-timeline: scroll()` / `view()` (WebView2 is evergreen Chromium) — no JS |

### Spring presets (`primitives/motion/springs.ts`)

| Preset | visualDuration | bounce | Use |
| :-- | :-- | :-- | :-- |
| `snappy` | 220ms | 0.14 | Direct feedback: slider settlement, switches, `H1` hover / `C1` press, chevrons |
| `popover` | 300ms | 0.18 | Spring-driven popovers (origin bloom defaults to `BLOOM_OPEN_DURATION_MS = 385ms`, `BLOOM_CLOSE_DURATION_MS = 225ms`) |
| `soft` | 300ms | 0.08 | Routine state changes: FLIP tab entry/reorder, `G1` segmented pill, modal entry |
| `pane` | 380ms | 0 | Docked drawer/split pane travel (`P4 · yui540 Whip-Slide` `525ms [0.08, 0.96, 0.22, 1]` open / `325ms [0.83, 0, 0.17, 1]` close on `flexPresence`/`sizePresence`) |
| `expand` | 340ms | 0 | Inline accordions (`<Collapse />` uses `ACCORDION_OPEN_DURATION_MS = 480ms` open / `ACCORDION_CLOSE_DURATION_MS = 360ms` close, `cubic-bezier(0.16, 1, 0.3, 1)`) |
| `exit` | 240ms | 0 | Compatibility exit spring for legacy `<Collapse />` / exit transitions |

usagii pairs a **serious, work-ready visual aesthetic** with **expressive `yui540`-inspired velocity curves**: popovers and direct-manipulation controls feel crisp and responsive with subtle tactile overshoot, while inline thought and tool accordions glide smoothly at a slower, readable pace (`480ms` open / `360ms` close).
`installSpringTokens()` publishes each preset's normalized curve and playback duration at boot so CSS can use
the same timing as JS:
`transition: transform var(--ura-spring-snappy-duration) var(--ura-spring-snappy);`

### Chat Surface & Thought Trail Invariants

- **Lightbulb Orbital Spinner:** Active thinking wraps `<Lightbulb />` inside `<OrbitalIconSpinner />` (`24×24px` dual-arc whip-eased gold orbit); never render a separate yellow circle beside the icon.
- **Thought Trail, Tool Rows & Auto-Collapse:** `parseThoughtSegments` heals broken mid-sentence wraps, `groupThoughtChapters` structures long trails into scannable chapters with zero repeating per-paragraph icons (`Brain`/`Sparkles`), and trails over 4 segments cap height with a `Show full reasoning` toggle. Tool call rows lead with a quiet kind prefix (`Shell:`, `Read:`, `Edit:`, `Search:`, `Tool:`), fade long text at the right edge with a CSS mask instead of hard truncation, show quiet borderless inline `exit` chips (no noisy horizontal duration bars), and both thinking disclosures and tool-call cards open live while active and **auto-collapse** immediately once that thought or tool burst finishes.
- **Turn Footer, Jump Scroll & Composer:** Turn footer actions (including Retry and Rewind) are uniform `24×24px` icon-only ghost buttons (`ura-chat-icon-action`) grouped together inside `.ura-chat-hover-actions` on the right; never render oversized bordered text pills or strand Retry outside the hover group. Clicking `Jump to new output` uses an interruptible `360ms` expo-out smooth scroll. Model selection automatically persists as the default for new sessions (zero extra footer toggle button).
- **Side Nav Header & Rows:** At most 2 direct buttons in the top header (`Add Project/Worktree`, `New Thread`); collapsing the sidebar is the AppShell titlebar toggle (`aria-pressed`), never a sidebar-owned button. Search + Filter/Sort `<GlassPopover />` in the search pill row, and clean thread rows without git diff stat badges squeezing titles. Thread rows are `<li class="ura-thread-row">` items in `<ul class="ura-thread-list">`, each holding two sibling buttons (the open-thread button with `aria-current` on the open thread, and the `•••` menu button); never wrap interactive controls in `role="option"`.

### Rules

1. Only `primitives/motion/*` imports `motion`. Features consume the primitives.
2. Prefer `transform` / `opacity`. Keep glass material static: do not animate `backdrop-filter`,
   and put glass behind an animated accordion on a separate static layer. JS that changes workspace
   bounds uses `layout: true` so native WebView2 bounds listeners can track it.
3. Pick the lifetime that matches the surface: retained `<Presence />` makes the exiting root inert and
   pointer-transparent until its handle finishes; `createPresence` unmounts content and animates a ghost.
   Fixed portal wrappers do not capture pointers; opt interactive surfaces back in, not exit visuals.
4. Reduced motion and `data-instant-motion="true"` settle JS motion at 0ms, without a fallback fade.
   JS also settles without WAAPI; the resolved `data-reduced-motion` flag takes precedence over the OS
   query in JS. `styles/motion.css` zeroes CSS animation/transition durations and delays under either
   root flag or `prefers-reduced-motion: reduce`.
5. Don't stack a CSS `transition` on a property that a motion primitive animates.
6. Docked panel motion currently slides toward or away from its dock edge (right, bottom, or left)
   with full-size content pinned to the moving edge (`slideAnchor`).
7. A pane that covers edge content when open (right split over the context panel) slides *over* it first
   and only then pushes the chat; the covered content mounts before it is revealed and unmounts only once
   fully covered.
8. Expanding a split *focuses* it, as a push: the split shoves Main Chat at full width into the left
   drawer's space first, then narrows Main Chat to `--ura-chat-compact-width` (360px). Main Chat never
   disappears (`WorkspaceShell` `splitFocused`, one spring on `--ura-shell-push`). Closing the split ends focus.
9. While a pane is pinned mid-animation, its neighbour is pinned to exactly the remainder (`pinRemainder`) so the
   row is always full; never rely on `flex-grow` sums mid-animation (a sum < 1 leaves part of the row empty).
10. Verify motion by recording frames (dev `?motionScale=40`) and checking every frame, not just end states.
11. Motion must survive spam. Overlapping animations share element styles through `leaseStyles` (originals
    restored by the last owner); ghost presence pairs enter/exit holds and reads exits from the last
    *painted* size (`PresenceExitContext.rect`), not a re-measurement. Retained presence checks a generation
    before unmounting so an interrupted exit cannot remove a reopened surface.
12. Native WebView2 coordination stays in the hosts and bridge: bounds changes use the layout-motion hooks,
    while modal coverage and popover cutouts are separate from the visual animation. Do not infer native
    coverage or a hit target from a surface's opacity.

---

## Terminal

- The terminal lives in `<BottomDrawerHost />` as one `terminal` pane. Its header is the shared
  `<PaneTabBar />`; terminal actions (`<SplitMenuButton />` New terminal + shell chevron, key-row toggle,
  clear, kill) render in the trailing slot through `headerActions`. The feature draws no header of its own.
- Sessions are listed VS Code-style in a `<VerticalTabList />` docked right through `<PaneAside />`, shown only
  at 2+ sessions. Rows are `8px` list rows; the close button replaces the icon on hover/focus.
- Screen colors come from `--ura-term-*` tokens and update live on theme change. `--ura-term-bg` follows
  `--ura-bg-surface`, the drawer's own tone, so header, key row, session list and screen read as one docked
  panel under the chat canvas. 16 ANSI colors per light / dark / hc mode; `minimumContrastRatio: 4.5` keeps
  shell colors legible. Font: `--ura-font-code` at `--ura-type-code`, line height 1.25, bold 600.
- Caret: a 2px bar in the brand accent (`--ura-accent-solid` in dark; `--ura-safety-focus-ring` in light for
  ≥3:1 on the beige surface); unfocused it becomes a hollow block. xterm's scrollbar is themed
  (`--ura-term-scrollbar*`, pill slider) and selection stays visible, quieter, when unfocused.
- The first text column lines up with the drawer tab's icon (16px inline start).
- The key row is hidden by default and toggled from the header. When mounted in `<BottomDrawerHost />` via `floatingAccessory`, it floats in a translucent glass pill bar above the drawer's top-right edge (`.ura-bottom-drawer-floating`); keys sit in role groups (Esc/Tab, Ctrl/Alt, arrows in ←↑↓→ order, Ctrl+C), each a quiet segmented rail (`.ura-key-group`) of transparent `9999px` pills in the UI font; armed modifiers use `--ura-accent-subtle` / `--ura-accent-fg`.
- A single-session terminal can also be opened in `<RightSplitHost />` (`singleSession`), defaulting to the user's default shell profile with no vertical session tab aside.
- `<SplitMenuButton />` halves share one pill on hover and are divided by a hairline. Kill turns
  `--ura-safety-error-fg` on hover. Sessions with the same shell are numbered ("Windows PowerShell 2").
- A shell that ends (`exit`) closes its tab; the last one folds the drawer away. A shell that fails within
  1.5s keeps its tab and prints the exit code.
