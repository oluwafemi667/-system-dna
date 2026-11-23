# M2 report: application shell

Date: 2026-11-22. Scope: M2 only. M3 has not been started.

## What was built
- **Enforcement.** Stylelint (no hex or color functions, radius cap, spacing allow-list, no `!important` except one scoped reduced-motion exception) and an ESLint `no-off-scale-spacing` rule covering Tailwind classes and CSS `padding`, `margin` and `gap`. Both have their own tests. Turning them on found real M1 violations (eight 6px spacings, one 40px gap, one `!important` block), which were fixed rather than exempted.
- **Five new components** (Tree, Breadcrumb, Toast, Sheet, CommandPalette), each with states in the coverage manifest, rendered on `/design`, and covered by unit and browser tests. The modal ones (Sheet, CommandPalette) are covered by Playwright flows.
- **The four-region workbench**: rail, context sidebar, canvas, inspector, plus top bar and status bar.
  - Rail with Overview, Explore, Graph, Data, API, Impact, and Projects and Settings at the bottom.
  - Top bar with project switcher, breadcrumb, palette trigger and honest status badge.
  - Sidebar is resizable by drag and by keyboard (a real `separator` with value attributes), clamped to 200 to 400 px, double-click resets, remembered.
  - Inspector shows one selection structure: identity, relations with evidence tier and reason, source, and disabled actions that say why they are disabled.
  - Command palette over entities and actions. Shortcuts: Ctrl or Cmd+K, `g` then `o e g d a i`, `[`, `]`, `/`, `?`, Esc. Plain keys are ignored while typing and inside modals.
  - Density setting (Compact 28, Default 32, Comfortable 40) drives tree row height.
  - Below 1024 px the rail becomes a bottom tab bar, the sidebar a left sheet, and the inspector a bottom sheet.
- **Routes**: `/projects`, `/settings`, `/p/[project]/[workspace]`, `/sample/[workspace]`. Unknown workspace is a real 404. A project id not in the browser's list gets a not-found state.

## Honesty about data
- **No analysis exists.** A project you add is a local reference only: nothing is fetched, cloned or sent. Its workspaces say "has not been analyzed", the pipeline strip shows five stages at "Not started".
- **Sample data** is a hand-written fixture (`apps/web/shell/sample-fixture.ts`): a small invented billing app, with every edge carrying evidence and covering resolved, inferred and unresolved tiers. It appears only under `/sample`, behind a persistent "Sample data" note and badge. A unit test validates every sample edge against the graph-model `EdgeSchema`.
- Graph and Impact say they are not built. Show impact and Ask about this are disabled with the reason printed beside them.
- Projects and preferences live in localStorage only. If storage is blocked or corrupt, the app keeps working and says so (both are browser-tested).

## Test results
| Suite | Result |
|---|---|
| web (vitest: shell logic plus design coverage) | 100 pass (37 existing, 63 new) |
| ui | 53 pass (50 existing plus 3 new) |
| config 35, design-tokens 35, graph-model 11, shared 19, bench 4, authz 12 | all pass |
| db (real PostgreSQL, non-root user) | 44 pass. **The db package did not change in M2, and this run used the copy from M1**, so it shows nothing new |
| Playwright (Chromium) | 47 pass: 22 design-system, 25 shell. All axe scans at WCAG 2.2 AA plus best-practice report zero violations, on desktop and 375 px |
| typecheck, lint (ESLint and Stylelint), build | clean, 32 of 32 turbo tasks |
| `pnpm audit` | no known vulnerabilities |

## Defects the browser tests found, and what changed
1. The `ui` package had no `"use client"` anywhere. It only broke once a server page imported its barrel. Fixed in the interactive modules.
2. `Select` had no way to give it an accessible name. Added a `label` prop.
3. `EmptyState` always rendered an `h3`, which broke heading order. Added `headingLevel`.
4. Toasts sat outside any landmark. They are now in a labeled region.
5. `/design` rendered four identically named Breadcrumb landmarks (introduced earlier in M2). Each demo now has its own name.
6. The resize handle sat outside any landmark. It now lives inside the sidebar.
7. A compact tier badge showed only a dash. The inspector now prints the tier name.

## Not done, and limits
- **CI has still never run.** GitHub access to `oluwafemi667/system-dna` is not granted, so the visual baselines come from this sandbox's Chromium and may differ in CI.
- Browser tests ran in Chromium only. Safari and Firefox are untested.
- No authentication. It waits for the Supabase project (M3b gate). The project list is per-browser, not per-user.
- Selection is not in the URL, so a selected entity is lost on reload and cannot be linked.
- If the window grows past 1024 px while a mobile sheet is open, the sheet stays open until closed.
- The Stat table's detail column is cramped on a 375 px screen.
- Still open from M0: Supabase probe on a real project (gate M3b), CI run, Fly no-network test (gate M3a).

## Screenshots (docs/m2-screenshots)
sample-overview, sample-inspector, palette-search, projects-empty, projects-list, project-overview-not-analyzed, settings, phone-overview, phone-sidebar-sheet.
