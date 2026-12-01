# Devpost submission: SYSTEM DNA

Paste-ready. Screenshots are in `docs/devpost-assets/` (1-overview, 2-explore, 3-graph, 4-impact, 5-api, 6-data), captured from the running app on real analyzed data.

## Tagline
See how a codebase really works, with the receipts.

## Inspiration
Architecture diagrams lie because nobody can check them. We wanted a map that is built from the code itself, where every connection points at the exact lines that justify it, and where the tool says plainly what it could not work out.

## What it does
SYSTEM DNA analyzes a TypeScript or JavaScript repository and builds a graph of its files, functions, classes, types, routes and data tables. Every node and relation carries evidence (file, line range, rule, analyzer version) and a confidence tier:

- **resolved**: confirmed by the TypeScript type checker
- **inferred**: the relation exists but the target is a best determination, with the rule stated
- **unresolved**: kept in the graph with the reason, never hidden

You explore it in six workspaces: Overview (provenance, completeness, tier inventory, why relations are unresolved), Explore (source with the declaration highlighted), Graph (what uses an entity and what it uses), API (routes, handlers, and how far they reach), Data (tables and who reads or writes them) and Impact (what depends on this, with the unresolved relations that make the answer a lower bound). An Inspector shows evidence for any selection. An assistant answers questions about an entity only from stored evidence, and its answer is discarded unless it cites evidence it was actually given.

## What is real in the demo
The live demo serves two real analyses: **this repository** (297 files, 1,368 graph nodes, 9,875 relations: 8,700 resolved, 28 inferred, 1,147 unresolved, 12 detected routes) and a small hand-written **data-access fixture** that shows the Data workspace (2 tables, 3 inferred accesses). They were produced by the real analyzer and persisted through the real database layer. The demo is read-only: there is no public "analyze my repository" screen yet, because untrusted code must not be processed until the isolation gate has been run.

## How we built it
```
repo tarball -> sandboxed extractor (limits, redaction, no network) -> immutable snapshot
             -> TypeScript analyzer (restricted read-only host, never runs repo code)
             -> evidence-backed graph in PostgreSQL (forced RLS, lease-checked worker functions,
                integrity enforced inside the database)
             -> restricted read-only role (complete snapshots of public_demo projects only)
             -> Next.js 16 / React 19 app, custom design system, evidence-grounded assistant (Gemini)
```
Highlights:
- The analyzer is scored against hand-derived ground truth in 13 fixtures (barrels, cycles, aliases, generics, dynamic imports, JSX, Next.js routes, workspaces, data access). Targets are a fixed 95% precision and recall and were never lowered.
- Impact analysis is reverse reachability whose tier is the weakest edge along the strongest path, and it reports unresolved relations in scope instead of pretending completeness.
- Security by construction: the analyzed code is never executed, secrets are redacted before anything is stored, the web app can only read through a role that row level security limits to public demo snapshots, and a security-header and CSP policy is in place.
- About 760 automated tests: analyzer, 124 real-PostgreSQL tests, web unit and API tests, Playwright end-to-end, axe accessibility audits, visual baselines.

## Challenges
Honesty is expensive. Without `node_modules` the types of third-party packages are unknown, so 1,147 relations in our own repository are unresolved ("callee type is any"). We show them with the reason instead of guessing. Cross-package calls inside a monorepo initially looked external; resolving workspace packages to their in-tree source fixed that without executing anything. Our first demo seeding bypassed secret scanning and would have published scanner-test dummy tokens in source text; we found it in review and rebuilt the seeding path through the real scanner.

## Accomplishments
A graph where a reviewer can click any relation and see the lines behind it, an Impact view that admits its own blind spots, and an assistant that cannot show an uncited answer.

## What we did not finish (stated plainly)
- No public repository submission flow, GitHub App or deployed worker.
- The Fly no-network isolation gate and the Supabase probe have **not** been run. Untrusted repositories must not be processed until they pass.
- The assistant is fully tested with a fake model but has not been run against a real Gemini key.
- Data detects only literal-table query-builder calls (always shown as inferred). Raw SQL and ORMs are not detected.
- CSP allows inline scripts (Next bootstrap); nonce hardening is planned.

## What's next
Run the isolation gate, add repository submission, load installed package types to cut the unresolved count, broaden data detection, more languages.

## Built with
TypeScript, Next.js, React, Tailwind CSS, PostgreSQL, Gemini API, Playwright, Vitest, axe.

## Demo script (about 3 minutes)
Open `/a/<id>/overview` for the repository analysis (ids: `apps/web/demo-data/index.json`).
1. **Overview** (20 s): repository at a pinned commit, completeness, tier inventory. Point at "Why relations are unresolved" and the note about package types.
2. **Explore** (20 s): search `analyze.ts`, open it, the source loads with the declaration highlighted.
3. **Graph** (30 s): select `analyzeTree`. "Used by" on the left, "Uses" on the right. Show a dotted inferred relation and a dashed unresolved one with its reason.
4. **API** (20 s): a route, its handler, "reaches N functions within 3 calls; M calls could not be followed".
5. **Impact** (40 s): select `analyzeTree`, change depth, read the lower-bound note.
6. **Data** (20 s): switch to the fixture analysis; tables `users` and `posts`, who reads and writes, tier "Inferred" with the source line.
7. **Inspector and assistant** (30 s): select an entity, "Ask about this". With a `GEMINI_API_KEY` configured the answer appears with citations you can check; without one the panel says it is not configured. Do not claim more than you show.
