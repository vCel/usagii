# Contributing to Usagii

Thank you for your interest in contributing to Usagii! This guide outlines our development workflow, architectural boundaries, and verification checks so your pull requests land smoothly.

---

## Development Setup

### Prerequisites

- **Windows 10 or Windows 11 (x64)** with Microsoft Edge WebView2 Runtime
- **Bun `1.4+`**
- **Rust `1.90+`** with MSVC C++ Build Tools (required for `src-tauri`)

### Getting Started

```powershell
# Fork and clone the repository, then install dependencies
bun install

# Run the desktop application in development mode (uses your default profile on Vite :1420)
bun run tauri dev

# Or run an isolated dev instance (for git worktrees or running alongside an active Usagii session)
bun run tauri:dev:isolated
```

Use `bun run tauri:dev:isolated` whenever you are developing in a separate git worktree or already have Usagii open. It auto-picks a free Vite port (starting at `1421`), builds the engine sidecar if missing, scopes the Tauri identifier (`app.usagii.desktop.dev.<name>`) and engine pipe/mutex (`USAGII_DEV_INSTANCE`), and writes to an isolated SQLite DB (`%LOCALAPPDATA%\Usagii\dev-instances\<name>\profile.db`) so your main session and data stay untouched. Optional flags: `-- --name <slug> --port <n> --profile-db <path>`.

For more details on running the UI governance server, building the sidecar engine, and WSL2 setup, see [`docs/GETTING_STARTED.md`](docs/GETTING_STARTED.md).

---

## Verification Before Opening a PR

Run the full verification pipeline before pushing:

```powershell
bun run verify
```

`bun run verify` executes:

1. **`bun run check:ui-tokens`** — Verifies UI token usage (`scripts/check-ui-tokens.ts`) and motion boundary rules (`scripts/check-motion-boundaries.ts`).
2. **`oxlint --type-aware`** — Type-aware linting including `@shadcn/lint` rules on `packages/ui/src/features/**`.
3. **`biome check .`** — Formatting and lint rules across TypeScript, JSON, and CSS.
4. **`tsc -b`** — Strict TypeScript project-reference compilation.
5. **`bun test`** — Unit, protocol, contrast, and architecture tests (enforcing the coverage threshold in `bunfig.toml`).

If you also modify Rust code under `src-tauri/`, run:

```powershell
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml
```

---

## Architectural Guardrails

Usagii enforces several strict invariants in CI and tests. Please review them before making structural changes:

### 1. Primitive-First UI & Import Boundaries

- **Never build one-off layout containers** inside `packages/ui/src/features/*`. Layout hosts (`WorkspaceShell`, `RightSplitHost`, `BottomDrawerHost`, `PaneTabBar`, `ActivityRail`, `SecondaryDrawerHost`, `ModalHost`, `GlassPopover`, `InlineBlockHost`) live in `packages/ui/src/primitives/*`, and domain views register via `packages/ui/src/registries/*`.
- **`packages/ui/src/primitives/*`** must have **zero imports** from `features/*`, `adapters/*`, or domain-specific schemas.
- **`packages/ui/src/features/*`** must never render raw `position: fixed; inset: 0` overlays, custom modal backdrops, resize handles, or feature-owned tab strips. Always use `<ModalHost />`, `<GlassPopover />`, and shared host primitives so native WebView2 panes coordinate properly.

### 2. Design Tokens, Contrast & Motion

- Never hardcode raw `#hex`, `rgb(...)`, or arbitrary Tailwind values (`[...]`) in `.tsx` files. Use semantic `--ura-*` CSS custom properties and Tailwind tokens documented in [`docs/DESIGN_SYSTEM.md`](docs/DESIGN_SYSTEM.md).
- Keep WCAG 2.1 AA contrast intact across Light, Dark, and High-Contrast themes (`packages/ui/test/contrast.test.ts`).
- Only `packages/ui/src/primitives/motion/*` may import `motion`.

### 3. Locked Auth & Security Boundary

- **Never harvest, scrape, store, or proxy vendor subscription OAuth tokens.** Consumer subscriptions must only run through official installed vendor CLI binaries (`OfficialBinaryRoute`).
- Never send secret values (API keys, tokens, credentials) over standard IPC frames, SQLite event journals, or logs. Direct API keys enter via the native Win32 credential prompt and are stored in the OS keychain (`DirectApiKeyRoute`).
- Keep `packages/shared/fixtures/protocol-v1.json`, `packages/shared/src/`, and `src-tauri/src/protocol.rs` in strict 3-way parity when changing IPC frames.

### 4. Living Documentation Gates

- **Repository map:** If you add, rename, or remove a top-level folder or workspace package, update [`ARCHITECTURE.md`](ARCHITECTURE.md). (`tests/architecture.test.ts` fails if they drift.)
- **Primitives & core services:** Any change to `packages/ui/src/primitives/*`, `packages/ui/src/registries/*`, `packages/engine/src/*`, or `packages/shared/src/*` must update [`docs/PRIMITIVES.md`](docs/PRIMITIVES.md) and include a top-level TSDoc block with `@primitive`, `@invariants`, and `@consumers` on exported primitives and core services.
- **Provider/harness icons:** Icon catalogs derive from `packages/ui/src/assets/provider-icons/manifest.ts`. If you update icons, regenerate `PROVENANCE.md` with `bun scripts/gen-icon-provenance.ts` and ensure `test/provider-icon-manifest.test.ts` passes.

---

## Pull Request Process

1. **Keep PRs focused.** One feature, fix, or refactor per pull request. For large changes or UI redesigns, open an issue first to discuss the approach.
2. **Write tests.** Add or update unit/integration tests for new behavior and regression tests for bug fixes.
3. **Check localization.** User-facing UI strings should be added across all four locales (`en`, `ja`, `zh-Hans`, `zh-Hant`) in `packages/ui/src/i18n/`.
4. **Clean commit messages.** Conventional prefixes (`feat(ui): ...`, `fix(engine): ...`, `docs: ...`, `chore: ...`) are encouraged.
5. **Do not commit local-only files.** Local workspace state, secrets, and `conductor/` scratch docs are gitignored and must not be committed.

---

## Licensing of Contributions

By submitting a contribution to Usagii, you agree that your contribution will be licensed under the repository's [MIT License](LICENSE), and that you have the right to grant that license. If your contribution incorporates third-party MIT-compatible code or assets, add the required attribution to [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
