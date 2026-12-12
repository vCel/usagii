# VS Code Theme Mapping & TextMate Scope Resolution

This document specifies how Usagii maps imported VS Code color themes (`colors` and `tokenColors`) onto Usagii's semantic design tokens (`packages/engine/src/theme/color-mapper.ts`) and resolves syntax highlighting styles (`packages/engine/src/theme/scope-resolver.ts`).

## 1. Mode Mapping & Built-in Fallbacks

Every VS Code theme declares a `uiTheme` (or `type`) that maps onto an Usagii appearance slot (`ThemeSlotKind`) and its same-mode built-in fallback theme (`BUILTIN_THEMES[builtinThemeForSlot(slotKind)]`):

| VS Code `uiTheme` | Usagii `ThemeSlotKind` | Built-in Fallback Theme |
| ----------------- | ---------------------- | ----------------------- |
| `vs`              | `light`                | `usagii-warm-light`     |
| `vs-dark`         | `dark`                 | `usagii-dark`           |
| `hc-black`        | `hc-dark`              | `high-contrast`         |
| `hc-light`        | `hc-light`             | `high-contrast`         |

Any Usagii token whose candidate VS Code keys are all missing or invalid falls back to the corresponding token value from the same-mode built-in theme.

## 2. `VSCODE_COLOR_MAPPING` Table

Keys in the **VS Code Keys (Priority Order)** column are evaluated left-to-right; the first key present in `colors` with a valid CSS hex value wins. All mapped colors are normalized via `parseCssColor` and `formatHexColor` (`#RRGGBB` when opaque, `#RRGGBBAA` when translucent).

| Usagii Token                  | VS Code Keys (Priority Order)                                                       | Role                                                    | Mode Fallback (`light` / `dark` / `hc-*`) |
| ----------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------- | ----------------------------------------- |
| `--ura-bg-canvas`             | `editor.background`                                                                 | Primary application canvas background                   | `#FCFBF9` / `#131214` / `#000000`         |
| `--ura-bg-surface`            | `sideBar.background`, `panel.background`, `editorWidget.background`                 | Secondary panel and sidebar surface background          | `#F3F1EC` / `#0D0C0E` / `#000000`         |
| `--ura-bg-elevated`           | `editorWidget.background`, `dropdown.background`, `menu.background`                 | Elevated popover, dropdown, and floating widget surface | `#FFFFFF` / `#1D1C20` / `#0D0D0D`         |
| `--ura-bg-subtle`             | `list.hoverBackground`, `editor.lineHighlightBackground`, `toolbar.hoverBackground` | Subtle hover and row highlight surface                  | `#F7F5F0` / `#17161A` / `#111111`         |
| `--ura-surface-frosted-bg`    | `notifications.background`, `quickInput.background`, `editorWidget.background`      | Translucent floating overlay surface (see note below)   | `#FCFBF9ED` / `#131214EF` / `#000000`     |
| `--ura-fg-primary`            | `editor.foreground`, `foreground`                                                   | Primary body and heading text color                     | `#181614` / `#F4F2EE` / `#FFFFFF`         |
| `--ura-fg-secondary`          | `sideBar.foreground`, `panelTitle.activeForeground`, `foreground`                   | Secondary label and chrome text color                   | `#433E38` / `#CBC5BC` / `#E5E5E5`         |
| `--ura-fg-muted`              | `descriptionForeground`, `editorLineNumber.foreground`, `tab.inactiveForeground`    | Muted helper text and metadata color                    | `#575049` / `#ADA79E` / `#CCCCCC`         |
| `--ura-fg-disabled`           | `disabledForeground`                                                                | Disabled control and inactive label text color          | `#9E968D` / `#5B5650` / `#949494`         |
| `--ura-border-subtle`         | `panel.border`, `sideBar.border`, `editorGroup.border`, `widget.border`             | Low-emphasis structural divider and container border    | `#26221D14` / `#F5F2EC14` / `#FFFFFF`     |
| `--ura-border-strong`         | `input.border`, `dropdown.border`, `contrastBorder`, `button.border`                | High-emphasis interactive control border                | `#787066` / `#908A82` / `#FFFFFF`         |
| `--ura-accent-solid`          | `button.background`, `activityBarBadge.background`, `progressBar.background`        | Primary solid accent fill for prominent actions         | `#E5A31A` / `#F5C451` / `#FF9E7D`         |
| `--ura-accent-solid-hover`    | `button.hoverBackground`, `button.background`                                       | Hover state fill for primary solid accent actions       | `#D19110` / `#F8D273` / `#FFB399`         |
| `--ura-accent-on-solid`       | `button.foreground`, `activityBarBadge.foreground`                                  | Foreground text and icon color on solid accent fills    | `#1B1508` / `#191408` / `#000000`         |
| `--ura-accent-fg`             | `textLink.foreground`, `textLink.activeForeground`, `button.background`             | Accent foreground color for links and emphasized text   | `#784A00` / `#F5C451` / `#FF9E7D`         |
| `--ura-accent-subtle`         | `list.activeSelectionBackground`, `editor.selectionBackground`                      | Subtle tinted accent surface for active selections      | `#FDF2D6` / `#2B2416` / `#26140F`         |
| `--ura-status-success-bg`     | `diffEditor.insertedTextBackground`, `merge.currentHeaderBackground`                | Success banner and badge background surface             | `#E8F5EE` / `#11251B` / `#000000`         |
| `--ura-status-success-fg`     | `terminal.ansiGreen`, `gitDecoration.addedResourceForeground`, `testing.iconPassed` | Success status text and icon foreground                 | `#146C43` / `#4ADE80` / `#75FFB0`         |
| `--ura-status-success-border` | `testing.iconPassed`, `terminal.ansiGreen`                                          | Success status container border                         | `#1E8A56` / `#299D69` / `#75FFB0`         |
| `--ura-status-info-bg`        | `inputValidation.infoBackground`, `peekViewEditor.background`                       | Informational banner and badge background surface       | `#EAF2FB` / `#111E2F` / `#000000`         |
| `--ura-status-info-fg`        | `editorInfo.foreground`, `notificationsInfoIcon.foreground`, `terminal.ansiBlue`    | Informational status text and icon foreground           | `#1B5EA6` / `#60A5FA` / `#8CC8FF`         |
| `--ura-status-info-border`    | `inputValidation.infoBorder`, `editorInfo.foreground`                               | Informational status container border                   | `#2D7CD1` / `#3B82CE` / `#8CC8FF`         |

