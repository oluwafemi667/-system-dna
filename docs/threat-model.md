# Threat model v1

Date: 2026-11-21. Scope: the design in the technical specification (sections 6 to 8). Status column: **tested** means an automated test exists and passes today. **designed** means the control is specified but no code exists yet. Nothing marked designed should be trusted as working.

## Assets
1. Customer source code and derived graph data
2. Customer secrets that appear inside repositories
3. GitHub App private key and short-lived installation tokens
4. Supabase credentials (service role key, database passwords)
5. Model provider spend and customer code sent to the model
6. The accuracy of results (a wrong answer is a product failure, not only a security one)

## Trust zones
A web (user-facing), B control worker (holds credentials), C extractor and analyzer (untrusted bytes, no credentials, no network).

## Threats and controls

| # | Threat | Control | Status |
|---|---|---|---|
| T1 | Malicious archive: bombs, traversal, symlinks, collisions | Streaming limits, no links ever created, path validation, collision keys, confined child process (amends spec 6.2, see M3a report) | **tested locally** (46 attack tests, 30 isolation checks). **Fly gate not yet run** |
| T2 | Parser exploit or resource exhaustion | Per-file and per-job limits, empty network namespace, no capabilities, seccomp denylist, rlimits (including address space), cgroups where writable, kill on breach | **tested locally**, resource limits tested with cgroups on and off. gVisor or per-job microVM still required before public multi-tenant launch |
| T3 | Repository code execution | The product never installs, builds or runs repository code | designed, enforced by architecture |
| T4 | Secrets stored or logged | Scan inside the extractor, exclude credential files, redact before anything else sees the bytes, findings carry type, file and range only | **tested** (72 scanner tests, 8 sink-leak tests). Scanning is a floor, not proof of absence |
| T5 | Secrets or private code sent to the model | Redaction before retrieval and before prompting, per-project AI switch, paid tier only for non-public code (see T14) | designed, M10 |
| T6 | Prompt injection through repository text | Delimited untrusted data, no side-effect tools, claim verification (spec 10) | designed, M10 |
| T7 | Forged or replayed job | Signed job capability: HMAC-SHA256, short expiry, strict schema, ids only, constant-time compare | **tested** (12 tests) |
| T8 | Worker writes to another tenant | Lease check, writes only through SECURITY DEFINER functions that derive the project from the job row, FORCE RLS on the definer role | **tested** (41 tests, 5 mutation checks) |
| T9 | Worker reads application data or auth schema directly | Worker login role has no table grants and no schema access beyond usage | **tested** |
| T10 | Stolen lease token | Only a SHA-256 hash is stored, expiry enforced, token rejected after completion | **tested** |
| T11 | End user reads another project | RLS by project membership | **tested** on local PostgreSQL, not yet on Supabase |
| T12 | GitHub App key or tokens leak | Key in a secret manager, tokens minted per job and never stored | designed, M3b |
| T13 | Cost abuse | Budget evaluator and per-tenant quotas | skeleton **tested** (19 tests), enforcement designed, M11 |
| T14 | Customer code used to train a model | Gemini paid tier states content is not used to improve Google products, the free tier states it is. Free tier is allowed only for public repositories | policy, M0 |
| T15 | Web vulnerabilities (XSS from file names, CSRF) | Strict CSP, escaping, no raw HTML injection | designed, M2 |
| T16 | Supply chain | Exact pins, lockfile, `pnpm audit` in CI, build scripts blocked by default | partly in place |
| T17 | License contamination of the product or demos | Corpus usage tiers in `accuracy-lab/repos.lock.json` | policy, M0 |
| T18 | Private validation repositories exposed | Handling rules in `docs/validation-corpus.md` | policy, M0 |

## Findings from M0 testing that were real defects

