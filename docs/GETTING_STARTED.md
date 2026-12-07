# Getting Started with Usagii

This guide walks through setting up a local development environment, running Usagii on Windows, building the engine sidecar and desktop bundle, and running the verification suite.

---

## Prerequisites

Usagii targets **Windows 10 and Windows 11 (x64)** with optional **WSL2** integration for Linux-installed coding agent CLIs.

1. **Bun (`1.4+`)** — Package manager, test runner, and runtime for `@usagii/engine`.
   - Install from [bun.sh](https://bun.sh/).
2. **Rust (`1.90+`) & MSVC Build Tools** — Required to compile the Tauri v2 desktop host (`src-tauri/`).
   - Install Rust via [rustup.rs](https://rustup.rs/).
   - Install the Visual Studio C++ Build Tools (Desktop development with C++ workload).
3. **Microsoft Edge WebView2 Runtime** — Pre-installed on Windows 11; on Windows 10, install the Evergreen Bootstrapper if not already present.
4. **Git** — Used for worktree management, diff inspection, and commit history views.
5. **WSL2 (Optional)** — If you run coding agent CLIs (e.g., Claude Code, Gemini CLI, OpenCode, Codex) inside a Linux distribution, Usagii can discover and launch them across the Windows/WSL2 boundary.

---

## Installation

```powershell
git clone https://github.com/vCel/uraura.git
cd uraura
bun install
```

---

## Running in Development Mode

### Full Desktop App (Tauri + Vite + Engine)

```powershell
bun run tauri dev
```

This starts:
- The SolidJS frontend via Vite on `http://localhost:1420` (`packages/ui`)
- The Tauri v2 Rust host (`src-tauri`), which launches and supervises the local Bun engine over a Windows named pipe

In development builds, an additional **Diagnostics** section is available inside **Settings** for inspecting engine IPC, protocol state, and runtime health.

### UI Token & Primitive Governance Dashboard

To inspect `--ura-*` theme tokens and live UI token/motion boundary checks without launching the full Tauri shell:

```powershell
bun run dev
```

This starts `scripts/dev-server.ts` on `http://localhost:3000` (override with `PORT`).

---

## Building

### Typecheck & Build UI Bundle

```powershell
bun run build
```

This runs `bun run check:ui-tokens`, compiles TypeScript project references (`tsc -b`), and builds `packages/ui/dist`.

### Build the Standalone Engine Sidecar

```powershell
bun run build:engine
```

Compiles `packages/engine` into the Tauri external binary (`src-tauri/binaries/usagii-engine`).

### Build the Windows Installer (NSIS)

```powershell
bun run tauri build
```

`tauri.conf.json` automatically invokes `bun run build:engine` and `bun run --filter @usagii/ui build` before packaging the NSIS installer.

---

## Verification & Testing

Before submitting changes, run the full check pipeline:

```powershell
bun run verify
```

Individual checks:

| Command | What It Checks |
| :--- | :--- |
| `bun run check:ui-tokens` | Enforces zero raw hex/px literals, raw controls and restricted imports in UI features, and primitive import boundaries |
| `bun run check:motion-boundaries` | Enforces the motion import boundaries (run separately from `check:ui-tokens`; `verify` and `build` run both) |
| `bun run lint:oxlint` | Type-aware Oxlint + `@shadcn/lint` rules on `packages/ui/src/features/**` |
| `bun run lint` | Biome formatting and linting (`biome ci .`) |
| `bun run typecheck` | Strict `tsc -b` across `shared`, `engine`, and `ui` |
| `bun run test` | Default suite (WCAG AA contrast, protocol parity, `tests/architecture.test.ts`, ...), ~100 s: `test:core` (shared globals) then `test:ui` (isolated files). Skips `*.integration.test.ts` |
| `bun run test:integration` | Real-process suite, run serially in isolated globals: real `git`/`wsl.exe`/ConPTY, compiled exes, the subagent permission and worktree merge-back checks, and `fake-adapter` |
| `bun run test:all` | Default + integration suites; every suite runs even if an earlier one fails, and the exit code is non-zero if any failed |
| `bun run verify` | Final gate: UI token and motion checks, oxlint, Biome, `tsc -b`, and `test:all` |
| `cargo test --manifest-path src-tauri/Cargo.toml` | Rust host unit and protocol parity tests |

---

## First-Run Configuration

Once Usagii opens:

1. **Open Settings → Harnesses** to probe which official coding agent CLIs are installed on your machine (Windows or WSL2). Use **Connect** or **Install** actions to authenticate directly with the vendor CLI in the built-in terminal.
2. **Open Settings → Providers** to enable built-in providers, add custom OpenAI/Anthropic-compatible or local (Ollama / LM Studio) endpoints, store API keys via the native Windows credential prompt, and bind providers to installed harnesses.
3. **Add a Project or Worktree** from the left sidebar header (`+`) and start your first durable thread.

---

## Troubleshooting

- **`tests/architecture.test.ts` fails after adding a folder:** Update [`ARCHITECTURE.md`](../ARCHITECTURE.md) to document any new top-level directory or workspace package.
- **WebView2 blank window or missing runtime:** Ensure Microsoft Edge WebView2 Runtime is installed and up to date.
- **Harness shows as `unavailable`:** Open **Settings → Harnesses** and run **Probe** to verify the CLI binary is on your `PATH` (or inside your configured WSL2 distro) and meets the manifest's minimum version.
- **Native credential prompt doesn't appear in web-only dev mode:** The Win32 credential prompt (`CredUIPromptForWindowsCredentialsW`) and Windows Credential Manager (`keyring`) are provided by the Tauri Rust host; run `bun run tauri dev` rather than Vite standalone.
