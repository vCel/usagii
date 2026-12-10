# UI & Systems Architecture Rules (Non-Negotiable)

1. **Primitive-First, Feature-Second (Zero One-Off Containers):**
   - Never build feature-locked layout containers (e.g., `BrowserRightPanel`, `TerminalBottomDrawer`, `CustomModalOverlay`).
   - Always build or extend generic layout hosts in `packages/ui/src/primitives/*` (`WorkspaceShell`, `RightSplitHost`, `BottomDrawerHost`, `PaneTabBar`, `ActivityRail`, `SecondaryDrawerHost`, `ModalHost`, `GlassPopover`, `InlineBlockHost`) and register domain views in `packages/ui/src/registries/*`.
   - Domain modules (`packages/ui/src/features/*`) are strictly consumers mounted inside registry slots.

2. **Strict Import & Layer Boundaries:**
   - `packages/ui/src/primitives/*`: **ZERO imports** from `features/*`, `adapters/*`, or domain schemas (`BrowserState`, `GitDiff`, `SubagentStep`). Only primitives may define viewport widths, resize dividers, `backdrop-filter` glass surfaces, fixed backdrops, or custom scrollbars.
   - `packages/ui/src/features/*`: May **NEVER** render raw `position: fixed; inset: 0` overlays, custom modal backdrops, resize handles, or feature-owned tab strips.
   - `packages/shared/src/*`: Single source of truth for Zod schemas, discriminated unions (`AgentEvent`), `MOD_API_VERSION = 1`, and disjoint auth routes (`OfficialBinaryRoute` vs. `DirectApiKeyRoute`).

3. **Workspace & Surface Invariants:**
   - **3-Pane Workspace Cap (`MAX_RIGHT_PANES = 2`):** `<RightSplitHost />` manages up to `2` concurrent right panes (`1 Main Chat + up to 2 Right Panes = 3 Total Panes max`), each with horizontal drag-resize handles and auto-collapse when its last tab closes.
   - **Shared `<PaneTabBar />` + `+` Registry Menu:** Both `<RightSplitHost />` and `<BottomDrawerHost />` must share `<PaneTabBar />`. Clicking `+` triggers an origin-blooming `<GlassPopover />` menu driven by the host's registry (spawning directly if only 1 entry is registered, and auto-disabling `Split Right ◫` at 2 right panes).
   - **Bottom Drawer Containment:** `<BottomDrawerHost />` docks strictly inside the Main Chat column (`min-h: 140px`, `max-h: 65%`, `Ctrl+\``) and never spans underneath Right Split Panes.
   - **WebView2 Modal Coordination:** Opening any modal via `<ModalHost />` automatically signals `setModalOverlayActive(true)` so native `WebView2` browser panes never clip over open modals: a bridge-handled pane parks its native view off-screen and streams a live screencast onto a canvas under the backdrop; otherwise it falls back to a one-shot snapshot and hides. Popovers instead cut `SetWindowRgn` holes in the native view.
   - **Surface & Scroll Grammar (`docs/DESIGN_SYSTEM.md`):** Recessed outer shell (`--bg-shell`, `56px` rail) framing elevated flat canvas (`--bg-canvas`, `16px` radius, `1px` border — zero radial gradients); `9999px` pill standalone controls vs. `8px` stacked list rows; `.smart-scroll` hidden when cursor is outside or at `scrollTop === 0` / bottom.
   - **Expressive Motion & Chat Surface Invariants (`docs/DESIGN_SYSTEM.md`):** Serious, work-ready visual surfaces paired with expressive `yui540`-inspired velocity curves: popovers pop with a playful overshoot (`BLOOM_OPEN_DURATION_MS = 385ms` open / `BLOOM_CLOSE_DURATION_MS = 225ms` close, from `scale(0.78)`) while thought & tool accordions glide slower (`ACCORDION_OPEN_DURATION_MS = 480ms` open / `ACCORDION_CLOSE_DURATION_MS = 360ms` close, `cubic-bezier(0.16, 1, 0.3, 1)`). Thinking indicators wrap `<Lightbulb />` in `<OrbitalIconSpinner />` (no yellow circle), thought trails group into semantic chapters with fragment healing and zero repeating paragraph icons, and both thoughts and tool calls open live and auto-collapse on completion. Turn footer actions (including Retry) are `24×24px` icon-only ghost buttons; selecting a model auto-persists as the new-session default (no extra footer toggle); and the Side Nav top bar stays calm (`<=2` buttons: Add Project/Worktree and New Thread; collapse is the AppShell titlebar toggle; Filter & Sort unified in `<GlassPopover />`).

