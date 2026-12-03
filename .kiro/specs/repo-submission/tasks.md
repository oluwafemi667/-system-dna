# Tasks: Public Repository Submission Flow

Ordered by dependency. Each task lists which requirements it satisfies and what must be done before it can start.

---

## Task 1 — Extend the Reader interface and store-read implementations

**Satisfies:** R6.1, R6.3, R6.4, R7.3

**Depends on:** nothing

Add two methods to the `Reader` interface in `packages/store-read`:

```ts
getJobStatus(jobId: string): Promise<JobStatusResult | null>
listProjectStatuses(): Promise<ProjectStatusSummary[]>
```

Where:
```ts
type JobStatusResult = {
  status: 'queued' | 'claimed' | 'ready' | 'failed' | 'cancelled' | 'poison';
  stage: string | null;
  snapshotId?: string;
  errorCode?: string;
};

type ProjectStatusSummary = {
  id: string;
  latestJobId?: string;
  latestJobStatus?: JobStatusResult['status'];
  latestSnapshotId?: string;
};
```

Implement in `createReader` (Postgres): query the jobs table using only columns the `sd_web_reader` role can see. The file-based reader (`createFileReader`) returns `null` / `[]`.

Write unit tests for the new methods against the existing test database setup in `packages/db/src/reader.test.ts`.

---

## Task 2 — Additive database migration: reader queries

**Satisfies:** R6.4, R7.3

**Depends on:** Task 1 (to know exactly which columns are needed)

Add `packages/db/migrations/0003_submission_flow.sql`. Contents:

- A view or SQL function `sd_job_status_for_reader` that returns `(job_id, status, stage, snapshot_id, last_error_code)` per job. Grant `SELECT` (or `EXECUTE`) to `sd_web_reader`. Columns `lease_hash`, `claimed_by`, `lease_expires_at`, `stage_failures` must not appear.
- A view `sd_project_status_for_reader` that joins `projects`, `ingestion_jobs` (latest per project), and `snapshots` (latest complete per project).
- A `create_or_get_project(owner text, name text, repo_id bigint) RETURNS uuid` SECURITY DEFINER function callable by the worker role. If a project row for `(owner, name)` already exists, return its ID; otherwise insert and return the new ID.

Add migration tests to `packages/db/src/ingestion.test.ts` covering:
- The reader cannot read restricted columns through the new view.
- `create_or_get_project` is idempotent.

---

## Task 3 — Worker DB helper in the web app

**Satisfies:** R3.3, R3.4

**Depends on:** nothing

Create `apps/web/server/worker-db.ts`. It:
- Reads `SD_WORKER_DATABASE_URL` from `process.env`.
- Returns a postgres client (using the same library already in `packages/db`) or `null`.
- Is server-only (no `"use client"`).
- Exposes a `getWorkerDb()` function following the singleton pattern of `reader.ts`.

