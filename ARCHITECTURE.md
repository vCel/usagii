# Architecture

Map of the Usagii repository. The authoritative design is the blueprint referenced in the local-only Conductor product doc (`conductor/` is not tracked in git). Update this file when a top-level folder, workspace package or key file is added or moved; `tests/architecture.test.ts` fails when a top-level folder or package is missing here.

## Top-level folders

- `conductor/`: Conductor project context, specs, plans and track records (local-only: gitignored, not tracked or shipped).
- `docs/`: spike verdicts (`docs/spikes/`) and design-system mocks, approvals log and theme mapping docs (`docs/design/`).
- `packages/`: Bun workspaces (TypeScript). The workspace glob is `packages/*`.
- `scripts/`: build and packaging scripts (e.g. compiling the Bun engine into a Tauri sidecar).
- `src-tauri/`: Tauri v2 Rust host crate. Not a Bun workspace; built with cargo.
- `tests/`: repo-level tests (the architecture map check).

## Workspace packages

- `packages/shared/`: versioned IPC protocol and pure theme/contrast schemas shared by the engine and the UI.
  - `src/protocol.ts`: `PROTOCOL_VERSION`, Zod message schemas, `decodeMessage` / `encodeMessage`.
  - `src/generative-ui.ts`: compact 6-macro GenUI schemas, `UiCapabilityTier` / `UiRenderMode`, `inferUiCapabilityTier`, RFC 6902 patches, `ui_spec_patch` / `ui_interaction_submit` / `ui_action_result`, and separate `ui://` `McpUiResourceDescriptorSchema`.
  - `src/errors.ts`: `ProtocolError` (`malformed` | `unsupported_version`).
  - `src/usage.ts`: `usageRailSettingsSchema` (`{ version: 1, order, hidden }`) and pure usage-meter order/visibility resolvers.
  - `src/theme-tokens.ts` + `src/contrast.ts`: built-in `--ura-*` token maps, locked safety tokens and pure WCAG 2.1 AA contrast evaluator.
  - `fixtures/protocol-v1.json`: cross-language compat fixture read by TS and Rust tests.
- `packages/engine/`: per-user Bun engine (compiled into the Tauri sidecar).
  - `src/genui/`: backend Single-Model Generative UI engine (`catalog-compiler.ts`, `baml-sap.ts` + generated `baml_client/`, `stream-parser.ts`, `tool-bridge.ts`, `interaction-coordinator.ts`, `mcp-ui-resource.ts`, `index.ts`).
  - `src/hello.ts`: handshake reply (`hello.ack`).
  - `src/db/`: serialized SQLite worker + migrations (`open.ts`, `sqlite-worker.ts`, `worker-client.ts`, `event-journal.ts`, `turn-store.ts`, `thread-ops-store.ts`, `usage-rail-store.ts`).
  - `src/turns/`: durable chat orchestrator (`durable-chat.ts`), display batching (`display.ts`), presets (`presets.ts`), wire/turn-ops/checklist/split contracts.
  - `src/search/`: pretokenized multilingual (`en`, `zh-Hans`, `zh-Hant`, `ja`) external-content FTS5 search.
  - `src/blobs/` + `src/attachments/`: profile-local content-addressed disk image blobs (`disk-store.ts`) and grant-checked opaque attachment refs.
  - `src/ipc/`: NDJSON engine named-pipe server (`pipe-server.ts`) and memory-only binary private key pipe receiver (`private-key.ts`, `private-key-server.ts`).
  - `src/theme/`: VS Code JSONC theme parser, `colors` token mapper, `tokenColors` scope specificity resolver, extension scanner and profile snapshot store.