1. **Functions were executable by PUBLIC.** The first version of the migration relied on `alter default privileges in schema public revoke execute on functions from public`. A schema-scoped default cannot remove the global PUBLIC default, so a role with no grants could still call the internal lease helper. Mutation testing found it (the original tests did not). Fixed with explicit per-function revokes plus a global default revoke, and a test that reads the ACL instead of calling the function.
2. **PostgreSQL 16 and later: CREATEROLE no longer implies the right to assume the role it creates.** A role-setup script must grant membership with the SET option explicitly. The Supabase probe checks this.
3. **A real corpus file is UTF-16LE with a byte order mark** (`types_db.ts` in the Vercel starter). A naive binary check classifies it as binary and skips it. The extractor must decode UTF-16 before deciding a file is binary.

## Findings from M3a testing that were real defects

4. **Memory was not limited without cgroups.** With cgroups unavailable, a process allocating far past the limit exited cleanly. The memory limit had only ever been enforced by the cgroup. Found by running the matrix with cgroups disabled. Fixed with `RLIMIT_AS` and a permanent mutation check for it.
5. **The scanner missed secrets inside JSON-escaped strings** (`\"value\"`). Found by the sink-leak test on a `config.json` fixture. Fixed in three patterns, with regression tests.
6. **Secrets in file names reached manifest paths**, and the invalid-path hint echoed raw name bytes (and could show half of a token cut at 120 bytes). Entries whose path matches a secret rule are now dropped, and hints are redacted before they are truncated.
7. **The scratch tmpfs was left mounted after a run**, holding RAM per job. Intended for output handoff, but nothing forced the caller to unmount. Added `--discard-out`, documented the caller's duty, and the end-to-end test now unmounts.

