# M1 report: design system

Date: 2026-11-22. Status: complete, with the gaps listed at the end. M0 blockers are still open (see the last section). Nothing from M0 was rewritten.

## What exists
- `packages/design-tokens`: now also generates `theme.css`, the Tailwind 4 `@theme` block, from `tokens.ts`. Tailwind's default colors, radii, shadows and type sizes are cleared, so an off-system color or a radius above 6px cannot exist as a utility. A drift test fails if the committed file differs from the generator.
- `packages/ui`: 33 components on Radix primitives, Lucide through one `Icon` (the only file that imports Lucide, enforced by lint), no component outside the approved scale.
  - Actions and forms: Button (4 variants, 2 sizes, loading), IconButton, Field, Input, Select, Checkbox, Switch, Slider, SegmentedControl.
  - Data display: Badge, Tag, Kbd, Separator, StatusDot, TierBadge (resolved, inferred, unresolved as solid, dashed, dotted lines), NodeGlyph (6 shapes), EntityChip, PathLabel, SourceRef, KeyValueList, CodeBlock, StatTable, StageStrip.
  - Feedback: Skeleton, EmptyState, ErrorState, InlineProgress.
  - Overlays and navigation: Tooltip, Popover, Dialog, DropdownMenu, Tabs.
- `apps/web`: Next.js 16.4.6 app. `/design` shows color, graph palette, type scale, spacing, radius, shadow, motion, the icon set and every component state. Token values on that page are read from the token source, and contrast is computed live. `/` is an honest holding page. Fonts (Hanken Grotesk, JetBrains Mono) are self-hosted woff2 files, and a test proves no request leaves the origin.
- Wordmark with the pair glyph: two offset strokes joined by one crossbar, so it does not read as an "H".

## Results
| Check | Result |
|---|---|
| Token CSS generation and drift (design-tokens) | 35 tests pass |
| Component behavior (ui) | 32 tests pass. Mutation check: breaking aria-busy and a tier line style each made a test fail |
| State coverage manifest (web, vitest) | 34 tests pass. Mutation check: deleting one Button example fails the suite with the missing state named |
| Browser suite (Playwright, Chromium 1.63) | 20 of 20 pass, stable on a second run |
| axe (WCAG 2.0, 2.1, 2.2 AA and best practice) | 0 violations at 375, 768 and 1440 px, on `/design` and `/`, plus the open Select, Dialog, tooltip, popover and menu |
| Visual baselines | 32 screenshots: 8 sections at 3 widths, plus the open Select and Dialog |
| Horizontal overflow | none at 375, 768 or 1440 |
| Keyboard | skip link is the first stop, focus ring is 2px solid with a 2px offset, Dialog traps focus and returns it, Select works by keyboard |
| Typecheck, lint, production build | clean. `pnpm audit`: no known vulnerabilities |

Repository totals: 167 unit tests outside the database suite, 44 database tests (unchanged), 20 browser tests.

## Real defects axe and review found, and what changed
1. A Popover panel had no accessible name. `label` is now required.
2. Line numbers on a highlighted code line measured 2.76:1 on the accent-dim fill. They now use `text-1` (7.85:1). A token test records that text2 (4.05:1) and text3 (2.76:1) fail on that fill, so components must not use them there.
3. A permanently open popover stole focus on page load, which broke the skip link on that page. Forced-open overlays no longer take focus.
4. The first wordmark glyph looked like the letter H. Redrawn.
5. Forced focus drew rings on every tab or radio at once. It now shows one ring.

## Decisions to know about
- Hover, pressed and focus states on `/design` are forced with a `data-demo-state` attribute so all states are visible together. Real hover and focus work the same way everywhere else.
- Modal states (open Select, open Dialog) cannot stay open on a page. They are listed as interactive states, and the Playwright flows must cover each one. They do.
- `@playwright/test` is pinned to 1.63.0 because that matches the Chromium installed in this environment. The stack audit listed 1.65.1. Moving to 1.65.1 later means regenerating baselines.
- Example text on `/design` (paths, names, counts) is labeled as sample input for showing states. It is not analysis output, and the product never shows it.

## Deferred from the design strategy, with the milestone that adds each
Tree, CommandPalette, Breadcrumb, Toast, Sheet (M2); ContextMenu, GraphCanvas, GraphLegend, Minimap (M6); DataTable, Inspector, ImpactList (M7); SchemaTable, EndpointRow (M9, cut); CitationChip (M10, cut). The list is in `packages/ui/src/manifest.ts` and a test requires every entry to name a milestone.

## Remaining issues
1. **CI has never run.** A web job was added (build, Playwright, diff artifacts, actions pinned by SHA, `upload-artifact` v4.6.2 SHA verified). Visual baselines were generated on this sandbox's Linux Chromium and may differ on GitHub runners. If so, regenerate deliberately and do not loosen the threshold.
2. **No Stylelint rule yet.** The spec asked for CSS rules as well as ESLint. ESLint covers TSX and the token CSS is generated. Raw colors written by hand in a `.css` file would not be caught.
3. **Off-scale spacing is not linted.** Radius, raw color and emoji are enforced. Tailwind's spacing scale is still open to arbitrary values.
4. **Density setting** (compact, default, comfortable) has tokens but is not wired to a user setting. It lands with M2 settings if time allows.
5. **No light theme**, by design for v1.
6. **Not tested:** Safari and Firefox, a real screen reader, touch devices. Tests ran in Chromium.
7. `next build` was not verified on Vercel.

## M0 items still open (unchanged)
- The Supabase probe has not run on a real project. It blocks M3b, not M2.
- CI has not run on GitHub because the Claude app cannot see the repository yet. It blocks nothing before M3b except confidence.
- The Fly no-network test is a hard gate at the start of M3a.