4. **Spec-Before-Code Gate (Mandatory Before Multi-File Edits):**
   - Before writing `.tsx` or multi-file engine code, output a concise 4-point design check and wait for approval:
     1. Which primitive(s) and registry(ies) are being reused or newly created.
     2. What at least 2–3 current or future features will share this abstraction.
     3. Confirmation of zero `features/*` imports inside `primitives/*` and zero layout chrome inside `features/*`.
     4. Exact CSS variables, radii (`9999px` vs `8px`), and easing curves (`--ease-expo-out`, `--ease-spring-soft`) from `docs/DESIGN_SYSTEM.md`.

5. **Living Primitive & Core Element Documentation Gate (Definition of Done):**
   - A task touching `packages/ui/src/primitives/*`, `packages/ui/src/registries/*`, `packages/engine/src/*`, or `packages/shared/src/*` is **NOT complete** until:
     1. Every new or updated primitive, registry, protocol contract, or core engine service is documented in `docs/PRIMITIVES.md` (with exact path, layer, invariants, public contract, and consumers).
     2. Every exported primitive component, registry, and core engine service includes a top-level TSDoc block with `@primitive`, `@invariants`, and `@consumers`.

6. **Explicit UI Consent & Impeccable-First Mocking Gate:**
   - Never add, remove, or change user-facing UI controls, layout chrome, or interaction flows without explicit user permission.
   - Always produce an interactive Impeccable mockup for any UI redesign before implementing production code.

7. **Fast Verification Loop (Agents & Humans):**
   - **While editing**, run only what covers your change:
     - one test file: `bun test ./path/to/file.test.ts` (the leading `./` makes it a path, not a name filter);
     - tests affected by your uncommitted changes: `bun run test:changed` (core + UI) and `bun run test:integration:changed` (integration suite; `test:changed` skips `*.integration.test.ts`, so an edit to an integration test only runs through this one);
     - `test:changed` follows imports, so a CSS-only edit (e.g. `packages/ui/src/styles/index.css`) does not select `composer-responsive.test.tsx` or `ui-primitive-alignment.test.tsx`, which read the stylesheet as text. Run those two by path, or rely on `bun run verify`;
     - lint/format the files you touched: `bunx biome check --write <files>`;
     - typecheck: `bunx tsc -b` (incremental through `composite` build info).
   - Never run bare `bun test` or `bun x biome`. Use the scripts or the forms above. `bun run test` is the default suite, ~100 s: `test:core` (engine, shared, tests, scripts; `--parallel=6 --no-isolate`, shared globals) and then `test:ui` (`packages/ui`; `--parallel=6 --isolate`). UI files stay isolated because they share one happy-dom `document`, so a UI test that fails midway or appends to `<body>` leaves DOM that breaks unrelated files on the same worker (observed: one failing test cascaded into 20 `thinking-block` failures). Never put UI tests behind `--no-isolate`.
   - **Integration tests** are files that start real processes (`git.exe`, `wsl.exe`, ConPTY, compiled exes, engine child processes) or take >2s. Name them `*.integration.test.ts`. The default suite ignores them (`bunfig.toml` `pathIgnorePatterns`). They run serially, one fresh global per file, through `bun run test:integration` (`bunfig.integration.toml`, `--isolate`), because they fail under `--parallel` (timeouts, SQLite and temp-dir contention). A test that replaces modules process-wide with `mock.module` (today only `fake-adapter`) also belongs there, never in the shared-global default suite. Run one directly with `bun test --config=./bunfig.integration.toml --isolate ./path/to/file.integration.test.ts`.
   - Do not enable `concurrentTestGlob`: running tests inside one file concurrently breaks the shared-fixture suites.
   - **Final gate only:** `bun run verify` (UI token + motion boundary checks, oxlint, biome, `tsc -b`, then `bun run test:all`, which runs the default and integration suites and reports a failure from either, so one cannot hide the other). `bun run verify:changed` is the quick pre-commit pass: `biome check --write` on only the files changed since `HEAD` (staged, unstaged, untracked), then `test:changed` and `test:integration:changed`.

