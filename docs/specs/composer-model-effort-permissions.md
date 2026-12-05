# Composer: model, effort & permission controls

Status: approved — decisions at the bottom.
Source of truth for visuals: `usagii_chat_model_effort_controls-2.html` mock + design spec §4.3.

## Goal

Rebuild the chat composer toolbar to match the mock and send the user's per-turn
**model**, **reasoning effort** and **permission level** with every turn, through
UI → Tauri → engine, persisted with the turn.

## Requirements

R1 Layout. Composer shell = rounded card, textarea on top, toolbar below.
Left: three 32px icon pills — Attach (⊕ menu), Permissions (shield, colour = level),
Mode (target, Builder/Reviewer). Right: Model/Effort split capsule
`[harness icon + model] / [effort]`, context ring, mic, accent send (red stop while streaming).
R2 Permissions popover. Glass popover "PERMISSIONS" with three rows
(Full access — amber, Ask on writes — sky, Read-only — emerald), each with a one-line
description and a ✓ on the active row. Shield colour follows the level.
R3 Mode popover. Same row style, "AGENT MODE": Builder / Reviewer (existing preset values).
R4 Model picker popover (opens from the model half of the capsule):
a. Attached 2-tier header: fixed 6-slot harness tab strip (each slot 1/6 wide, unused
slots blank) + filter input underneath, one 10px-radius container.
b. >6 harnesses: strip scrolls horizontally with the mouse wheel; edge chevrons appear only
when there is more in that direction. Switching tabs never closes the popover.
c. Active tab: accent underline. Harness currently in use but not shown: green dot.
d. List: "★ Favorites" group (hidden when empty), then one collapsible group per provider,
with counts. Row: status dot, name, context size (mono), tag pill, star toggle.
Selected row uses the active-row tint.
e. Footer: "+ Add new provider" (opens Settings → Providers).
f. Filter matches name, tag and provider. "No models match" when empty.
g. Picking a model on another harness = harness switch for the next turn (existing
switchThreadHarness flow + handoff toast/badge).
R5 Effort popover (opens from the effort half, or Ctrl+T):
title "Effort <Level>", Ctrl+T chip, 6-step magnetic detent slider
(Default, Low, Medium, High, XHigh, Max) with the mock's colour ramp, sparkles on XHigh/Max,
tick labels clickable. Pressing Ctrl+T while open steps to the next level.
Capsule effort text uses the level colour. Models whose capability says
`reasoningEffort: unsupported` show the effort half disabled.
R6 Context ring: 32px pill, tooltip "Context: N% (used / limit)" (existing data).
R7 Live t/s pill only while streaming (already done).
R8 Mic button: Web Speech dictation (Q5).
R9 Plumbing. `thread.send` (and retry, side-chat promote) carry optional
`modelId`, `effort`, `permission`. Validated in shared zod schema AND Rust `protocol.rs`.
Engine stores them in `turn.started.agent` and `getTurnPromptMeta`, so retry reuses them.
How they reach each route: see Q1–Q3.
R10 Persistence of choices. Last-used model per harness, effort, permission, favorites are
remembered per workspace (localStorage like the layout store; favorites go to the provider
registry where a record exists).
R11 Turn metadata line shows `Model · Harness · Duration` using the stored model.
R12 Motion: origin-bloom popovers, row cascade, reduced-motion respected (tokens already exist).
R13 No raw literals (existing scanner), all strings in en/ja/zh-Hans/zh-Hant, a11y: popovers
are menus/listboxes with keyboard nav, slider is `role="slider"` with arrow keys.

## Out of scope

Real voice dictation, a working "Add provider" wizard (button only routes to Settings),
attach popover redesign beyond the icon.

## Plan

### Phase 1 — protocol (test-first)

1. shared: extend `thread.send` schema with optional `modelId` (string), `effort` (enum),
   `permission` (enum); update `protocol-v1.json` fixture + `protocol.test.ts`.
2. Rust `protocol.rs`: allow the new keys + enum validation; Rust unit test.
3. engine `durable-chat.ts` / `turn-store.ts` / `thread-ops-store.ts`: persist into
   `turn.started.agent` and prompt meta; retry reuses. Engine tests.
4. ui `engine-ipc.ts` + `chat-session.ts`: signals `modelId`, `effort`, `permission`
   (+ setters, persistence R10); include in sendTurn / promote. Update fake IPC + tests.

### Phase 2 — route wiring (depends on Q1–Q3)

5. Per-route application of model / effort / permission in the adapters.

### Phase 3 — UI

6. Primitives: `IconPopoverButton` (icon pill + glass popover + row list), `EffortSlider`.
7. `ModelPicker` (harness strip, filter, groups, favorites, footer).
8. Composer toolbar rebuild (R1–R8), Ctrl+T wiring (Q4).
9. Timeline metadata line (R11).
10. Tests: component tests per popover, slider keyboard/pointer, send payload assertions,
    full suite + no-raw-literals + contrast.

## Decisions (answered 2026-11-24)

Q1 Model list: OpenRouter tab = provider-registry model routes (registry `favorite` flag is the
star). ACP harness tabs = small built-in catalog per harness. Fake route = one model.
Q2 ACP model/effort: per-harness CLI args declared in the harness manifest
(`modelArg` / `effortArg` templates, or env). Harnesses without support ignore them and
the UI disables that half of the capsule.
Q3 Permission → approval mode per turn: Full access = allow, Ask on writes = ask,
Read-only = the engine denies every brokered write/exec approval for that turn. A native
read-only CLI flag is appended ONLY when the harness manifest declares one (none required).
Harnesses with `enforceableReadOnly: false` show the Read-only option disabled with a
tooltip ("This harness can't be restricted to read-only"); OpenCode/Antigravity rely on
brokered denial only.
Q4 Ctrl+T = effort everywhere, except when focus is inside the browser preview panel or the
previewed page (then it stays "new tab").
Q5 Mic = Web Speech API dictation into the composer, red pulse while listening; hidden when
the API is unavailable.
