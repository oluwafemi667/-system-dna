# Requirements: Public Repository Submission Flow

## Overview

A user submits a public GitHub repository URL through the web UI and receives an evidence-backed analysis of that repository. The flow covers URL entry and validation in the browser, project creation and job dispatch on the server, the ingestion pipeline (fetch → extract → analyze → persist), and the redirect to the completed analysis workbench.

This feature brings the submission path from its current client-side-only state (projects stored in browser localStorage, badge reads "Not analyzed", no server call is made) to a full end-to-end flow. The read workbench and the analysis engine already exist. The gap is the connection between them: a server-side project record, a pinned commit, job creation, and a status page that tracks the job and redirects when done.

---

## Requirements

### R1 — URL input and client-side validation

**R1.1** The repository input field on the Projects page accepts:
- `owner/name` bare form
- `https://github.com/owner/name` (with optional `.git`, trailing path segments, or query string)
- SSH remote `git@github.com:owner/name.git`

**R1.2** The existing `parseRepoInput` function in `apps/web/shell/projects.ts` is the canonical validation logic. No duplicate parsing is introduced.

**R1.3** An invalid input shows a field-level error message immediately (no network request for validation). Valid inputs do not trigger a network request until the user submits.

**R1.4** The Add button is disabled while a submission is in flight.

---

### R2 — Commit resolution

**R2.1** When the user submits a valid `owner/name`, the server resolves the current default branch HEAD to a full 40-hex lowercase commit SHA using the GitHub REST API (`/repos/{owner}/{name}/commits/HEAD`, public, unauthenticated).

**R2.2** Only a full 40-hex lowercase SHA is accepted downstream. Branch names, tags, short SHAs and mutable refs are never stored or passed to the ingestion pipeline.

**R2.3** If the repository is not found (404) or is private (404 from the public API), the server returns an error and the UI shows: "Repository not found or is private. Only public GitHub repositories can be analyzed."

**R2.4** If the GitHub API is rate-limited (403 or 429) or returns a 5xx, the server returns a retryable error and the UI shows: "GitHub is unavailable. Try again in a moment."

**R2.5** The commit resolution request runs with a timeout of 10 seconds. A timeout surfaces the same message as R2.4.

**R2.6** The server also fetches the repository's numeric ID from the same API call (`/repos/{owner}/{name}` returns `id`). This ID is stored with the project and passed to the ingestion pipeline as `repoId`. It is used by `GithubRepoVerifier` before the archive is fetched (threat T25).

---

### R3 — Project and job creation

**R3.1** If a project for the same `owner/name` already exists in the database for this deployment, the server returns its ID rather than creating a duplicate. If a completed analysis already exists for the same SHA, the server redirects to that analysis immediately (no job is enqueued).

**R3.2** The server creates a project row (or reuses one) and a repository source row pinned to the resolved SHA and numeric repo ID.

**R3.3** The server calls `create_ingestion_job` (the SECURITY DEFINER database function from `packages/db`) to create the job row in state `queued`.

**R3.4** The server calls `IngestQueue.enqueue` with a signed `JobCapabilityClaims` token. The token covers `(jobId, projectId, repoId, sha)` and expires in 6 hours (the existing default). If `enqueue` fails after the job row was created, the endpoint returns the job ID anyway; the job can be re-queued by retrying the endpoint (idempotent).

**R3.5** The API endpoint is `POST /api/submit`. It is `force-dynamic` and `runtime: nodejs`. It accepts `{ url: string }` and returns `{ jobId: string; projectId: string; snapshotId?: string }`. A `snapshotId` present means analysis is already done and the client should navigate to it immediately.

**R3.6** The endpoint is not gated by user authentication in this feature (the deployment is a public demo). Rate-limiting by IP is a future concern and is out of scope here.

---

### R4 — Isolation gate enforcement

**R4.1** The server must not enqueue a job unless the Fly no-network isolation gate has been verified for this deployment. The gate result is read from an environment variable `SD_ISOLATION_VERIFIED=true`. If the variable is absent or not `true`, the endpoint returns 503 with `{ error: "isolation_not_verified" }` and the UI shows: "Analysis is not available on this deployment."

**R4.2** This requirement exists because the product rules state: "Untrusted repositories must not be processed until the Fly isolation gate has been run and passed." All submitted repositories are untrusted.

---

### R5 — Job status page

**R5.1** After a successful `POST /api/submit`, the browser navigates to `/jobs/[jobId]`.

**R5.2** The status page polls `GET /api/jobs/[jobId]` every 3 seconds. The response includes `{ status: string; stage: string | null; snapshotId?: string; errorCode?: string }`.

