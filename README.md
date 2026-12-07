<div align="center">
  <img src="src-tauri/icons/icon.svg" width="96" height="96" alt="Usagii logo" />
  <h1>Usagii</h1>
  <p><strong>One durable workspace for every coding agent CLI — built Windows-first with Tauri 2, SolidJS, and Bun.</strong></p>
  <p>Switch harnesses mid-task without losing context, keep vendor auth strictly inside official binaries, and work beside real native WebView2 browser panes, worktrees, and terminals.</p>
</div>

---

> **Status:** Pre-1.0 active development (Windows 10/11 + WSL2). Signed public releases are planned once M1–M10 reliability gates complete.

## Why Usagii? (What Most Agent IDEs Don't Do)

Most AI coding tools force an uncomfortable trade-off: stay trapped inside one vendor's CLI/IDE, or use a generic chat wrapper that loses tool depth, breaks prompt caches, or scrapes your OAuth tokens. **Usagii is built specifically around the hard engineering problems other wrappers skip:**

### 1. Switch *Vendor CLIs* Mid-Thread Without Starting Over
Hit a rate limit on Claude Code, want Codex to review a diff, or want Gemini CLI / a local model to finish a refactor? Most tools make you open a new session and re-explain everything.
- Usagii journals every turn, tool call, approval, and diff into a single canonical local SQLite event log.
- Switching harnesses mid-thread compiles a budget-aware **Lean Switch** handoff (with a budget-independent prefix hash to keep prompt caches warm) — or **Full Replay** when you need the full record.

### 2. Zero OAuth Scraping, Zero Keys in SQLite
Many multi-agent clients scrape browser cookies, reverse-engineer subscription tokens, or dump API keys into plaintext config files.
- **Locked Auth Boundary (`OfficialBinaryRoute` vs. `DirectApiKeyRoute`):** Consumer subscriptions stay **100% inside the official vendor CLI binary** you installed. Usagii spawns the binary directly and blocks secret-like environment variables in harness `envAllowlist` rules.
- **Native Win32 Key Handling:** Direct API keys are collected via Windows' native masked `CredUIPromptForWindowsCredentialsW` dialog, transferred over a **one-shot zeroized binary private pipe**, and stored in **Windows Credential Manager**. Secrets never touch SQLite, standard IPC frames, or logs.

### 3. Prompt-Cache Governance Built Into the Engine
Blindly trimming or mutating chat history mid-session silently invalidates server-side prompt caches and multiplies token cost.
- Usagii tracks conservative per-provider **Cache Policies** (Anthropic `4m 15s` / `55m`, OpenAI `25m` / `11h`, Gemini `45m`, DeepSeek `12h`, OpenRouter `8m` sticky routing, local `0ms`) and defers mid-window pruning on cache-sensitive models.
- Tool outputs over `16 KiB` are persisted as content-addressed disk blobs — viewable on demand in the timeline, but excluded from token and handoff accounting.

### 4. Real Native WebView2 Browser Panes (Without the Native-Overlay Clipping Bug)
Embedded `<iframe>` previews break on `X-Frame-Options`, CSP, and auth cookies; raw native webviews notoriously clip over app modals and dropdowns.
- Usagii embeds real isolated **WebView2** browser panes directly inside the split workspace.
- When a modal opens, native panes park off-screen and stream a **live screencast onto a canvas under the modal backdrop**; when a frosted popover or dropdown opens over a browser pane, Usagii cuts **`SetWindowRgn` holes** into the native view so overlays stay crisp and clickable.
- Need agent-driven browser testing? Opt into JIT-installed `playwright-core` automation in Settings.

### 5. Cross-Harness Subagents + Zero-Lock-In Repo Agent Import
Don't maintain five different agent definition formats across tools.
- Import existing repo agents directly from **`.usagii/agents`**, **`.claude/agents`**, **`.opencode/agent`**, **`.gemini/agents`**, and **`.cursor/agents`** with conflict previews.
- Pin each subagent role (`explore`, `verify`, `implement`, `review`) to a different harness or model, configure up to 4 ordered **fallback models**, attach **lifecycle hooks** (`onBeforeToolCall`, `onFileMutated`, `onTurnCompleted` with `block`, `auto-fix`, or `command`), and invoke inline with `/spawn:<role>`.

