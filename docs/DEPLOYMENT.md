# Deployment and demo setup

Two supported modes. Both serve only data produced by the analyzer. Neither processes a new repository in the browser.

| Mode | What it needs | Use it for |
|---|---|---|
| **A. Static demo bundle** | A host for the Next.js app (Vercel or any Node 22 host). No database. | The Devpost demo and the public link. |
| **B. Database-backed** | A PostgreSQL database with migrations 0001 to 0005, the `sd_web_reader` role, analyses written by the ingestion worker. | Real use after the isolation gate. |

Status: **neither mode has been deployed from this session** (no hosting or database credentials). Everything below was verified locally: the production build was started with `SD_DEMO_DATA_DIR` only, and with a restricted database reader, and served real analysis data over HTTP with zero console or CSP errors.

## Mode A: static demo bundle (recommended for submission)

The repository already contains `apps/web/demo-data/`: an export of two analyses (this repository at a pinned commit, and the hand-written `data-access-fixture`). The bundle holds the graph, the evidence and the redacted source text the product shows.

Vercel:
1. Import the GitHub repository. Set **Root Directory** to `apps/web`. Framework preset: Next.js.
2. Build command: `cd ../.. && pnpm install --frozen-lockfile && pnpm turbo run build --filter=@system-dna/web...` (or let Vercel run the root install and use the same filter). Output: default.
3. Environment variables: `SD_DEMO_DATA_DIR=./demo-data`. Optional: `GEMINI_API_KEY` and `SD_GEMINI_MODEL` to enable the assistant.
4. Deploy and open `/a/<analysis id>/overview`. The ids are in `apps/web/demo-data/index.json`. `/api/analyses` lists them.

Any Node host: `pnpm --filter @system-dna/web build` then `SD_DEMO_DATA_DIR=./demo-data pnpm --filter @system-dna/web start`.

Vercel Hobby is for non-commercial use only (see `docs/cost-and-accounts.md`). A hackathon demo is a judgement call; check the terms yourself.

### Regenerating the bundle
The bundle is an export of what the restricted reader can see. To rebuild it from fresh analyses:
```
# 1. export the trusted tree and pass it through the real secret scanner
rm -rf /tmp/demo-src /tmp/demo-red /tmp/demo-fx && mkdir /tmp/demo-src /tmp/demo-fx
git archive HEAD | tar -x -C /tmp/demo-src
cp -r accuracy-lab/fixtures/data-access/. /tmp/demo-fx/
node packages/ingest/scripts/redact-tree.mjs /tmp/demo-src /tmp/demo-red   # skips generated demo-data and files over 5 MiB
# 2. analyze and persist (embedded PostgreSQL, run as a NON-root user); writes the reader URL to /tmp/demo-db.txt, stays up 25 min
SD_DEMO=1 SD_DEMO_SHA=$(git rev-parse HEAD) SD_DEMO_FX=/tmp/demo-fx pnpm --filter @system-dna/ingest exec vitest run src/demo-seed.test.ts
# 3. in another shell, while step 2 is running
pnpm --filter @system-dna/store-read build
SD_READER_DATABASE_URL="$(head -1 /tmp/demo-db.txt)" node packages/store-read/scripts/export.mjs apps/web/demo-data
```
This uses the real analyzer, persistence and read layer. It does **not** use the sandboxed extractor: the input is this repository, which is trusted, and the secret scanner is applied by `redact-tree.mjs` (it redacted 23 secret-shaped strings in this repository's own test fixtures, by type only). It must not be used for third-party code.

## Mode B: database-backed

1. Create the database (Supabase or any PostgreSQL 16+). Connect as the owner and apply, in order: `packages/db/migrations/0001_authz_spike.sql` through `0005_table_nodes.sql`.
2. Set passwords for the two login roles the migrations create (they are created without passwords): `ALTER ROLE sd_worker WITH PASSWORD '...'` and `ALTER ROLE sd_web_reader WITH PASSWORD '...'`. Use a session-mode connection (port 5432), not a transaction pooler.
3. Flag the projects that may be shown publicly: `UPDATE public.projects SET public_demo = true WHERE id = '...'`. Only public repositories may be flagged.
4. Set `SD_READER_DATABASE_URL` to the `sd_web_reader` connection string in the web host. It is the only database credential the web app ever holds.
5. Ingestion (writing analyses) uses `sd_worker` through `packages/ingest`. **There is no deployed worker, no GitHub App and no repository submission screen in this submission.** Do not accept untrusted repositories until the isolation gate has passed (below).

## Gates that must pass before untrusted repositories

- **Fly isolation gate** (T1, T2 in `docs/threat-model.md`). Needs a Fly organization: `infra/isolation/fly-test.sh --org <org>`. It verifies that a Machine can run with no network and that the confinement holds. Also build the extractor image: `docker build -f apps/extractor/Dockerfile -t sd-extractor .` (never built so far) and pin the base image digest.
- **Supabase probe.** Needs a throwaway Supabase project: `cd packages/db && SUPABASE_DB_URL='<session pooler string, port 5432>' pnpm probe`, then paste the full output. Remaining requirements it will settle: custom roles with `WITH SET` on PostgreSQL 16+, `FORCE ROW LEVEL SECURITY` and `SECURITY DEFINER` behaviour on Supabase, and the PUBLIC execute revoke. Not covered by the probe and still open: exposure of our tables through PostgREST and Realtime (RLS must stay on), pg-boss on Supabase, and Fly to Supabase connectivity (IPv6 direct versus pooler).

## Secrets
Nothing secret is committed. `.env.example` lists names only. The assistant key and database URLs belong in the host's secret store. The demo bundle was scanned for secret-shaped strings after redaction (none found).