8. **Git Branching, Versioning & Release Policy:**
   - **Flow:** topic branch -> `dev` -> `main`. Never commit or push directly to `main` or `dev`.
   - **Topic branches** are cut from `dev` and named `feat/<slug>`, `bug/<slug>`, `fix/<slug>`, `chore/<slug>`, `refactor/<slug>`, `docs/<slug>` or `test/<slug>`. Open the PR against `dev`: `gh pr create --base dev`. CI (`.github/workflows/ci.yml`) rejects any other branch name for a PR into `dev`.
   - **`main`** only accepts the `dev` -> `main` promotion PR. `branch-gate` fails every other PR into `main`, and also fails a promotion whose version is not higher than the latest `v*` tag.
   - **Versions** live in seven places (root and `packages/{shared,engine,ui}` `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`). Never edit one in isolation. On a `chore/release-vX.Y.Z` branch cut from `dev`, run `bun run version:bump <patch|minor|major|x.y.z>`, commit all seven files, and PR into `dev`. `bun run version:check` verifies they agree.
   - **Releasing:** after the promotion PR merges to `main`, tag that commit `vX.Y.Z` and push the tag. `.github/workflows/release.yml` re-checks `version:check -- --tag`, builds the engine sidecar and the NSIS installer, writes `SHA256SUMS.txt`, and creates or updates the GitHub Release. A `-` in the tag (for example `v1.0.0-rc.1`) publishes a pre-release.
   - **CI scope:** PRs run the fast subset (`bun run verify:ci`: token and motion checks, oxlint, Biome, `tsc -b`, core + UI suites) and `cargo test` only when `src-tauri/**` or a `Cargo.lock` changed. The integration suite (`bun run test:integration`) runs on `dev` -> `main` PRs and pushes to `main`. PRs never build the engine or the installer. `bun run verify` stays the full local final gate.

9. **Solid 2.0 Rules (`packages/ui` — Never Revert to Solid 1.9):**
   - **Imports:** Always import DOM/JSX helpers and `JSX` types (`render`, `Portal`, `Dynamic`, `isServer`, `type JSX`) from `@solidjs/web` — never `solid-js/web`. Import stores and `reconcile` from `solid-js` — never `solid-js/store`.
   - **Reactivity & Effects:** Never use `batch()`, `on()`, `produce()`, `onMount()`, `splitProps()`, `mergeProps()`, or `createComputed()`. Solid 2.0 batches microtasks automatically; use split `createEffect(compute, apply)` / `createRenderEffect(compute, apply)` (or `createTrackedEffect(fn)` for single-phase tracking), `omit()` / `merge()`, direct mutable store draft setters, and `reconcile(value, key?)` (which mutates in place and returns `void`).
   - **Dev-Mode Effect Rules (production builds hide these; Solid's dev build throws):** Return teardown functions from `createEffect` apply / `createTrackedEffect` callbacks — never call `onCleanup()` inside them, and never create effects or `onCleanup` inside `ref` callbacks (store the element in a signal; run the effect in the factory/component body). Never `flush()` or write a changed signal inside `createTrackedEffect` or component/memo bodies — do side-effecting writes and registrations in split `createEffect(compute, apply)` apply callbacks.
   - **Control Flow & Context:** Use `<Context value={...}>` (not `<Context.Provider>`), `<For keyed={false}>` (not `<Index>`), `<Loading>` (not `<Suspense>`), and `<Errored>` (not `<ErrorBoundary>`). Any optional `createContext` MUST pass `null` as its default value (`createContext<T | null>(null)`), because `undefined` defaults throw `ContextNotFoundError` in Solid 2.0.
   - **JSX & Kobalte:** Never use `classList` on native HTML elements — use `cn()` with `class`. Use lowercase HTML attributes (`tabindex`, `readonly`, `inputmode`, `maxlength`, `novalidate`, `datetime`), string-literal ARIA booleans (`'true' | 'false' | undefined`), and `@kobalte/core/*` v2 subpath imports strictly inside `packages/ui/src/primitives/**` (never inside `features/**`).
   - **Tests:** In UI unit tests, call `flush()` from `solid-js` after direct signal writes before asserting synchronously on DOM updates (`fireEvent` in `packages/ui/test/setup-dom.ts` flushes automatically).