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
| `--ura-bg-canvas`             | `editor.background`                                                                 | Primary application canvas background                   | `#FAF8F5` / `#141312` / `#000000`         |
| `--ura-bg-surface`            | `sideBar.background`, `panel.background`, `editorWidget.background`                 | Secondary panel and sidebar surface background          | `#F3EFEA` / `#1D1B19` / `#000000`         |
| `--ura-bg-elevated`           | `editorWidget.background`, `dropdown.background`, `menu.background`                 | Elevated popover, dropdown, and floating widget surface | `#FFFFFF` / `#262320` / `#000000`         |
| `--ura-bg-subtle`             | `list.hoverBackground`, `editor.lineHighlightBackground`, `toolbar.hoverBackground` | Subtle hover and row highlight surface                  | `#EAE4DC` / `#302C28` / `#121212`         |
| `--ura-surface-frosted-bg`    | `notifications.background`, `quickInput.background`, `editorWidget.background`      | Translucent floating overlay surface (see note below)   | `#FAF8F5CC` / `#1D1B19CC` / `#000000`     |
| `--ura-fg-primary`            | `editor.foreground`, `foreground`                                                   | Primary body and heading text color                     | `#1F1B18` / `#F5F2EE` / `#FFFFFF`         |
| `--ura-fg-secondary`          | `sideBar.foreground`, `panelTitle.activeForeground`, `foreground`                   | Secondary label and chrome text color                   | `#4A433C` / `#C9C2B9` / `#FFFFFF`         |
| `--ura-fg-muted`              | `descriptionForeground`, `editorLineNumber.foreground`, `tab.inactiveForeground`    | Muted helper text and metadata color                    | `#5E554D` / `#A89F95` / `#E0E0E0`         |
| `--ura-fg-disabled`           | `disabledForeground`                                                                | Disabled control and inactive label text color          | `#8C8278` / `#6E665E` / `#949494`         |
| `--ura-border-subtle`         | `panel.border`, `sideBar.border`, `editorGroup.border`, `widget.border`             | Low-emphasis structural divider and container border    | `#CFC7BD` / `#38332E` / `#FFFFFF`         |
| `--ura-border-strong`         | `input.border`, `dropdown.border`, `contrastBorder`, `button.border`                | High-emphasis interactive control border                | `#786E65` / `#8A8077` / `#FFFFFF`         |
| `--ura-accent-solid`          | `button.background`, `activityBarBadge.background`, `progressBar.background`        | Primary solid accent fill for prominent actions         | `#A83E20` / `#E06D4C` / `#FF9E7D`         |
| `--ura-accent-solid-hover`    | `button.hoverBackground`, `button.background`                                       | Hover state fill for primary solid accent actions       | `#8F3319` / `#EB8265` / `#FFB499`         |
| `--ura-accent-on-solid`       | `button.foreground`, `activityBarBadge.foreground`                                  | Foreground text and icon color on solid accent fills    | `#FFFFFF` / `#141312` / `#000000`         |
| `--ura-accent-fg`             | `textLink.foreground`, `textLink.activeForeground`, `button.background`             | Accent foreground color for links and emphasized text   | `#96351A` / `#F08A6C` / `#FF9E7D`         |
| `--ura-accent-subtle`         | `list.activeSelectionBackground`, `editor.selectionBackground`                      | Subtle tinted accent surface for active selections      | `#FCEBE5` / `#362019` / `#000000`         |
| `--ura-status-success-bg`     | `diffEditor.insertedTextBackground`, `merge.currentHeaderBackground`                | Success banner and badge background surface             | `#E7F5EC` / `#132B1E` / `#000000`         |
| `--ura-status-success-fg`     | `terminal.ansiGreen`, `gitDecoration.addedResourceForeground`, `testing.iconPassed` | Success status text and icon foreground                 | `#165B33` / `#75DFA0` / `#75FFB0`         |
| `--ura-status-success-border` | `testing.iconPassed`, `terminal.ansiGreen`                                          | Success status container border                         | `#287D4B` / `#3CA868` / `#75FFB0`         |
| `--ura-status-info-bg`        | `inputValidation.infoBackground`, `peekViewEditor.background`                       | Informational banner and badge background surface       | `#E8F1FA` / `#132438` / `#000000`         |
| `--ura-status-info-fg`        | `editorInfo.foreground`, `notificationsInfoIcon.foreground`, `terminal.ansiBlue`    | Informational status text and icon foreground           | `#154B80` / `#85C2FF` / `#8CC8FF`         |
| `--ura-status-info-border`    | `inputValidation.infoBorder`, `editorInfo.foreground`                               | Informational status container border                   | `#2566A8` / `#4790DB` / `#8CC8FF`         |

**Frosted surface alpha rule (`--ura-surface-frosted-bg`):**

- In non-high-contrast slots (`light`, `dark`), opaque mapped colors are normalized with `CC` (80%) alpha so frosted surfaces retain translucency; already-translucent colors keep their alpha channel.
- In high-contrast slots (`hc-dark`, `hc-light`), `--ura-surface-frosted-bg` is forced opaque (`#RRGGBB`) to preserve legibility.

## 3. Non-Overridable Safety Tokens (`R6`)

Imported VS Code themes **never** override Usagii's 12 locked safety tokens (`LOCKED_SAFETY_TOKENS`). Regardless of what keys a theme supplies (such as `editorWarning.foreground`, `editorError.foreground`, `inputValidation.errorBackground`, or `focusBorder`), these tokens always retain their same-mode built-in values:

- **Warning:** `--ura-safety-warning-bg`, `--ura-safety-warning-fg`, `--ura-safety-warning-border`
- **Error / Destructive:** `--ura-safety-error-bg`, `--ura-safety-error-fg`, `--ura-safety-error-border`, `--ura-safety-error-solid`, `--ura-safety-error-on-solid`
- **Elevated / Privileged Risk:** `--ura-safety-elevated-bg`, `--ura-safety-elevated-fg`, `--ura-safety-elevated-border`
- **Keyboard Focus Indicator:** `--ura-safety-focus-ring`

**Rationale:** Safety-critical signals (destructive confirmations, elevated-permission prompts, warnings, errors, and keyboard focus rings) must remain unmistakable and WCAG 2.1 AA compliant even when a user imports an arbitrary community theme. Any safety-related VS Code keys present in the imported theme are recorded in `ignoredSafetySourceKeys` (sorted, deduplicated) for diagnostics and ignored during mapping.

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