- `packages/ui/`: Solid shell served by Vite on port 1420 (design-system tokens, 4-locale `src/i18n/` catalog, Solid primitives, Chat-default `AppShell.tsx`, `ChatWorkspace.tsx` + `src/components/chat/` + `src/lib/{chat-session,ordered-draft,markdown,passage-anchor,ime}.ts`, `AppearancePanel.tsx`, plus development-only `Diagnostics.tsx`).
  - `src/components/chat/Timeline.tsx`: virtualized chat feed and prompt navigator.
  - `src/primitives/controls/SmartScrollArea.tsx`: shared native viewport and edge/cursor-aware scrollbar for chat and workspace surfaces.
  - `src/primitives/reorder/ReorderList.tsx`: domain-free pointer, keyboard, and button FLIP reorderable list primitive.
  - `src/registries/usageMeterRegistry.ts`: reactive provider usage-meter source registry (`quota` | `credit`, ships empty).
  - `src/pages/AppearancePanel.tsx`: editable appearance preferences registered in the AppShell Settings index; the shared schema defines the stored settings.

### Provider configuration, models, multi-harness bindings, and Harnesses

- `packages/shared/src/m6-protocol.ts` defines `provider.enable`, `provider.bindings.set`,
  `provider.model.add`, `provider.model.remove`, and `provider.models.probe` (with their `.result`
  frames) plus `providerBindingsOf` for multi-harness assignment (`useWiths`).
- `packages/engine/src/db/migrations/0017-provider-multi-bindings.ts` adds `use_withs_json` to
  `provider_config` while keeping `use_with` synced with the primary target.
- `packages/engine/src/providers/service.ts` dispatches these operations to
  `packages/engine/src/db/provider-store.ts`: `provider.enable` updates only `enabled` and
  `updated_at`; `provider.bindings.set` updates assigned harnesses on built-in and custom providers;
  `provider.model.add` and `provider.model.remove` persistently add and delete models on both API
  and local providers (`seedDefaults()` only seeds models for newly inserted providers so deleted
  models stay deleted across reloads).
- `packages/ui/src/lib/engine-ipc.ts` and `provider-session.ts` expose these operations to
  `pages/ProvidersPanel.tsx` and `pages/CustomEndpoints.tsx` (staged edits with `StickySaveBar`
  and 3-action `IndexTabsHost` leave guard, provider duplication, 3-column installed-only harness
  multi-select, and unified `Models` rows).
- `packages/ui/src/pages/HarnessesPanel.tsx` folds the CLI roster and model-picker visibility/order
  into one unified list with shared harness logos (`packages/ui/src/lib/harness-icon-catalog.ts`,
  `HarnessLogo.tsx`), compact Command/Args/Version/Providers/Probe expanded panels, custom ACP
  binary creation, and terminal-launched `Connect`/`Install` CLI actions.
- `packages/engine/src/turns/durable-chat.ts` rejects disabled endpoints and checks
  `providerBindingsOf(found)` for multi-harness routing; `context/background-compactor.ts` excludes
  disabled providers from utility fallback.
- `packages/ui/src/lib/provider-icon-catalog.ts` maps built-in IDs to bundled SVGs, with source and
  license notices under `packages/ui/src/assets/provider-icons/`. Unknown endpoints use a generic plug.
  Both icon catalogs derive from `assets/provider-icons/manifest.ts`; `PROVENANCE.md` is generated
  from it by `bun scripts/gen-icon-provenance.ts`, and `test/provider-icon-manifest.test.ts` catches drift.

## src-tauri

- `src/lib.rs`: Tauri builder, `open_openrouter_key_input` command, and `run()`.
- `src/native_key_prompt.rs`: Win32 masked credential prompt (`CredUIPromptForWindowsCredentialsW`) and zeroized one-shot binary private pipe submission.
- `src/protocol.rs`: envelope, version and type validation of engine pipe frames.
- `tauri.conf.json`: app config (devUrl, frontendDist, NSIS bundle).
- `capabilities/default.json`: permissions for the `main` window only.

## Root config

- `package.json`: workspaces and scripts (`lint`, `typecheck`, `test`, `tauri`).
- `tsconfig.base.json` + `tsconfig.json`: strict base and project references for `tsc -b`.
- `biome.json`: lint and format for TS, JSON and CSS.
- `bunfig.toml`: `bun test` coverage threshold (70%).
