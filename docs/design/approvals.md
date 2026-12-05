# Design Mock Approvals Log

## Tier Gate Order

Strict tier order: `1. tokens -> 2. primitives -> 3. appearance-panel`

## Gate Rule (`R2`)

No UI code for a tier may be committed before that tier's mock row below is marked `APPROVED` with an ISO approval date (`YYYY-MM-DD`) and the mock commit SHA recorded in git history. Any subsequent visual deviation from an approved mock requires updating the mock and obtaining re-approval before shipping the UI change.

## Approvals

> The mock files listed below live under `docs/design/mocks/`, which is local-only and not tracked in git. The paths are kept as a historical record of what was approved.

| Tier                 | Mock file                                           | Status   | Approved date | Mock commit SHA |
| -------------------- | --------------------------------------------------- | -------- | ------------- | --------------- |
| 1 (tokens)           | docs/design/mocks/tokens.html                       | APPROVED | 2026-11-21    | `05cfd7a`       |
| 1 (tokens)           | docs/design/mocks/tokens.html                       | APPROVED | 2026-11-21    | `9b7844a`       |
| 1 (tokens)           | docs/design/mocks/tokens.html                       | APPROVED | 2026-11-21    | `6cb7b3e`       |
| 2 (primitives)       | docs/design/mocks/primitives/button.html            | APPROVED | 2026-11-21    | `d4e7358`       |
| 2 (primitives)       | docs/design/mocks/primitives/input.html             | APPROVED | 2026-11-21    | `d4e7358`       |
| 2 (primitives)       | docs/design/mocks/primitives/select.html            | APPROVED | 2026-11-21    | `d4e7358`       |
| 2 (primitives)       | docs/design/mocks/primitives/checkbox.html          | APPROVED | 2026-11-21    | `d4e7358`       |
| 2 (primitives)       | docs/design/mocks/primitives/switch.html            | APPROVED | 2026-11-21    | `d4e7358`       |
| 2 (primitives)       | docs/design/mocks/primitives/list-virtual-row.html  | APPROVED | 2026-11-21    | `d4e7358`       |
| 2 (primitives)       | docs/design/mocks/primitives/tabs.html              | APPROVED | 2026-11-21    | `d4e7358`       |
| 2 (primitives)       | docs/design/mocks/primitives/segmented-control.html | APPROVED | 2026-11-21    | `d4e7358`       |
| 2 (primitives)       | docs/design/mocks/primitives/badge.html             | APPROVED | 2026-11-21    | `d4e7358`       |
| 2 (primitives)       | docs/design/mocks/primitives/tooltip.html           | APPROVED | 2026-11-21    | `d4e7358`       |
| 2 (primitives)       | docs/design/mocks/primitives/menu.html              | APPROVED | 2026-11-21    | `d4e7358`       |
| 2 (primitives)       | docs/design/mocks/primitives/sheet.html             | APPROVED | 2026-11-21    | `d4e7358`       |
| 2 (primitives)       | docs/design/mocks/primitives/dialog.html            | APPROVED | 2026-11-21    | `d4e7358`       |
| 3 (appearance-panel) | docs/design/mocks/appearance-panel.html             | APPROVED | 2026-11-21    | `6ac9e69`       |
