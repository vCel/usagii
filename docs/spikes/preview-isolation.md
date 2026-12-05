# Spike verdict: Native preview target isolation (R10, AC8)

- **Date:** 2026-11-21
- **Verdict:** **blocked** (automation stays disabled in code: `PREVIEW_AUTOMATION_ENABLED = false`)

## What was proven

1. **Separate WebView2 environment & user-data folder:** `src-tauri/src/preview.rs` constructs the `"preview"` window off the main thread using `WebviewWindowBuilder::data_directory(...)` (not `--user-data-dir`, which WebView2 ignores) and preserves wry's default flags (`--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection`).
2. **Zero Tauri capabilities on `"preview"`:** `src-tauri/capabilities/default.json` lists `"windows": ["main"]` only. A Rust unit test (`src-tauri/src/preview.rs`) parses every capability file and asserts neither `"preview"` nor `"*"` appears.
3. **Target scoping & fail-closed gate:** `packages/engine/src/spikes/preview-attach.ts` enforces `PREVIEW_AUTOMATION_ENABLED = false` (`PreviewIsolationError('automation_blocked')`) and rejects trusted shell origins (`tauri.localhost`, `tauri://`, `localhost:1420`), verified by `packages/engine/test/preview-isolation.test.ts`.

## Why the verdict is `blocked`

Blueprint §6 states:

> _"Restrict automation endpoint to local broker use; loopback alone is not authentication against other local processes. Restrict untrusted local processes from access or use brokered transport; ship no sensitive UI in a debuggable preview environment. If packaged isolation cannot be demonstrated, native preview automation is blocked until solved."_

WebView2's `--remote-debugging-port=<port>` binds an unauthenticated HTTP/WebSocket CDP listener on `127.0.0.1:<port>`. Any other process running under the same Windows user can read the port and drive the preview WebView directly. Because loopback alone does not restrict untrusted local processes, packaged CDP-over-loopback isolation **cannot** be demonstrated in M1.

## Path to unblock (M5)

Replace `--remote-debugging-port` with a brokered in-process Win32 bridge using `ICoreWebView2::CallDevToolsProtocolMethod` + `GetDevToolsProtocolEventReceiver` inside Rust, exposed to Playwright only over an authenticated per-user named pipe (zero TCP loopback debug port) — or use separately launched pinned Chromium with isolated disposable profiles for E2E tests as blueprint §6 allows.
