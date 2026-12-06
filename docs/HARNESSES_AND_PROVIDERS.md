# Harnesses, Providers & Auth Boundary

Usagii is designed to let you run multiple AI coding agents and model providers from a single workspace without compromising vendor security boundaries or losing thread history.

---

## The Locked Auth Boundary

Usagii enforces a strict, type-checked separation (`packages/shared/src/auth.ts`) between two authentication routes:

| Route | Used For | How Credentials Are Handled |
| :--- | :--- | :--- |
| **`OfficialBinaryRoute`** | Consumer subscriptions (e.g., Claude Pro/Max, ChatGPT Plus/Pro, Gemini CLI, GitHub Copilot, Antigravity, Cursor) | Authentication stays **100% inside the official vendor CLI binary**. Usagii spawns the binary you installed and never reads, scrapes, stores, or proxies subscription OAuth tokens or cookies. Harness `envAllowlist` rules explicitly reject secret-like environment variable names. |
| **`DirectApiKeyRoute`** | Direct API providers and custom endpoints (Anthropic, OpenAI, Google, DeepSeek, OpenRouter, xAI, Mistral, Groq, Bedrock, Vertex, custom OpenAI/Anthropic-compatible endpoints) | API keys are entered via the native Win32 masked credential dialog (`CredUIPromptForWindowsCredentialsW`), passed over a one-shot zeroized binary private pipe, and stored in the Windows Credential Manager (`keyring`). Keys are never written to SQLite, logs, or standard IPC frames. |

Local providers (such as **Ollama** and **LM Studio**) run over local HTTP endpoints with no external credentials required.

---

## Built-In & Custom Harnesses

Usagii communicates with coding agent CLIs over **ACP (Agent Client Protocol)** and vendor-specific RPC dialects (`packages/engine/src/acp/`).

### Built-In Harness Roster

Manifests for the following official CLIs are built into `packages/shared/src/acp-manifest.ts`:

- **Gemini CLI** (`gemini-cli`)
- **OpenCode** (`opencode`)
- **Claude Code** (`claude-code`)
- **OpenAI Codex** (`codex`)
- **Pi Coding Agent** (`pi`) & **oh-my-pi** (`oh-my-pi`)
- **Google Antigravity** (`antigravity`, alias `agy`)
- **Nous Hermes Agent** (`hermes`)
- **GitHub Copilot CLI** (`copilot-cli`)
- **Cursor Agent** (`cursor-agent`)
- **xAI Grok Build** (`grok-build`)
- **Kimi Code** (`kimi-code`)
- **Qwen Code** (`qwen-code`)
- **CommandCode** (`command-code`)
- **Block Goose** (`goose`)
- **Aider** (`aider`)
- **Tencent CodeBuddy Code** (`codebuddy-code`, aliases `codebuddy`, `workbuddy`): `codebuddy --acp`
- **Factory Droid** (`factory-droid`): `droid exec --output-format acp`
- **Mistral Vibe** (`mistral-vibe`, alias `vibe`): `vibe-acp`
- **Kilo** (`kilo`, alias `kilocode`): `kilo acp`
- **Cline** (`cline`): `cline --acp`
- **Kiro CLI** (`kiro-cli`, alias `kiro`): `kiro-cli acp`
- **Amp** (`amp`): `amp-acp` adapter (needs the signed-in Amp CLI)
- **Qoder CLI** (`qoder`, alias `qodercli`): `qodercli --acp`
- **Devin** (`devin`): `devin acp`
- **Augment Auggie** (`auggie`): `auggie --acp`
- **JetBrains Junie** (`junie`): `junie --acp=true`
- **Blackbox CLI** (`blackbox`): `blackbox --experimental-acp`
- **DeepSeek Harness** (`deepseek-harness`, alias `dsh`): `dsh --profile acp`

Each harness starts unverified until Usagii probes your local environment (Windows `PATH` or WSL2) in **Settings → Harnesses**, checking executable presence, version compatibility, and declared capabilities (`observableTurnEnd`, `toolIntents`, `enforceableReadOnly`, `modelSelection`, `sessionLoad`, `images`, `usage`, `nativeApprovals`, `mcpTools`).

> **Probing does not unlock a harness.** Only IDs in `ACP_CERTIFIABLE_HARNESS_IDS` (`packages/shared/src/acp-manifest.ts`) — currently `gemini-cli`, `opencode` and `antigravity` — plus `custom:<id>` harnesses can become available. Every other built-in, including the 13 added most recently (`codebuddy-code` through `deepseek-harness` above), stays unavailable after a probe and cannot be launched until Usagii certifies it by adding it to that set. The probe reports `route_undocumented` only when the earlier checks pass; a missing binary, an unsupported version or required sign-in is reported first as `binary_not_found`, `version_unsupported` or `auth_required`.

### Custom ACP Harnesses

In **Settings → Harnesses**, you can also register custom ACP-compatible binaries (`custom:<id>`) with explicit executable paths and launch arguments (per-argument cap up to 4,096 characters on Windows).

---

## Providers & Multi-Harness Bindings

In **Settings → Providers** and **Custom Endpoints** (`docs/specs/custom-endpoints.md`):

- **Enable / Disable Providers:** Toggle providers without losing their saved configuration or model lists. Disabled providers are automatically excluded from turn routing and background compaction fallbacks.
- **Custom Endpoints:** Add any OpenAI-compatible or Anthropic-compatible remote or local endpoint, probe available models, or add/remove model IDs persistently.
- **Multi-Harness Bindings (`useWiths`):** Bind a single provider or custom endpoint to multiple installed harnesses simultaneously. When a turn runs with a model from that provider, Usagii applies the harness's declarative `customEndpoint` mapping (environment variables or CLI args) strictly to that launched process.
- **Staged Edits:** Provider and endpoint forms use a floating `StickySaveBar` with an unsaved-changes leave guard (`Discard` / `Stay` / `Save & Continue`).

---

## Prompt-Cache Governance

Long coding sessions can become expensive and slow if history mutations invalidate server-side prompt caches. Usagii defines conservative per-provider cache policies in `packages/shared/src/providers.ts` (`BUILTIN_CACHE_POLICIES`):

| Provider Family | Default TTL | Extended TTL | Notes |
| :--- | :--- | :--- | :--- |
| **Anthropic** (API, Bedrock, Claude) | `4m 15s` | `55m` | Explicit `cache_control`; cache-sensitive (defers mid-window pruning) |
| **OpenAI** (API, ChatGPT) | `25m` | `11h` | Cache-sensitive |
| **Google Gemini / Vertex** | `45m` | — | Explicit cache control; cache-sensitive |
| **DeepSeek** | `12h` | — | Cache-sensitive |
| **OpenRouter** | `8m` | — | Sticky routing required to hit the same cache shard |
| **Local (Ollama, LM Studio)** | `0ms` | — | No remote cache window |

These policies inform the **Handoff Compiler**, **Background Compactor**, and **Durable Chat Service** so Usagii preserves prefix stability during active cache windows.