**R5.3** `status` is one of: `queued`, `claimed`, `ready`, `failed`, `cancelled`, `poison`.

**R5.4** When `status` is `ready`, the page redirects to `/a/[snapshotId]/overview`.

**R5.5** When `status` is `failed`, `cancelled`, or `poison`, the page shows an error state with the `errorCode` translated to a human-readable sentence. A "Try again" button re-runs the submission for the same `owner/name`.

**R5.6** While `status` is `queued` or `claimed`, the page shows a progress indicator. It maps `(status, stage)` to a user-facing label using the table from `docs/m3b-design.md`:

| label | status | stage |
|---|---|---|
| Queued | `queued` | — |
| Fetching | `claimed` | `fetching` |
| Extracting | `claimed` | `extracting` |
| Analyzing | `claimed` | `analyzing` |
| Saving | `claimed` | `persisting` |

**R5.7** Polling stops when the page is hidden or unmounted. It resumes when the page becomes visible again.

**R5.8** If 5 consecutive polls return a network error, polling stops and the page shows: "Cannot reach the server. Refresh to continue."

---

### R6 — API route: job status

**R6.1** `GET /api/jobs/[jobId]` reads the job row via the `sd_web_reader` role and returns `{ status, stage, snapshotId, errorCode }`. The `snapshotId` is populated only when `status === 'ready'`.

**R6.2** If the job is not found, the route returns 404 with `{ error: "not_found" }`.

**R6.3** The route is `force-dynamic`, `runtime: nodejs`, and uses the existing `getReader()` from `apps/web/server/reader.ts`. If no reader is configured, it returns 503.

**R6.4** The `sd_web_reader` role must be able to read job status and stage without being able to read `lease_hash`, `claimed_by`, `lease_expires_at` or `stage_failures` (these columns are already restricted by column-level grants per the existing schema).

---

### R7 — Existing Projects page changes

**R7.1** The "Not analyzed" badge on a project row is replaced with one of: `Queued`, `In progress`, `Analyzed`, or `Failed`, derived from the most recent job for that project (if any). For projects with no server-side record, the badge remains `Not analyzed`.

**R7.2** The "Open" button navigates to the latest completed snapshot when one exists (`/a/[snapshotId]/overview`), or to the job status page when a job is active, or stays inert when neither exists.

**R7.3** These states require the Projects page to fetch `/api/analyses` (already exists) and a new `GET /api/projects` route that returns project IDs with their latest job status and latest snapshot ID. Both fetches are made on page load. The UI renders correctly while the fetches are in-flight (skeleton or existing "Not analyzed" fallback).

**R7.4** A project stored in the browser that has no matching server-side record continues to show "Not analyzed". There is no automatic reconciliation; the user triggers analysis manually.

---

### R8 — Security requirements

**R8.1** The resolved commit SHA is re-verified by `GithubRepoVerifier` inside the ingestion worker before any bytes are fetched (threat T25, already implemented). The submission endpoint does not bypass this.

**R8.2** The job capability token is generated by the server and never exposed to the browser. The browser only receives the `jobId`.

**R8.3** The `POST /api/submit` endpoint validates its input with Zod before any database or network call. Any input that fails Zod validation returns 400.

**R8.4** Repository owner and name values from client input are passed to the GitHub API using path segments only (no string interpolation into SQL, no shell commands). The `parseRepoInput` output is used directly.

**R8.5** Error responses never include stack traces, database error messages, internal paths, or any value from the submitted repository.

**R8.6** The secret scanner and sandboxed extractor run on every submitted repository without exception. There is no bypass path.

---

### R9 — Accuracy and integrity

**R9.1** The 95% precision and recall targets on the analyzer are not changed by this feature.

**R9.2** The submission flow does not add any step that would cause the analyzer to skip files, reduce evidence coverage, or treat any node or edge as resolved when it is only inferred.

**R9.3** No fake, placeholder, or sample data is ever presented as the result of an actual analysis. Sample data remains clearly labeled.

---

### R10 — UI requirements

**R10.1** No emojis. Professional icons from the existing Lucide set only.

**R10.2** The status page uses the existing design system components (`packages/ui`) and design tokens (`packages/design-tokens`). No new one-off styles are introduced.

**R10.3** The progress indicator on the status page is accessible: it carries an appropriate `role` and `aria-label`, and status updates are announced to screen readers via a live region.

**R10.4** The status page renders correctly on mobile viewports (the existing responsive layout is not broken).
