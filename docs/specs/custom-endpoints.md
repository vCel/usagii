# Custom endpoints bound to a harness

Status: approved by user 2026-11-24.

## Goal

Let the user add their own API endpoint in Settings → Providers, bind it to one harness
(or to "None (direct)"), and chat through it. Fix the "chat doesn't work" experience caused by
the default OpenRouter route having no key.

## Decisions

- D1 A custom endpoint = provider record: `name`, `apiStyle` (`openai` | `anthropic`),
  `baseUrl`, `models` (one or more model ids, optional display names), `useWith`
  (`direct` | an ACP harness id). One endpoint is bound to exactly one target; the user can
  change `useWith` any time in Settings.
- D2 `useWith` choices are filtered by API style compatibility. A harness is offered only when
  its manifest declares a `customEndpoint` mapping for that style. `direct` is always offered
  for `openai` style (the engine's OpenAI-compatible streaming adapter) and for `anthropic`
  only if the engine gains an Anthropic Messages adapter (not required now: direct+anthropic
  may be hidden).
- D3 Harness manifests declare how to point the CLI at an endpoint, declaratively, e.g.
  `customEndpoint: { styles: ['anthropic'], env: { baseUrl: 'ANTHROPIC_BASE_URL',
  apiKey: 'ANTHROPIC_AUTH_TOKEN', model: 'ANTHROPIC_MODEL' } }`. Only fill mappings verified
  against the installed CLI or its official docs (Claude Code: ANTHROPIC_BASE_URL /
  ANTHROPIC_AUTH_TOKEN / ANTHROPIC_MODEL; Codex: OPENAI_BASE_URL / OPENAI_API_KEY + `--model`
  or `-c model=`; OpenCode: OPENCODE_CONFIG_CONTENT inline provider config if verified).
  Unverified harnesses get no mapping and are not offered.
- D4 Endpoint env is injected ONLY into the launched harness process for turns whose model
  belongs to that endpoint, via an explicit per-launch env overlay. It does not go through, nor
  weaken, the secret-name blocklist used for forwarding the engine's own environment.
- D5 (REVISED 2026-11-24 by user) Key entry is a masked "API key" field in Settings (endpoint
  add/edit form and the OpenRouter row), NOT the native Windows CredUI prompt. On Save the key
  goes UI → Tauri command once and is stored in Windows Credential Manager (DPAPI-encrypted);
  the field is cleared and never read back (shows "Key saved" + Replace/Remove). Empty field on
  edit = keep existing key. The rest of the original D5 still applies:
- D5-original API keys live in Windows Credential Manager (Rust `keyring` crate), keyed by provider id.
  Key entry reuses the native key prompt (`native_key_prompt.rs`), so the key never enters the
  webview. Rust hands keys to the engine over the existing private secret channel at engine
  start and whenever one changes; the engine keeps them in memory only. Delete removes the
  credential. The UI only ever sees `hasKey: boolean`.
- D6 OpenRouter becomes a built-in provider row in the same panel: its key is also persisted in
  Credential Manager and set from Settings. The composer's "Set OpenRouter Key" button is
  removed; when the selected route lacks a key the composer shows a small inline note linking
  to Settings → Providers instead.
- D7 Model picker: endpoint models appear as a provider group (endpoint name) inside the bound
  target's tab (`direct` endpoints inside the direct/OpenRouter tab, renamed "API"). Picking
  one sets route/harness and `modelId`; the turn carries enough to resolve the endpoint
  (e.g. `providerId`), validated in shared zod and Rust protocol allow-list.
- D8 The direct adapter takes `baseUrl` + key + model from the endpoint (OpenRouter keeps its
  current URL as the built-in default). `/models` listing is optional ("Fetch models" button
  if `modelsEndpoint` works), manual model ids always allowed.
- D9 Settings stays the existing `Dialog` in AppShell; the Providers tab gets: list of
  providers (name, style, URL, bound target, key status), Add / Edit / Delete, form fields with
  validation (https or http://localhost / 127.0.0.1 only; non-empty model id), "Set key" /
  "Replace key" / "Remove key" buttons, and a "Test" button that sends a 1-token request and
  shows OK / the error.

## Acceptance

- A1 Add an OpenAI-style endpoint bound to `direct`, set key, pick its model, send → streamed
  reply in the timeline. Restart app → key still works without re-entry.
- A2 Add an Anthropic-style endpoint bound to Claude Code → picking its model launches the
  Claude Code ACP harness with ANTHROPIC_BASE_URL/AUTH_TOKEN/MODEL in that process's env only.
- A3 Changing `useWith` in Settings moves the models to the other tab; next send uses the new
  target.
- A4 Key never appears in the webview, logs, DB, or protocol fixtures.
- A5 Composer has no "Set OpenRouter Key" button.
- A6 All suites pass: root typecheck, shared/engine/ui bun tests, `cargo test`, biome with no
  new warnings.