**Frosted surface alpha rule (`--ura-surface-frosted-bg`):**

- In non-high-contrast slots (`light`, `dark`), opaque mapped colors are normalized with `CC` (80%) alpha so frosted surfaces retain translucency; already-translucent colors keep their alpha channel.
- In high-contrast slots (`hc-dark`, `hc-light`), `--ura-surface-frosted-bg` is forced opaque (`#RRGGBB`) to preserve legibility.

## 3. Safety Tokens & Planned WCAG-AA Recolourable Mapping (`R6`)

- **Current implementation:** Imported VS Code themes do not override Usagii's 12 `LOCKED_SAFETY_TOKENS` (`--ura-safety-warning-*`, `--ura-safety-error-*`, `--ura-safety-elevated-*`, `--ura-safety-focus-ring`), and safety-related VS Code keys (`errorForeground`, `editorWarning.foreground`, `focusBorder`, etc.) are logged in `ignoredSafetySourceKeys`.
- **Target spec (queued for batch implementation):** Replace hard-locking with **WCAG-AA contrast-clamped derivation** (`adjustForContrast` in `packages/shared/src/contrast.ts`, hue-preserving lightness clamping to ≥ 4.5:1 text and ≥ 3.0:1 border/focus), mapping `errorForeground`/`editorError.foreground`, `editorWarning.foreground`/`list.warningForeground`, and `focusBorder`, while also mapping/deriving the 7 currently unmapped `COLOR_TOKEN_VARS` (`--ura-diff-*`, `--ura-glass-floating-bg`, `--ura-element-fill-*`) and registering the 27 active tokens from Drift #9 (`--ura-element-opaque-*`, `--ura-role-*`). Built-in mode fallbacks remain the safety net for unparseable values.

## 4. Per-Key Validation (`R12`) & WCAG Contrast Evaluation (`R16`)

- **Per-key invalid color rejection (`R12`):** Every key in `colors` referenced by `VSCODE_COLOR_MAPPING` is validated with `parseCssColor` (`#RGB`, `#RGBA`, `#RRGGBB`, `#RRGGBBAA`). Invalid values (e.g., `not-a-color`, `rgb(...)`, malformed hex lengths) are recorded in `rejectedColorKeys` (sorted, deduplicated) and skipped so mapping falls through to the next candidate key or the same-mode built-in fallback. An invalid key never aborts the entire theme.
- **WCAG 2.1 AA contrast check (`R16`):** After mapping completes, `evaluateThemeContrast(tokens)` evaluates every pair in `REQUIRED_CONTRAST_PAIRS` (4.5:1 for text, 3:1 for UI borders/focus) and reports any violations in `failingAaPairs`.

## 5. TextMate `tokenColors` Specificity Rules (`R13`)

`createScopeResolver(rules, defaultForeground?)` resolves syntax token presentation (`foreground`, `bold`, `italic`, `underline`, `strikethrough`) against a scope stack `[outermost, ..., innermost]` following VS Code's `vscode-textmate` algorithm:

1. **Selector forms:** `rule.scope` may be omitted or empty (global default rule matching at depth `0` on every stack level), a comma-separated string, or an array of strings (each element may itself be comma-separated).
2. **Exclusions (`-`):** Clauses containing ` - <excluded>` are rejected if any exclusion selector matches as an ordered prefix-match subsequence anywhere in the scope stack.
3. **Descendant prefix matching:** A positive clause `s_1 s_2 ... s_k` matches when `s_k` prefix-matches the innermost (last) scope `scopeStack[N - 1]`, and `s_1 ... s_{k-1}` prefix-match ancestors in `scopeStack[0 ... N - 2]` in order. A scope `s` prefix-matches pattern `p` iff `s === p || s.startsWith(p + '.')`, with matched depth equal to the number of dot-separated segments in `p`.
4. **Specificity comparison:** Matching clauses are compared lexicographically by matched depth at `scopeStack[N - 1]` first, then walking outward through parent scopes `N - 2` down to `0` (`0` where a stack level is unconstrained). Deeper dotted prefixes win at the first differing stack level.
5. **Tie breaking:** Equal specificity at every stack level is broken by document order — the later rule in `tokenColors` wins.
6. **Independent property merging:** `foreground` (validated via `parseCssColor`) and `fontStyle` (`bold`, `italic`, `underline`, `strikethrough`; `""` explicitly clears all four flags) are resolved independently from the highest-specificity matching rule that defines each property. When no rule defines `foreground`, `defaultForeground` is used.
