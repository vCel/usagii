---
version: 1
slug: "packages-ui-src-appshell-tsx"
primary_target: "packages/ui/src/AppShell.tsx"
related_targets: ["packages/ui/src/pages/AppearancePanel.tsx"]
---

# Settings hub

Scope: the Settings modal (all seven sections). Visitor mode: Operate. Audience: the author (sole daily user until M10), configuring something occasionally then leaving. Task: find a setting fast, change it, see it applied. Constraints: keep every existing control, label, i18n key and ARIA role; four locales; WebView2 panes hide under the modal; Reduce motion / High contrast / Reduce transparency respected. User pins: vertical tabs on the left, search ABOVE the tabs, and (2026-11-27, superseding "new look") stay on theme with the app design: the binder structure and signature move are rendered only with the app's existing tokens, radii, controls and motion. (The binder structure itself is superseded on 2026-11-28, see Direction contract; the token, radius, control and motion constraints still apply.)

## Direction contract

Approved reference for Conductor track `settings-modal-redesign_20261128` (spec R1–R7, plan P1–P4; track records are local-only, not tracked in git).

THESIS: Settings is one shared two-column modal: grouped, labelled icon navigation beside a single page with one header and one close affordance. Numbered dividers and colour bands are retired.

OWN-WORLD: The app's own world: a `--ura-bg-surface` rail (`228px`), a `--ura-bg-canvas` sheet (`16px` radius, `1px` `--ura-border-subtle` edge), `8px` navigation rows, a pill search field, Inter, and the existing springs and easing. The active row takes a `--ura-accent-subtle` fill and heavier weight; state is never colour alone.

STORY: The visitor types in search or picks an icon row under a group heading, lands on a page whose header names the section, changes a value and sees it apply.

FIRST VIEWPORT: Desktop: a 980 × 720 frame, constrained by the viewport. Left: optional search pill, then grouped, labelled icon rows (group headings in small caps). Right: a `54px` header with the section label and description, then an independently scrolling body of bordered property groups.

NARROW: Under a `640px` container width the navigation collapses behind a disclosure that shows the active section name; the page stays visible.

FORM: Grouped, labelled icon navigation (approved reference, spec R2). Status: navigation primitives are in source (S1.2); AppShell wiring and checkpoint P1 are pending.

SUPERSEDED: The binder direction of 2026-11-27 (numbered index dividers, per-section `--ura-section-1` … `--ura-section-7` colour bands, "position 4 of 7" seed 543414ca8f45e947) is retired. It is kept here as history only; do not build from it.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