### 6. Built Windows-First (With Real WSL2 Parity)
Instead of being a macOS Electron app bolted onto Windows as an afterthought, Usagii is engineered directly for Windows 10/11 + WSL2:
- **Tauri 2 + SolidJS + Bun sidecar** — fast startup and low memory footprint, no Electron tax.
- **Native Windows + WSL2 CLI discovery** — run Linux-installed CLIs inside WSL2 right beside Windows worktrees, Win32 job objects, named pipes, and multi-shell PTYs (`pwsh`, `powershell`, `cmd`, `gitbash`, `wsl`, `zsh`, `bash`, `fish`).

### 7. Mid-Stream Steering, Code Checkpoint Rewind & Single-Model GenUI
- **Steer or Queue mid-turn:** Send follow-ups (`queue`) or mid-flight course corrections (`steer`) while an agent is streaming without killing the turn.
- **Code Checkpoints (`/rewind`):** Pre-edit file snapshots let you roll worktree files back to any prior turn safely (worktree-relative path checks enforced in both TypeScript and Rust).
- **Single-Model Generative UI:** Streams interactive `Diagram`, `Table`, `Choice`, `Form`, `Tabs`, and `KeyValueCard` blocks via RFC 6902 patches, automatically adapting to model capability tiers (`frontier-spec`, `guided-tools`, `markdown-only`).
- **VS Code Theme Import + Automated WCAG AA Contrast:** Import any VS Code JSONC theme while Usagii keeps safety/error/focus tokens locked and verified against WCAG 2.1 AA contrast tests, alongside 4-locale UI & CJK-aware FTS5 search (`en`, `ja`, `zh-Hans`, `zh-Hant`).

---

## Supported Harnesses & Providers

Usagii includes built-in ACP/RPC manifests for official CLIs — **Claude Code**, **OpenAI Codex**, **Gemini CLI**, **OpenCode**, **Google Antigravity**, **GitHub Copilot CLI**, **Cursor Agent**, **Pi / oh-my-pi**, **Nous Hermes**, **xAI Grok Build**, **Kimi Code**, **Qwen Code**, **CommandCode**, **Block Goose**, and **Aider** — plus **custom ACP binaries** (`custom:<id>`).

Bind built-in API providers, **custom OpenAI/Anthropic-compatible endpoints**, or local servers (**Ollama**, **LM Studio**) across multiple installed harnesses from one settings screen. See [`docs/HARNESSES_AND_PROVIDERS.md`](docs/HARNESSES_AND_PROVIDERS.md).

---

## Architecture Overview

| Layer | Location | Stack | Responsibility |
| :--- | :--- | :--- | :--- |
| **Desktop Host** | [`src-tauri/`](src-tauri/) | Rust (`1.90+`), Tauri 2, WebView2, Win32 | Frameless window, Win32 CredUI + OS keychain, WebView2 screencast/`SetWindowRgn` overlay coordination, sidecar supervisor, Rust IPC validation |
| **Local Engine** | [`packages/engine/`](packages/engine/) | Bun, TypeScript, SQLite (FTS5), Zod | Canonical event journal, ACP/provider adapters, Lean Switch handoff compiler, subagent orchestrator, Git/PTY/WSL2 services, GenUI engine, named-pipe server |
| **Shared Contracts** | [`packages/shared/`](packages/shared/) | TypeScript, Zod v4 | Versioned IPC protocol (`protocol-v1.json` 3-way verified with Rust), auth route unions, harness manifests, cache policies, theme & contrast tokens |
| **Workspace UI** | [`packages/ui/`](packages/ui/) | SolidJS, Tailwind CSS v4, Vite, xterm.js, Motion | Primitive-first 3-pane workspace shell, virtualized chat timeline, composer, split panes, Settings, 4-locale i18n |

See [`ARCHITECTURE.md`](ARCHITECTURE.md) for the repository map and [`docs/PRIMITIVES.md`](docs/PRIMITIVES.md) for primitive and protocol contracts.

---

## Getting Started

### Prerequisites

