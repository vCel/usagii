# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

(Rendered in a Tauri 2 / WebView2 desktop shell on Windows 10 and 11, with WSL2 integration. Design language is the app's own, not native Windows controls.)

## Users

Through milestone M10, the author is the sole daily user and dogfooder: a developer running AI coding agents all day on Windows, switching between vendor CLIs, models and worktrees. After M10, public users get signed releases.

## Product Purpose

Usagii is a desktop agent IDE. It runs AI coding agents through official vendor CLIs and direct API/local routes, and keeps one durable, replayable thread per task across harnesses, with worktrees, Git, terminal, a native isolated browser and multi-agent work. Success: every M1-M10 exit gate in the blueprint passes, and Usagii is the author's daily driver.

## Positioning

Agent tools are siloed per vendor; switching harness or model loses context, approvals and evidence. Usagii keeps one record per thread across harnesses (Lean Switch handoffs compiled from canonical SQLite events, Full Replay on demand).

## Operating Context

Long sessions at a desk on Windows, with chat, side panes (browser preview, Git, terminal) and a bottom terminal drawer open together. Settings is visited occasionally to configure something, then closed.

## Capabilities and Constraints

- Locked auth boundary: subscription auth stays inside the official installed vendor binary; Usagii never harvests, stores or forwards subscription credentials. API keys go to the OS keychain.
- Locales: English, Japanese, Simplified and Traditional Chinese.
- Native WebView2 browser panes must hide/cut out under any overlay or modal.
- Settings sections today: Appearance, Browser, Providers, Context & Cache, Extensions, Recovery & Updates, plus Diagnostics in development builds only.
- Delegated orchestration is out of scope (future plugin).

## Brand Commitments

- Name: Usagii.
- Product-wide visual direction (2026-11-21, user decision) is recorded in `docs/DESIGN_SYSTEM.md` (and in the local-only, untracked `conductor/product.md`). On 2026-11-27 the user asked for Settings to get a new look rather than inherit it, with **vertical tabs on the left**.

## Evidence on Hand

No testimonials, customers, benchmarks or pricing exist; never fabricate them.

## Product Principles

1. One durable record across harnesses; never lose context, approvals or evidence on a switch.
2. Respect vendor boundaries: official binaries own subscription auth.
3. Daily-driver reliability first: abort, recovery and accessibility are features, not polish.
4. Fast to operate: dense, scannable working UI over decoration.

## Accessibility & Inclusion

WCAG AA contrast (enforced by `packages/ui/test/contrast.test.ts`), Reduce motion, High contrast, Reduce transparency and forced colours supported; four locales.