## Known gaps (not covered by M0)
- M3a gaps: the Fly no-network test has not been run (needs the owner's Fly account). seccomp is a denylist, not an allowlist. Cross-script lookalike characters in file names are not detected as collisions. The 20:1 expansion rule can reject legitimate, highly compressible repositories. Unlabelled high-entropy strings in lockfiles are not scanned (by design, integrity hashes). Three isolation controls are not individually noticed by any check (`writable-root`, `no-private-mnt`, and `no-pids-rlimit` while cgroups are present); each is covered by another layer.
- Zone B (control worker) is not built yet. Zone C (extractor) is built and tested locally, not yet on Fly.
- The Supabase-specific behavior of custom roles, the direct connection and the pooler has not been verified on a real Supabase project.
- Whether a Fly Machine can be started with no network access is not verified (see `docs/cost-and-accounts.md`).
- No penetration test. Planned for M13.

## M3b prep: collector and image (W1)
- `packages/collector` treats the sandbox output as untrusted: manifest re-validated against the CALLER's limits, strict keys, size cap, tree audited with lstat and realpath (regular files only, nlink 1, no links or devices), every file matched to its manifest entry by size and SHA-256, no unlisted or missing files, and a second secret scan that quarantines a file without recording any value. 27 tamper tests and 7 sandboxed end-to-end tests. Local only.
- Defect found while building it: an early version unmounted the scratch tmpfs before the abort manifest was read. Fixed; `extractAndCollect` now reads, then always unmounts in a `finally`.
- The extractor Dockerfile has NOT been built (no Docker daemon in the authoring environment). `infra/fly/simulate-layout.sh` validates only the directory layout and launcher contract. The base tag is assumed, not digest-pinned.
- Residual: the collector reads and hashes untrusted output in the credentialed worker zone (B). The reads are bounded and link-safe, but the worker also imports the extractor package (parser code is imported, never run on bytes). A dedicated `./limits` export in the extractor would avoid that import.

## M3b additions (local PostgreSQL only, not Supabase verified)

| # | Threat | Control | Status |
|---|---|---|---|
| T19 | Forged, tampered, expired or mismatched queue message | Capability verified before any database call, then claims compared with the job row | **tested** (handler and queue tests) |
| T20 | Worker acts on another tenant's job | Lease on every function, project derived from the job row, FORCE RLS pinned per job. Tested for every worker function with a valid lease on another project's job | **tested** |
| T21 | Snapshot altered after completion | Immutable under RLS for every role including the definer. Members see a snapshot only once complete | **tested** |
| T22 | Skipped or lost batch yields a silently partial snapshot | `worker_finish_job` verifies row counts against what the worker wrote | **tested** |
| T23 | Content moves under a pinned job (branch, tag, short sha) | Only a full lowercase 40-hex sha is representable in the database and accepted by the fetcher | **tested** |
| T24 | SSRF or redirect to another host during fetch | Same-origin redirects only, https only (loopback http only by explicit test opt-in), fixed host | **tested** against a local server |
| T25 | Repo renamed or transferred after binding | Verifier checks the numeric repo id and commit before fetching | **tested** against a local API double |
| T26 | Secret value stored through a finding | No column for a value, strict key allowlist, constrained type, reason codes only (never messages) | **tested** |
| T27 | Poison job retried forever | Same stage twice is poison, attempt cap, dead-letter copy | **tested** |

Gaps: graph (nodes, edges, evidence) persistence is not built. A queued job whose message is lost is not repaired automatically. See `docs/m3b-design.md`.

## Final-phase review (2026-11-27): implementation against this model

| # | Threat | Control in the implementation | Status |
|---|---|---|---|
| T3 | Repository code execution | The analyzer reads files through a restricted TypeScript host over a copy of the tree. It never installs, builds, imports or runs repository code. Workspace packages are resolved to their in-tree source by reading `package.json` names only. | **tested** (analyzer untrusted-input tests, symlink escape test) |
| T5 | Private code sent to the model | The assistant is reachable only through the restricted reader, so it can only see snapshots of projects flagged `public_demo`. Source in the store is already redacted. Per-project AI switch and paid-tier enforcement are **not built**. | partly in place. Do not flag a private repository `public_demo` |
| T6 | Prompt injection through repository text | Repository text appears only inside a numbered evidence block marked as data. The question is JSON-quoted. The model has no tools. The answer is accepted only if it is JSON, cites at least one item, and every citation (also those written inline) refers to an item that was supplied. | **tested** (assistant tests with a fake model). Not run against a real model |
| T15 | XSS, framing, content sniffing | Security headers on every response: CSP (same-origin only, `object-src none`, `base-uri none`, `frame-ancestors none`), `nosniff`, `no-referrer`, `X-Frame-Options`, HSTS, Permissions-Policy. React escaping everywhere, no raw HTML injection. | **tested** (production build serves headers, no CSP violations in the browser tests). **Residual:** `script-src` allows `'unsafe-inline'` because Next inlines bootstrap scripts. A nonce-based policy needs dynamic rendering and is not done |
| T28 | Reader exposes private data | `sd_web_reader` has only SELECT through RLS policies for complete snapshots of `public_demo` projects, runs read-only transactions with a statement timeout | **tested** (reader tests). Not yet verified on Supabase |
| T29 | Path or id abuse on the analysis API | Ids must be UUIDs, paths are bounded, queries are parameterized, errors never carry detail, not-found and not-visible look the same. The static bundle reader uses ids and paths only as map keys and refuses ids not in its index. | **tested** |
| T30 | Assistant abuse (cost, flooding) | Question and body size limits, 20 s model timeout, in-process rate limit of 10 per minute per address. | partly in place. The limiter is per process and per instance, and trusts `x-forwarded-for`; a shared limiter and provider-side spend limits are required before a public launch |
| T31 | Demo bundle leaks secrets | The bundle is built from a tree passed through the real scanner, then scanned for secret-shaped strings | **checked once**, regenerate with the same steps |

New real findings during this phase:
1. The web API initially had no security headers at all (T15 was marked designed). Added.
2. The first demo seeding bypassed secret scanning (the test extractor port reads the tree as is) and would have published scanner-test dummy tokens inside the source text. Seeding now goes through `redact-tree.mjs`, and the claim in the docs is limited to what is true.
3. The sidebar silently truncated lists at 500 entries, which made group counts disagree with the Overview. It now counts everything and states when it shows fewer rows.

Still **not verified**: the Fly gate (T1, T2), the Supabase probe, the extractor image, any penetration test, the assistant against a real model.
