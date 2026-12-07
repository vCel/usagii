# Workspace & Workflows

Usagii is built for long desktop coding sessions where chat, diffs, terminals, and live previews need to stay side-by-side without clutter.

---

## 3-Pane Workspace Layout

Usagii enforces a calm, predictable layout cap:

- **Activity Rail (`56px`) & Thread Sidebar:** Switch projects/worktrees, filter/sort threads, and search across your local history using multilingual FTS5 search (`en`, `ja`, `zh-Hans`, `zh-Hant`).
- **Main Chat Canvas:** The primary elevated card holding your active conversation, thought trails, tool call accordions, inline approvals/questions, and composer.
- **Up to 2 Right Split Panes (`MAX_RIGHT_PANES = 2`):** Open at most two concurrent right panes (`1 Main Chat + up to 2 Right Panes = 3 Total Panes max`), arranged horizontally (`Split right`) or vertically (`Split bottom`). Each pane has a shared closable tab bar (`+` menu to spawn views), drag-resizable gutters, an LRU keep-alive cache (`PANE_KEEP_ALIVE_MAX = 4`), and auto-collapses when its last tab closes.
  - Available split-pane views: **Browser Preview**, **Terminal**, **Side Chat**, **Subagent Side Chat**, **Git**, **Git History**, **File Explorer**, and **Context Inspector**.
- **Bottom Drawer (`Ctrl+\``):** A vertical drag-resizable drawer (`140px` min height, `65%` max height) docked strictly inside the Main Chat column so it never cuts underneath right split panes. Hosts interactive PTY terminals (`pwsh`, `powershell`, `cmd`, `gitbash`, `wsl`, `zsh`, `bash`, `fish`, `sh`).

---

## Durable Threads & Lean Switch

Every turn, thought segment, tool call, full tool output (inline up to 16 KiB, or stored as a content-addressed blob ref on disk), file diff, and approval is persisted in Usagii's local SQLite event journal.

- **Switching Harnesses Mid-Thread:** You can switch models or CLI harnesses at any point in a thread. Usagii's **Handoff Compiler** builds a budget-aware **Lean Switch** packet from the canonical journal (preserving a stable prefix hash for prompt caching), with **Full Replay** available when deeper context is needed.
- **Model Persistence:** Selecting a model in the composer automatically persists it as the default for new sessions.
- **Per-Turn Controls:** Configure model, reasoning effort, and permission level (`full`, `ask`, `read_only`) directly from the composer (`docs/specs/composer-model-effort-permissions.md`).

---

## Mid-Stream Steering, Queueing & Rewind

### Mid-Stream Queue & Steer

While an agent turn is actively streaming, you don't have to wait for it to finish to give follow-up instructions:

- **Queue (`queue`):** Buffers your follow-up message to run automatically as soon as the current turn completes.
- **Steer (`steer`):** Queues a steering note for the active run.
- Pending items appear in the **Queued Follow-Up Strip** above the composer, where you can promote or cancel them.

### Checkpoint Code Rewind (`/rewind`)

For brokered file writes within a bound worktree, Usagii captures pre-edit file checkpoints per turn.

- Use **`/rewind`** in the composer or the **Rewind** action on a turn in the timeline to restore worktree files back to that turn's checkpoint.
- Rewind restores code files safely using worktree-relative paths (rejecting absolute paths or `..` traversal) and reports restored, removed, and skipped file counts.

---

## Native Isolated Browser Preview

Usagii embeds native **WebView2** browser panes directly inside the Right Split host for previewing local dev servers or documentation without leaving the IDE:

- **Overlay & Modal Coordination:** Opening any `<ModalHost />` dialog automatically parks native WebView2 surfaces off-screen (streaming a live screencast onto a canvas under the modal backdrop, or falling back to a snapshot) so web content can never clip over application modals. Floating popovers (`<GlassPopover />`, `<Select />`) cut `SetWindowRgn` holes in the native view.
- **Optional Browser Automation:** In **Settings → Browser**, you can opt into JIT-installed `playwright-core` automation for agent-driven browser testing and inspection.

---

## Subagent Orchestration

Usagii supports parallel, role-based subagents (`Settings → Subagents`):

- **On by Default & Concurrency:** Enabled by default (`enableSubagents: true`); turn it off in Settings › Subagents › Overview. Supports 1–4 concurrent workers.
- **Per-Role Switch:** Each role has its own **Enabled** switch (on by default). A switched-off role stays saved and editable, but the agent is refused (`profile_disabled`) if it asks for it and its `/spawn:<role>` command is hidden. With every role off, turns get no `spawn_subagent` tool.
- **Profiles & Roles:** Configure profiles with `roleKind` (`explore`, `verify`, `implement`, `review`), `modelTier` (`lightweight` or `flagship`), allowed canonical tools, sandbox/approval policy, custom instructions, lifecycle hooks (`onBeforeToolCall`, `onFileMutated`, `onTurnCompleted`), and up to 4 ordered **fallback models**.
- **Explicit Invocation:** Trigger a specific role directly from the composer with `/spawn:<role> <prompt>`.
- **Repo Agent Import:** Import agent definitions directly from `.usagii/agents` (canonical) as well as `.claude/agents`, `.opencode/agent`, `.gemini/agents`, and `.cursor/agents` with conflict previews.

---

## Accessibility, Themes & Localization

- **Built-In Themes:** Light, Dark, High Contrast, and Windows Forced Colors support, all verified against WCAG 2.1 AA contrast ratios (`packages/ui/test/contrast.test.ts`).
- **VS Code Theme Import:** Import VS Code JSONC themes in **Settings → Appearance**; Usagii maps theme colors to `--ura-*` tokens while keeping safety/error/focus tokens locked for accessibility.
- **Motion & Transparency:** Supports Reduce Motion and Reduce Transparency preferences.
- **Locales:** Full UI localization in **English (`en`)**, **Japanese (`ja`)**, **Simplified Chinese (`zh-Hans`)**, and **Traditional Chinese (`zh-Hant`)**.