- **OS:** Windows 10 or Windows 11 (x64) with Microsoft Edge WebView2 Runtime
- **Bun:** `1.4+` ([bun.sh](https://bun.sh/))
- **Rust:** `1.90+` with MSVC C++ Build Tools ([rustup.rs](https://rustup.rs/))
- **Optional:** WSL2 (for Linux-installed coding agent CLIs)

### Install & Run

```powershell
bun install
bun run tauri dev
```

### Common Scripts

| Command | Description |
| :--- | :--- |
| `bun run tauri dev` | Launch the Tauri desktop app in dev mode (Vite UI on `:1420` + Rust host + Bun engine, using your default profile) |
| `bun run tauri:dev:isolated` | Launch an isolated dev instance for a worktree or side-by-side testing (auto free Vite port, separate Tauri ID/WebView2 profile, separate engine pipe/mutex, and separate SQLite DB) |
| `bun run dev` | Run the local UI Token & Primitive Governance dashboard (`http://localhost:3000`) |
| `bun run verify` | Run all checks: UI token/motion guards, `oxlint --type-aware`, `biome check .`, `tsc -b`, `bun test` |
| `bun test` | Run unit, protocol, contrast, and architecture tests |
| `bun run build` | Check UI tokens, typecheck, and build `@usagii/ui` |
| `bun run build:engine` | Compile `@usagii/engine` into the Tauri sidecar binary |
| `bun run tauri build` | Build the Windows NSIS installer |

### `tauri dev` vs. `tauri:dev:isolated` (Worktree / Side-by-Side Dev)

| | `bun run tauri dev` | `bun run tauri:dev:isolated` |
| :--- | :--- | :--- |
| **Use when** | Running a single primary dev session | Testing a branch/worktree alongside an already-running Usagii session |
| **Vite dev port** | Fixed `1420` | Auto-picks a free port starting at `1421` (or `--port <n>`) |
| **Single-instance & WebView2** | Default `app.usagii.desktop` | Scoped `app.usagii.desktop.dev.<name>` (separate `localStorage` & preview profile) |
| **Engine pipe & mutex** | Shared per-user `\\.\pipe\usagii-<SID>` | Scoped `\\.\pipe\usagii-<SID>-dev-<name>` (never attaches to or stops your main engine) |
| **Session SQLite DB** | `%LOCALAPPDATA%\Usagii\profiles\default\profile.db` | `%LOCALAPPDATA%\Usagii\dev-instances\<name>\profile.db` (or `--profile-db <path>`) |
| **Window title** | `Usagii` | `Usagii [dev:<name>]` |

```powershell
# Example: test a branch in a separate worktree without touching your active session
git worktree add ..\uraura-dev <your-branch>
cd ..\uraura-dev
bun install
bun run tauri:dev:isolated               # defaults --name to the folder name
bun run tauri:dev:isolated -- --name ui  # optional: --name, --port, --profile-db
```

> **Note:** Dev-instance overrides (`USAGII_DEV_INSTANCE`, `USAGII_PROFILE_DB`) are honored in debug builds only and ignored in release builds. Windows Credential Manager provider keys remain per-Windows-user.

---

## Documentation

- [**Documentation Index**](docs/README.md) — All guides, specs, and references
- [**Getting Started**](docs/GETTING_STARTED.md) — Setup, building, WSL2, and troubleshooting
- [**Harnesses, Providers & Auth Boundary**](docs/HARNESSES_AND_PROVIDERS.md) — Official CLIs, custom ACP binaries, endpoints, multi-harness bindings, and cache policies
- [**Workspace & Workflows**](docs/WORKSPACE_AND_WORKFLOWS.md) — 3-pane workspace, Lean Switch, mid-stream steer/queue, `/rewind`, native WebView2 preview, and subagents
- [**Repository Architecture**](ARCHITECTURE.md) — Packages, modules, and protocol parity
- [**Design System**](docs/DESIGN_SYSTEM.md) — Palette, shape grammar, motion curves, and WCAG AA contrast guardrails
- [**Core Elements & Primitives Catalog**](docs/PRIMITIVES.md) — Contracts for UI primitives, registries, shared schemas, and engine services

---

## Contributing, Security, Trademarks & License

- **Contributing:** See [`CONTRIBUTING.md`](CONTRIBUTING.md).
- **Security:** Report vulnerabilities privately — see [`SECURITY.md`](SECURITY.md).
- **Trademarks:** **Usagii** and the bunny-and-moon logo are trademarks of the Usagii project; all vendor names/logos belong to their respective owners. See [`TRADEMARKS.md`](TRADEMARKS.md).
- **License:** MIT — see [`LICENSE`](LICENSE) and [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
