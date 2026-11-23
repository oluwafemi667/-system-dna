# Performance budgets and calibration

Status date: 2026-11-21. Budgets below are the targets from spec section 14.3, unchanged. Changing one requires an entry in the change log at the bottom with the measured evidence.

## Honest status
Only one stage has been measured so far: reading and parsing (syntax only) every TypeScript and JavaScript file. Everything else is still a target.

## First baseline: syntax-only parse
Command: `pnpm --filter @system-dna/bench bench -- <repo-dir>...` (runs `node src/parse-baseline.ts`).
Machine: 2 vCPU, 8 GB, Node 22.23.5, TypeScript 6.0.2 (bundled by ts-morph). The spec's reference worker is 4 vCPU, so these numbers are on weaker hardware. Single run each, not repeated, so treat them as order of magnitude.

| Repository (pinned commit in `repos.lock.json`) | Files parsed | Lines | Wall time | Files per second | Peak RSS |
|---|---|---|---|---|---|
| nextjs-subscription-payments | 56 | 4,083 | 102 ms | 548 | 147 MB |
| nextjs-saas-starter | 42 | 3,643 | 47 ms | 899 | 152 MB |
| documenso | 2,349 | 315,183 | 1.56 s | 1,507 | 174 MB |
| midday | 2,027 | 351,143 | 1.04 s | 1,959 | 181 MB |
| cal.com | 5,028 | 555,715 | 2.15 s | 2,343 | 333 MB |
| formbricks | 6,481 | 1,103,075 | 3.69 s | 1,756 | 336 MB |

Counts include `.js`, `.jsx` and `.mjs` files and exclude `.d.ts`, so they differ slightly from the TypeScript-only counts in the lock file.

What this tells us:
- Reading and parsing is cheap: a 1.1 million line repository parses in under 4 seconds and about 340 MB. The 20:1 extraction cap and the 60 s, 5 min and 20 min analysis budgets will be decided by type resolution, not by parsing. That is the first thing M4 must measure.
- Parse memory grows roughly with repository size but stays far below the 6 GB analyzer budget. Type checking will not.
- One file in the Vercel starter reported a syntax error. It is `types_db.ts`, which is UTF-16LE with a byte order mark, not a real syntax error. The baseline reads files as UTF-8, so the extractor and analyzer need explicit encoding handling.

## Size classes against the corpus
Spec classes: S up to 500 files and 50k lines, M up to 5,000 files and 500k lines, L up to 25,000 files and 2.5M lines.

| Repository | Class by the spec's rule |
|---|---|
| Vercel starter, saas-starter | S |
| documenso, midday | M |
| cal.com (5,037 files, 550k lines) | L, marginally over M |
| formbricks (6,408 files, 1.09M lines) | L |

The corpus has no repository in the upper half of class L and none in XL. The scale tests in M12 will need a synthetic generator for those classes, shown only in the lab and never as product data.

## Targets (unchanged from spec 14.3), with measurement status

| Area | Target | Measured |
|---|---|---|
| Analysis wall time S / M / L | under 60 s / 5 min / 20 min | not measured (M4) |
| Control worker RSS | under 512 MB | not measured (M3b) |
| Analyzer peak memory on L | under 6 GB | not measured (M4); parse-only is about 340 MB |
| Extraction on M | under 20 s | not measured (M3a) |
| Queue wait, concurrency, fair share | under 30 s, 2 jobs per user | not measured (M3b) |
| Graph server queries | 150 ms, 500 ms, 1 s | not measured (M6, M7) |
| Graph client frame rate and memory | 60 fps at 5,000 nodes, 500 MB at 20,000 | not measured (M6) |
| Search | under 150 ms palette, under 100 ms server | not measured (M2, M5) |
| AI retrieval and answer | 800 ms, 2.5 s to first token, 15 s | not measured (M10) |
| Web vitals and bundle budgets | LCP 2.0 s, INP 200 ms, CLS 0.05, 200 KB shell | not measured (M2) |

## Harness
`accuracy-lab/bench` provides `measure()` (wall time, peak RSS, heap delta) and `checkBudget()` (returns the list of breaches). 4 tests pass. It is a skeleton: no CI regression gate yet, no repeated runs, no percentile reporting.

## Change log
None. No budget has been changed.
