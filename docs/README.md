# Usagii Documentation

Welcome to the Usagii documentation hub. These guides cover setup, daily workflows, harness and provider architecture, design system standards, and internal primitives.

---

## Guides

| Document | Audience | Description |
| :--- | :--- | :--- |
| [**Getting Started**](GETTING_STARTED.md) | Users & Developers | Prerequisites (Windows 10/11, Bun, Rust, WebView2, optional WSL2), running in dev mode, building the desktop app and engine sidecar, and troubleshooting |
| [**Harnesses, Providers & Auth Boundary**](HARNESSES_AND_PROVIDERS.md) | Users & Contributors | How Usagii's locked auth boundary works (`OfficialBinaryRoute` vs. `DirectApiKeyRoute`), qualifying official CLI harnesses, custom ACP binaries, API/local endpoints, multi-harness bindings, and prompt-cache governance |
| [**Workspace & Workflows**](WORKSPACE_AND_WORKFLOWS.md) | Users & Contributors | The 3-pane workspace layout, bottom terminal drawer, durable threads & Lean Switch handoffs, mid-stream queueing/steering, checkpoint `/rewind`, native WebView2 browser preview, and subagent orchestration (`/spawn:`) |

---

## Architecture & Engineering Reference

| Document | Description |
| :--- | :--- |
| [**Repository Architecture**](../ARCHITECTURE.md) | Top-level folder map, workspace packages (`@usagii/shared`, `@usagii/engine`, `@usagii/ui`), Rust host (`src-tauri/`), and provider/IPC wiring |
| [**Core Elements & Primitives Catalog**](PRIMITIVES.md) | Authoritative contracts, invariants, and consumers for shared protocol schemas, UI layout primitives, typed registries, and core engine services |
| [**Component Library & Drift Audit**](COMPONENT_LIBRARY.md) | Categorized reference of all primitives, controls, layout hosts, registries, chat inline blocks, and GenUI macros, with "Use This, Not That" rules and the live `?dev=kit` workbench |
| [**Design System**](DESIGN_SYSTEM.md) | Usagi Alabaster & Honey palette, typography, 4px grid, concentric 4-step (+ pill) radius grammar, component specifications, hybrid motion system, and WCAG 2.1 AA contrast guardrails |
| [**VS Code Theme Mapping**](design/vscode-theme-mapping.md) | How imported VS Code / GitHub JSONC themes map to `--ura-*` semantic tokens and WCAG 2.1 AA safety contrast rules |
| [**Design Approvals**](design/approvals.md) | Tier-ordered visual mock approval log for tokens, primitives, and settings panels |
| [**Technical Spikes**](spikes/README.md) | Spike verdicts on abort semantics (`abort.md`), PTY behavior (`pty.md`), and WebView2 preview isolation (`preview-isolation.md`) |
| [**Feature Specs**](specs/) | Detailed specifications for composer controls (`composer-model-effort-permissions.md`), custom endpoints (`custom-endpoints.md`), and GenUI components (`genui-component-redesign.md`) |

---

## Project Governance & Legal

- [**Contributing Guide**](../CONTRIBUTING.md)
- [**Security Policy**](../SECURITY.md)
- [**Trademark Policy & Third-Party Brand Notices**](../TRADEMARKS.md)
- [**License (MIT)**](../LICENSE)
- [**Third-Party Notices**](../THIRD_PARTY_NOTICES.md)
