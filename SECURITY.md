# Security Policy

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues.

Instead, report vulnerabilities privately via **GitHub Security Advisories** ("Report a vulnerability" under the repository's **Security** tab).

Please include as much of the following as you can:

- A clear description of the vulnerability and its potential impact.
- Step-by-step reproduction instructions or a minimal proof of concept.
- Affected component(s) (e.g., `src-tauri`, `packages/engine`, `packages/shared`, `packages/ui`, IPC frame validation, WebView2 isolation, or credential handling).
- Relevant environment details (Windows version, WebView2 version, Bun/Rust versions).

We aim to acknowledge reports within 5 business days and coordinate a fix and disclosure timeline with you.

---

## Security Architecture Summary

Usagii is designed around strict process, credential, and UI isolation boundaries:

1. **Locked Auth Boundary (`OfficialBinaryRoute` vs. `DirectApiKeyRoute`):**
   - Consumer subscriptions are authenticated exclusively inside the official installed vendor CLI binary. Usagii never reads, scrapes, stores, or proxies vendor OAuth/session credentials, and harness `envAllowlist` rules explicitly reject secret-like environment variable names.
   - Direct API keys are collected through the native Win32 masked credential dialog (`CredUIPromptForWindowsCredentialsW` in `src-tauri/src/native_key_prompt.rs`), transmitted over a one-shot zeroized binary private pipe, and stored in the Windows Credential Manager (`keyring`).
2. **No Secrets in IPC, SQLite, or Logs:**
   - Standard NDJSON IPC frames, the SQLite event journal, and telemetry/diagnostic surfaces are schema-checked (`packages/shared/src/`) to reject credential fields.
3. **Strict 3-Way IPC Validation:**
   - IPC messages are validated against strict Zod schemas in `packages/shared/` and mirrored in Rust (`src-tauri/src/protocol.rs`) before reaching the engine or host. Unknown protocol versions and unknown keys are rejected.
4. **WebView2 & Content Security Policy:**
   - The Tauri main window enforces a strict CSP (`default-src 'self' ipc: http://ipc.localhost`) with locally bundled fonts (`@fontsource/inter`, `@fontsource/jetbrains-mono`) and icons.
   - Embedded browser preview panes run in isolated WebView2 surfaces and coordinate with `<ModalHost />` and `<GlassPopover />` so untrusted web content cannot spoof or clickjack application dialogs.
5. **Workspace Path Traversal Protection:**
   - Rewind, file preview, and external-app launch frames validate worktree-relative paths on both TypeScript and Rust sides, rejecting absolute paths, drive prefixes, NUL bytes, and `..` traversal.

---

## Supported Versions

Usagii is currently in pre-1.0 development (`0.1.x`). Security fixes are applied directly to the default branch.
