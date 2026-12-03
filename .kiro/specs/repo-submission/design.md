# Design: Public Repository Submission Flow

## Scope

This document describes the technical design for the submission flow. It covers only the new pieces; existing packages (`packages/ingest`, `packages/db`, `packages/analyzer`, the read workbench) are unchanged.

---

## New files

### `apps/web/app/api/submit/route.ts`

`POST /api/submit`

Request body (Zod-validated): `{ url: string }`

Steps:
1. Parse and validate `url` with `parseRepoInput`. Return 400 on failure.
2. Check `SD_ISOLATION_VERIFIED === 'true'`. Return 503 `{ error: "isolation_not_verified" }` otherwise.
3. GET `https://api.github.com/repos/{owner}/{name}` (10 s timeout, unauthenticated). Extract `id` (numeric repo ID) and `default_branch`. Return 404/503 as described in R2.3–R2.5.
4. GET `https://api.github.com/repos/{owner}/{name}/commits/HEAD` (10 s timeout). Extract `sha`. Validate it matches `/^[0-9a-f]{40}$/`. Return 503 on failure.
5. Check via `getReader()` whether a snapshot with this SHA and project already exists and is `complete`. If yes, return `{ jobId: null, projectId, snapshotId }`.
6. Call `db.create_or_get_project(owner, name, repoId)` → `projectId`.
7. Call `db.create_ingestion_job(projectId, repoId, owner, name, sha)` → `jobId`.
8. Call `IngestQueue.enqueue({ jobId, projectId, repoId, sha, owner, repo: name })`. Swallow a failed enqueue (the row exists; R3.4).
9. Return 200 `{ jobId, projectId }`.

The route uses `getReader()` for step 5. For steps 6–8 it needs a worker-level connection (the web reader role cannot create jobs). A second environment variable `SD_WORKER_DATABASE_URL` (writable role) is used for these calls, accessed through a new `getWorkerDb()` helper in `apps/web/server/worker-db.ts`. If this variable is not set, the route returns 503.

---

### `apps/web/app/api/jobs/[jobId]/route.ts`

`GET /api/jobs/[jobId]`

1. Validate `jobId` is a UUID (Zod). Return 400 otherwise.
2. Call `reader.getJobStatus(jobId)`. Return 404 if not found.
3. Return `{ status, stage, snapshotId?, errorCode? }`.

`Reader.getJobStatus` is a new method on the `Reader` interface in `packages/store-read`. It reads from a view or query that exposes only `status`, `stage`, `snapshot_id` (when complete), and `last_error_code`. It must not expose the restricted columns.

---

### `apps/web/app/(app)/jobs/[jobId]/page.tsx`

Client component. On mount it starts a 3-second polling interval against `/api/jobs/[jobId]`.

State machine:
- `pending` → show progress indicator with stage label
- `ready` → `router.replace('/a/' + snapshotId + '/overview')`
- `failed | cancelled | poison` → show error state with "Try again" button
- `network_error` (5 consecutive failures) → show "Cannot reach the server" message

Uses `document.visibilitychange` to pause polling when the tab is hidden.

The progress indicator is a `<div role="status" aria-live="polite" aria-label="Analysis progress">` updated with the stage label as it changes.

---

### `apps/web/app/api/projects/route.ts`

`GET /api/projects`

Returns `{ projects: { id, latestJobStatus, latestJobId, latestSnapshotId }[] }`.

Uses `reader.listProjectStatuses()`, a new method on `Reader` that joins the projects table with the latest job per project and the latest complete snapshot per project.

---

### `apps/web/server/worker-db.ts`

```ts
// Server-only. Writable connection for job creation; uses SD_WORKER_DATABASE_URL.
// Never exposes this connection or its credentials to the client.
```

Mirrors the pattern of `reader.ts`. Returns `null` when the env var is absent.

---

## Changes to existing files

### `apps/web/shell/pages.tsx`

The `submit` handler in `ProjectsPage` currently calls `addProject` (client-only) and shows a toast. After this change:

1. It still calls `parseRepoInput` immediately for client-side feedback (R1.3).
2. On submit it calls `POST /api/submit` and sets a local `submitting` state (disables the Add button, R1.4).
3. On success it navigates to `/jobs/[jobId]` (or `/a/[snapshotId]/overview` if already done).
4. On error it sets the field error message.

The local project store (`createProjectsStore`) is updated after a successful submission so the project appears in the list immediately without waiting for the server.

### `apps/web/shell/projects.ts`

No changes to `parseRepoInput`. Add a `ProjectStatus` type:

```ts
export type ProjectStatus = {
  latestJobId?: string;
  latestJobStatus?: 'queued' | 'claimed' | 'ready' | 'failed' | 'cancelled' | 'poison';
  latestSnapshotId?: string;
};
```

### `apps/web/shell/pages.tsx` (project list rendering, R7)

The project list fetches `/api/projects` on mount and merges server statuses with the local store. Badge and button rendering:

| condition | badge | button href |
|---|---|---|
| no server record | `Not analyzed` | inert |
| `latestJobStatus === 'queued'` | `Queued` | `/jobs/[jobId]` |
| `latestJobStatus === 'claimed'` | `In progress` | `/jobs/[jobId]` |
| `latestJobStatus === 'ready'` | `Analyzed` | `/a/[snapshotId]/overview` |
| `latestJobStatus === 'failed'` or `poison` | `Failed` | `/jobs/[jobId]` |

### `packages/store-read/src/index.ts` (or the reader implementation file)

Add two methods to the `Reader` interface and both implementations (`createReader` and `createFileReader`):

- `getJobStatus(jobId: string): Promise<JobStatusResult | null>`
- `listProjectStatuses(): Promise<ProjectStatusSummary[]>`

The file-based reader returns `null` / `[]` for these (demo bundles contain no live job state).

---

## Database: no new migrations

The jobs table (`0002_m3b_ingestion.sql`), the `create_ingestion_job` function, and the `sd_web_reader` role column-level grants already exist. This feature needs:

- One new read-only view or query that returns `(job_id, status, stage, snapshot_id, last_error_code)` per job, restricted to columns the reader role can see. This is a SQL addition to `0002` or a new additive migration `0003_submission_flow.sql`.
- One new read-only query for `listProjectStatuses` (joins `projects`, `ingestion_jobs`, `snapshots`).
- `create_or_get_project`: check whether this SECURITY DEFINER function already exists or whether `create_ingestion_job` already handles project creation. If not, add it.

No existing tables or functions are modified.

---

## Environment variables (additions)

| Variable | Purpose |
|---|---|
| `SD_WORKER_DATABASE_URL` | Writable connection (worker role or equivalent) used only by `POST /api/submit` to create job rows |
| `SD_ISOLATION_VERIFIED` | Must equal `true` to enable job submission (gate from product rules) |
| `SD_INGEST_CAPABILITY_SECRET` | HMAC secret shared with the ingest worker (already exists; must be accessible to the web app for token signing) |

---

## What is not in scope

- Authentication or per-user project ownership. The demo is a public deployment.
- Rate limiting on `POST /api/submit`.
- Cancellation from the UI (the job cancel path exists in the database; it is not exposed here).
- Re-analysis of an existing project at a new commit (the user can submit again; a new job is created).
- The GitHub App or authenticated API access. The public unauthenticated API is used at 60 req/hour per IP (acceptable for the demo; documented as a known limit in `docs/m3b-design.md`).
