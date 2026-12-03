# M3b design: queue, ingestion state machine, snapshots

Status: built and tested on **local PostgreSQL only**. Nothing here is verified on Supabase. The Supabase probe (`docs/supabase-probe.md`) is still a prerequisite for claiming that. No untrusted repository has been processed: the fetcher is tested only against a local HTTP server, and the extractor port is tested with fakes.

## What exists

| Piece | Where |
|---|---|
| Schema, RLS, worker functions | `packages/db/migrations/0002_m3b_ingestion.sql` (additive, 0001 untouched) |
| Schema and authorization tests | `packages/db/src/ingestion.test.ts` |
| Ports, handler, queue, store, fetcher, collector adapter | `packages/ingest/src/*` |

## Job state

State shown to users is derived from `(status, stage)`:

| User-facing state | status | stage |
|---|---|---|
| queued | `queued` | none |
| fetching, extracting, analyzing, persisting | `claimed` | that stage |
| complete | `ready` | (snapshot `complete`) |
| failed, cancelled, poison | same | |

`complete` is stored as `ready`, which is the word the spec and the 0001 spike use.

Stage order is enforced **in the database**: `fetching, extracting, analyzing, persisting`. A stage can be re-run, a stage can never be skipped. Beginning stage N resets the "last completed" marker to N-1, so a retry from an earlier stage is explicit and recorded.