No tests at this layer (the integration is covered by Task 5's route tests).

---

## Task 4 — `POST /api/submit` route

**Satisfies:** R2.1–R2.6, R3.1–R3.6, R4.1–R4.2, R8.1–R8.6

**Depends on:** Task 2 (migration), Task 3 (worker DB)

Create `apps/web/app/api/submit/route.ts`.

Implementation steps match the design document section "apps/web/app/api/submit/route.ts" exactly. Key points:
- Zod-validate `{ url: string }` before any I/O.
- Check `SD_ISOLATION_VERIFIED`.
- Call the GitHub public API for repo metadata and HEAD SHA with a 10-second timeout.
- Use `getWorkerDb()` to call `create_or_get_project` and `create_ingestion_job`.
- Use `IngestQueue.enqueue` with `SD_INGEST_CAPABILITY_SECRET`.
- Return 200 `{ jobId, projectId }` or `{ jobId: null, projectId, snapshotId }`.

Write tests in `apps/web/app/api/submit/route.test.ts` using MSW (or `fetchImpl` injection) to stub the GitHub API. Cover:
- Valid submission → job created, returns `jobId`.
- Repository not found → 404 with correct message.
- Rate limited → 503 with correct message.
- Isolation gate not set → 503.
- Worker DB not configured → 503.
- Duplicate submission for same SHA → returns `snapshotId` immediately.
- Zod validation failure → 400.

---

## Task 5 — `GET /api/jobs/[jobId]` route

**Satisfies:** R6.1–R6.4

**Depends on:** Task 1

Create `apps/web/app/api/jobs/[jobId]/route.ts`.

- Validate `jobId` as UUID.
- Call `reader.getJobStatus(jobId)`.
- Return `{ status, stage, snapshotId?, errorCode? }` or 404.

Write tests in `apps/web/app/api/jobs/[jobId]/route.test.ts` with a stubbed reader. Cover all status values and the not-found case.

---

## Task 6 — `GET /api/projects` route

**Satisfies:** R7.3

**Depends on:** Task 1

Create `apps/web/app/api/projects/route.ts`.

- Call `reader.listProjectStatuses()`.
- Return `{ projects: ProjectStatusSummary[] }`.
- Return 503 when no reader is configured.

Write tests with a stubbed reader.

---

## Task 7 — Job status page

**Satisfies:** R5.1–R5.8, R10.1–R10.4

**Depends on:** Task 5

Create `apps/web/app/(app)/jobs/[jobId]/page.tsx`.

This is a client component. Implement the polling loop, visibility-change pause, error counting, and redirect logic described in the design document.

Stage-to-label mapping:
```ts
const STAGE_LABEL: Record<string, string> = {
  queued: 'Queued',
  fetching: 'Fetching',
  extracting: 'Extracting',
  analyzing: 'Analyzing',
  persisting: 'Saving',
};
```

Error-code-to-sentence mapping for terminal states:

| code pattern | sentence |
|---|---|
| `fetch_bad_ref` / `fetch_bad_repo` | "The repository URL could not be resolved." |
| `fetch_too_large` | "The repository is too large to analyze (over 250 MB compressed)." |
| `fetch_timeout` / `fetch_idle_timeout` | "GitHub did not respond in time. Try again." |
| `fetch_http_error` | "GitHub returned an unexpected error. Try again." |
| `fetch_repo_mismatch` | "The repository was renamed or transferred. Submit it again." |
| `analyze_*` | "Analysis encountered an error. The result may be partial." |
| `cancelled` | "Analysis was cancelled." |
| `poison` | "Analysis failed repeatedly and was stopped." |
| anything else | "Analysis failed. Try again." |

Accessibility: wrap the stage label and progress in `<div role="status" aria-live="polite">`. Use an existing spinner or indeterminate progress component from `@system-dna/ui`.

Write tests in `apps/web/app/(app)/jobs/[jobId]/page.test.tsx` using the existing vitest + jsdom setup. Cover:
- Renders stage labels correctly as status changes.
- Navigates to `/a/.../overview` on `ready`.
- Shows error state on terminal status.
- Stops polling after 5 consecutive network failures.

---

## Task 8 — Update the Projects page

**Satisfies:** R1.3, R1.4, R7.1, R7.2, R7.3

**Depends on:** Task 4 (submit route), Task 6 (projects route), Task 7 (status page)

Modify `apps/web/shell/pages.tsx` and `apps/web/shell/projects.ts`:

1. Add `ProjectStatus` type to `projects.ts`.
2. In `ProjectsPage`:
   - Fetch `/api/projects` on mount (SWR or `useEffect`). Merge results into local store state.
   - Change the `submit` handler to call `POST /api/submit` and navigate to `/jobs/[jobId]`.
   - Disable the Add button while submitting.
3. Update badge and button rendering per the table in the design document.

Add tests to `apps/web/shell/projects.test.ts`:
- `parseRepoInput` behavior is unchanged (existing tests must still pass).
- Badge shows `Analyzed` when `latestJobStatus === 'ready'`.
- Badge shows `In progress` when `latestJobStatus === 'claimed'`.
- "Open" button links to the analysis when a snapshot exists.

---

## Task 9 — Typecheck, lint, and integration smoke test

**Satisfies:** all requirements (verification)

**Depends on:** Tasks 1–8

Run:
```
pnpm -r typecheck
pnpm -r lint
pnpm -r test
```

All must pass. The database tests (`pnpm --filter @system-dna/db test`) require a real PostgreSQL instance with the full migration history applied (0001 → 0002 → 0003).

If a Playwright end-to-end test is feasible (the submit endpoint can be stubbed via Next.js route mocking), add one scenario to `apps/web/e2e/` that covers the happy path: submit → job status page → redirect to overview. This is optional for the first pass but required before the feature is considered shippable.
