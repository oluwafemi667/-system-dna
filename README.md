# SYSTEM DNA

SYSTEM DNA turns a TypeScript repository into an evidence-backed map of how it works. Every function, file, class, route and relation in the graph points to the exact source lines that justify it, and every relation says how sure the analysis is: **resolved** (confirmed by the TypeScript checker), **inferred** (the relation exists, the target is a best determination, with a stated rule), or **unresolved** (kept, with the reason, never hidden). Nothing in the product is guessed, and the analyzed code is never executed.

Built for Kiroween 2026.

## What works

- **Analyzer** (`packages/analyzer`): TypeScript compiler API over a read-only copy of the repository. Imports, re-exports, dynamic imports, calls, interface-call inference, extends/implements, JSX component use, type references, Next.js app and pages routes with their handlers, in-tree workspace packages. Scored against hand-derived ground truth (`accuracy-lab/`); targets of 95% precision and recall are enforced in CI and have not been lowered.
- **Ingestion** (`packages/ingest`, `apps/extractor`, `packages/collector`): sandboxed extraction, secret redaction, job queue with leases, graph and source persistence.
- **Database** (`packages/db`): Postgres with forced row level security. The analyzer worker can only call lease-checked functions; snapshots are immutable once complete; graph integrity (evidence on every node and edge, edges point at real nodes) is enforced inside the database.
- **Read side** (`packages/store-read`): a restricted `sd_web_reader` role that sees only complete snapshots of projects an operator flagged `public_demo`.
- **Web app** (`apps/web`): Overview (provenance, completeness, tier inventory, why relations are unresolved), Explore (source with highlighted declaration), Graph (used by / uses, with tiers), API (routes, handlers, reach), Impact (reverse reachability with depth and the unresolved relations in scope), Inspector, command palette, keyboard navigation.
- **Assistant**: answers questions from stored graph facts and stored source lines only. The model must cite numbered evidence items; an answer that cites nothing, or cites something it was not given, is discarded. Needs `GEMINI_API_KEY`; without it the UI says so.

## Honest limits

- `node_modules` is never extracted, so calls into third-party packages often have no known type. They are reported as unresolved ("callee type is any"), not guessed. On this repository that is about 1,150 of 9,200 relations.
- The Data workspace does not detect tables or queries yet, and says so rather than inferring anything.
- Only TypeScript and JavaScript are analyzed.
- Untrusted repositories must not be processed until the isolation gate in `infra/isolation` has passed on Fly (see `docs/threat-model.md`).

## Run it

```bash
pnpm install
pnpm --filter @system-dna/web build
SD_READER_DATABASE_URL=postgres://sd_web_reader:...@host/db \
GEMINI_API_KEY=...            # optional, enables the assistant
SD_GEMINI_MODEL=...           # optional
pnpm --filter @system-dna/web start
```

Open `/a/<analysis id>/overview`. Without `SD_READER_DATABASE_URL` the app serves only the clearly labeled sample at `/sample/overview`, and the analysis API answers `503 not_configured`.

### Reproduce the demo data locally

The demo runs the real pipeline over this repository's own exported tree (trusted input):

```bash
rm -rf /tmp/demo-src && mkdir /tmp/demo-src && git archive HEAD | tar -x -C /tmp/demo-src
# as an unprivileged user (embedded PostgreSQL cannot run as root):
SD_DEMO=1 SD_DEMO_SHA=$(git rev-parse HEAD) pnpm --filter @system-dna/ingest exec vitest run src/demo-seed.test.ts
# the reader URL is written to /tmp/demo-db.txt; start the web app with it as SD_READER_DATABASE_URL
```

## Tests

`pnpm turbo run build typecheck lint test`, `pnpm --filter @system-dna/db test` (real PostgreSQL), `pnpm --filter @system-dna/web e2e` (Playwright, axe, visual baselines). See `docs/` for the specification-level reports, threat model and budgets.