Fetching and sandbox extraction are one streaming pipeline (bytes go from GitHub into the extractor's stdin), so they share the `fetching` stage. `extracting` covers validating and accepting the extractor's output. Stage outputs are checkpoints of counts only (`job_checkpoints`), never content.

Because the extracted tree lives in a scratch tmpfs that is unmounted when the run ends, **a retry always re-runs the pipeline from the start**. The checkpoints are for observability and for the poison rule, not for skipping work. Re-running is safe because persisting starts from an empty snapshot each time.

## Failure, retry, poison

- `worker_fail_job` takes a reason code (`^[a-z0-9_]{3,48}$`) and a `retryable` flag. Retryable goes back to `queued`. Non-retryable is `failed`.
- The **same stage failing twice is poison** (spec 6.1), including a lease that expires twice in the same stage. More than 5 attempts is also poison. A poisoned job cannot be claimed again.
- Reason codes in use: `fetch_*` (bad_ref, bad_repo, too_large, timeout, idle_timeout, http_error, redirect_refused, network_error, repo_mismatch), `extract_<abort code>`, `extract_untrusted_output`, `extract_timeout`, `sandbox_setup_failed`, `extract_internal_error`, `scratch_not_unmounted`, `analyze_*`, `capability_mismatch`, `persist_failed`, `internal_error`.
- Error messages are never stored. Only the code is. A test throws an error containing a token-shaped string and checks it is absent from the database.
- Poisoned jobs are also copied to the pg-boss dead-letter queue (`sd-ingest-dead`) for inspection.

## Authorization (same model as 0001)

- Web side (user JWT, RLS decides): `create_ingestion_job` and `request_cancel_job` are SECURITY INVOKER. Only an owner can add a repository source. Only an owner or member can enqueue or cancel. A viewer cannot.
- Users cannot read `lease_hash`, `claimed_by`, `lease_expires_at` or `stage_failures` (column-level grants), cannot set a job's status, and cannot delete anything.
- Worker side: the worker role has **no table privileges**. Every call is a SECURITY DEFINER function that verifies the lease, derives the project from the job row, and pins the transaction (`app.job_id`, `app.job_project_id`). The definer role is under FORCE RLS pinned to that one project. Each function is explicitly revoked from PUBLIC, and the ACL test reads the catalog and asserts that no function in `public` is executable by PUBLIC.
- Snapshots are **immutable once complete**, for every role including the definer (RLS policies: insert, update and delete are allowed only while the snapshot is `building`). Members see a snapshot and its rows only once it is `complete`.
- `job_events` is append-only (no UPDATE or DELETE privilege, plus a trigger that blocks UPDATE even for the owner).
- Findings have no column that can carry a value. The finding type is constrained to `^[a-z0-9_]{2,40}$`, and the worker function refuses any key other than `file`, `type`, `startLine`, `endLine`.
- `worker_finish_job` takes the counts the worker believes it wrote and refuses to complete if the database rows disagree. A lost batch is an error, not a quiet gap.
- Repository sources are public GitHub only, pinned to a full lowercase 40-hex sha. Private visibility, other providers, branch names, tags and short shas are unrepresentable (CHECK constraints). A source must reference the repo id the project is bound to (composite foreign key).

## Capability and queue

Queue messages are `{ jobId, capability }`. The capability is the HMAC token from `packages/authz` over `(jobId, projectId, repoId, sha, exp)`. The handler verifies it **before any database call**, then after claiming verifies that the signed claims equal the job row. A mismatch fails the job non-retryably as `capability_mismatch`.

pg-boss runs with the `exclusive` queue policy and `singletonKey = jobId`: re-enqueueing a job that is already queued or active is a no-op. (A `singletonKey` alone does not deduplicate; a test caught that.) Retries use exponential backoff. The queue login owns only the `pgboss` schema and cannot read application tables.

Forged, tampered or expired messages are rejected and settled without touching job state.

## Fetcher

Public GitHub tarball over HTTPS from `codeload.github.com`, streamed to the extractor and never decompressed or written to disk. Only a full lowercase 40-hex sha is accepted; `main`, `HEAD`, tags, short and uppercase shas, ref paths and traversals are refused with no network request. Hard caps: declared size and actual bytes (250 MB), connect time, idle time, total time. Redirects are followed only within the same origin, three at most; any other origin is refused and never contacted. `GithubRepoVerifier` checks, before fetching, that `owner/repo` still has the bound numeric id and that the commit exists on it (L6: renames, transfers, reused names).

## Ports (what other workers must satisfy)

`packages/ingest/src/ports.ts`:

- `Extractor.extract(input, use)`: wraps W1's `extractAndCollect`. `collectorExtractor(...)` is the adapter. The snapshot is valid only inside `use`.
- `Analyzer.analyze(snapshot, signal) -> { analyzerVersion, summary }`: reads the validated, redacted snapshot. Throw `AnalysisError(code, retryable)` to control retries.
- `persistGraph` hook: called in the persisting stage, before `finish`. **Not implemented**, see gaps.

## Known gaps and risks (honest list)

1. **Local PostgreSQL only.** Supabase behaviour of custom roles, the direct connection, SECURITY DEFINER and `FORCE RLS` is unverified until the probe runs.
2. **Graph persistence is not built.** Nodes, edges and evidence are not stored by this milestone. The 0001 `nodes` table has no snapshot link, and `worker_write_nodes` is not idempotent on retry. The `persistGraph` hook is the integration point once the analyzer's output shape is final. Until then an ingested snapshot has files and findings but no graph, and the product must say so.
3. **Skipped entries** (`too_large`, `binary`, `lfs_pointer`, and so on) are counted in a checkpoint but not stored per entry. The spec's `files.skip_reason` is not implemented.
4. The Fly isolation gate is still open. Nothing in this package changes that. The sandbox adapter has been exercised only with fakes here.
5. Retry always re-runs the pipeline from the start (scratch is ephemeral). A very large repository that fails late pays its fetch cost again, up to the retry limits.
6. If the job row is created but `enqueue` fails, the job stays `queued` with no message. Re-calling `create_ingestion_job` then `enqueue` is idempotent and repairs it; there is no automatic reconciler yet.
7. A cancel request on a job nobody claims takes effect only at the next claim (a queued job has no running worker to notice).
8. An outer abort (worker shutdown) is recorded as a retryable stage failure, which counts toward poison. A graceful drain path is not built.
9. The unauthenticated GitHub API used by the verifier is limited to 60 requests per hour per address. Fine for the demo, not for scale.
10. Tests pass against a real local PostgreSQL server as an unprivileged user. They have not been run in GitHub Actions by this worker.
