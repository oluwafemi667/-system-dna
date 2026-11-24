# SYSTEM DNA: project handover

Written Tue 2026-11-24 13:30 (Africa/Lagos) from the actual state on disk and on GitHub. Nothing here was assumed: where something was not run or not verified, it says so. Read sections 1 to 4 first; they are enough to continue.

## 0. Read this first (hazards)

1. **Most recent work is NOT on GitHub and NOT in git.** The working tree `/home/claude/system-dna` is not a git repository. The pushed clone is `/home/claude/-system-dna`. Everything from M3a onward after commit `78c77ea` exists only in the working tree (see section 8). The container is ephemeral. **Sync and push before anything else.**
2. **The GitHub repository is named `-system-dna` (leading hyphen)**: `github.com/oluwafemi667/-system-dna`, private. That wrong name (`system-dna`) is why "CI access" was blocked for days. It is now attached to the session via the add_repo tool with push access.
3. **No untrusted repository may be processed until the Fly isolation test passes.** It has not been run. See section 4.
4. **Supabase compatibility is unverified.** The probe has not been run. Do not claim it.
5. The product owner (Femi) wants: **no em dashes anywhere**, no emojis, be critical and challenge weak decisions, report honestly, and cut rather than do something improperly. He asked for no per-step narration and one consolidated report at a time.
6. The model usage limit (5 hour window) was hit repeatedly while running parallel workers. Parallel forks cost a lot; prefer fewer, focused workers.

## 1. What the product is

SYSTEM DNA is a commercial developer-intelligence product. It ingests a TypeScript repository and builds an evidence-backed graph (files, symbols, relationships) with impact analysis, shown in a workbench UI. It is also a **Kiroween 2026 hackathon entry on Devpost**. Working deadline: **Dec 4 2026**; the exact time and timezone are **still to be verified by Femi** on the Devpost Rules tab.

Standing directives: Premium "Instrument" design, no emojis, Lucide icons only, no fake data, honest empty and error states, sample data always labelled. Do not weaken security or accuracy for the deadline. Cost figures are estimates until measured.

## 2. Milestones: what was delivered

| Milestone | Status | Deliverable | Evidence |
|---|---|---|---|
| M0 foundations | Accepted | Monorepo, authz spike (restricted worker role, RLS, SECURITY DEFINER, leases), pg-boss spike, threat model, cost and stack docs, validation corpus policy | `docs/m0-report.md` |
| M1 design system | Accepted | Tokens (text3 = `#838B98`), 33 UI components in `packages/ui`, `/design` page | `docs/m1-report.md` |
| M2 app shell | Accepted | Four-region workbench shell, nav, command palette, shortcuts, honest local persistence, Stylelint and off-scale spacing protection, sample data clearly labelled | `docs/m2-report.md`, `docs/m2-screenshots/` |
| M3a safe extraction | Built and tested locally; **gate open** | Streaming tar.gz extractor with limits, secret scanner and redactor, sandbox launcher, isolation matrix and mutation suite, Fly gate script (unrun) | `docs/m3a-report.md` |
| M3a add-ons since the report | Built, **uncommitted** | Extractor Dockerfile (never built), Fly template, worker-side collector | section 3 |
| M3b queue and ingestion | Built against local Postgres, **uncommitted** | Migration 0002, `packages/ingest` (queue, handler, fetcher, store) | `docs/m3b-design.md` |
| M3 analyzer | **Started, not usable** | Foundation files only | section 3 |

## 3. Current state of each unit

### Done and tested
- **`packages/secrets`**: scanner and redactor, credential-file exclusion by name, findings carry type, file and range only. 72 tests. Exports `./fixtures` (fake credentials assembled from fragments at run time, so GitHub secret scanning never sees a literal).
- **`apps/extractor`**: `extractArchive`, `validateManifest`, SafeTree writer (no links ever created), 75 tests (18 core, 46 attack, 8 secret-leak across all sinks, 3 sandboxed end to end that run only as root on Linux). Bundled to one file `dist/sd-extract.mjs` by `scripts/bundle.mjs` (rolldown 1.2.19).
- **Sandbox** `apps/extractor/sandbox/{launch.sh,init.sh,seccomp-exec.c}`: empty network namespace, uid 61234, no capabilities, no_new_privs, seccomp denylist, rlimits including `RLIMIT_AS`, cgroups where writable, read-only minimal root, scrubbed environment, tmpfs scratch. `--discard-out` unmounts; otherwise **the caller must unmount** the scratch tmpfs.
- **Isolation harness** `infra/isolation/`: `matrix.mjs` (30 checks), `mutations.sh`, `probe.mjs`, `fly-test.sh`.
- **`packages/collector`** (W1, uncommitted): `extractAndCollect`, `runExtraction`, `collectOutput`, treats sandbox output as untrusted (re-validates manifest, lstat audit, sha256 and size match, secret re-scan with quarantine). 34 tests (27 tamper, 7 end to end through the real sandbox).
- **`packages/db` migration 0002 and `packages/ingest`** (W2, uncommitted): schema for projects, sources (public GitHub plus pinned 40-hex sha only), snapshots, files, findings (no value column), job checkpoints, event log; state machine in the database; worker access only via SECURITY DEFINER functions with explicit revokes (ACLs tested by reading the catalog). 82 tests in ingest (fetcher 47, handler 26, queue 9) and 89 in db (45 new). Fetcher tested only against a local HTTP server.

### Partially built
- **`packages/analyzer`** (W3, uncommitted, **not usable**): only `treefs.ts`, `host.ts`, `config.ts`, `hash.ts`, `types.ts`, `package.json`, `tsconfig.json`, `eslint.config.js` exist. No extraction, no resolution, no impact query, no tests. `accuracy-lab/fixtures/` and `accuracy-lab/ground-truth/` are **empty**. The worker was cut off twice by the usage limit; its stated design (restricted CompilerHost rooted at the input dir, untrusted tsconfig, unresolved records instead of guesses, budgets with `partial` markers) is in the brief in section 7.
- **`packages/graph-model`** was extended additively by W3 (node model: `NODE_KINDS`, `NodeSchema`, evidence on every node). **Uncommitted. Its tests were changed too and have not been re-run by me after the change.**

### Not started
- Graph persistence: `persistGraph` hook in `packages/ingest` is the integration point. Today an ingested snapshot has files and findings but **no nodes, edges or evidence**.
- Web display of real analysis results (the app shows labelled sample data only).
- Extractor image build (needs Docker; none available in the container), Fly deployment.
- AI explanations, private GitHub ingestion, teams, billing, extra frameworks: **approved cuts**.

## 4. Blockers and security gates

| Gate | State | Who acts |
|---|---|---|
| **Fly no-network isolation test** (hard gate before any untrusted repo, and before finalizing M3a) | **NOT RUN.** `infra/isolation/fly-test.sh` has never executed. Local result only: matrix 30/30 with and without cgroups, unconfined baseline reached `1.1.1.1:443` and `169.254.169.254:80` | **Femi** |
| **Supabase probe** (gate for M3b being called Supabase compatible) | **NOT RUN.** See `docs/supabase-probe.md`. Must use a disposable project in a separate account, run locally by Femi, credentials only in environment secrets, never in files, logs or chat | **Femi** |
| **CI** | Ran twice, **not green**. Latest run `45336179658` on `78c77ea`: typecheck, lint, test **passed**; database and authorization suite on real CI PostgreSQL **passed**; web job **failed** (11 failed, 36 passed in e2e). The errors I saw were all `toHaveScreenshot` comparisons; I did not confirm that every one of the 11 is a screenshot failure. Likely cause: visual baselines were generated in this container and differ in fonts and rendering on GitHub runners. Not yet diagnosed or fixed | Claude |
| Docker image | Never built (no Docker daemon here). The Dockerfile was reviewed by hand and `infra/fly/simulate-layout.sh` ran, which proves layout only | Claude, needs Docker |
| Deadline time and timezone | Unverified | **Femi** |

### Exact Fly gate steps (for Femi, in his own terminal, never paste a token in chat)
1. Install `flyctl`, create or choose a Fly org (a payment method is required).
2. `fly auth login` or `export FLY_ACCESS_TOKEN=...`.
3. From the repository root: `infra/isolation/fly-test.sh --org YOUR_ORG`.
4. Send back the two files written under `infra/isolation/results/` (`fly-<stamp>.json` and `.log`). They contain only fake canary values.

It passes only if the confined run reaches nothing AND the unconfined baseline reached something.

### Rules that must hold
- Private validation repos **Payflow AI and Farmledger**: local only, outside Git, CI, fixtures, public demos, screenshots and docs. Never send their source, snippets or derived content to Gemini or any external service. Run the secret scan first. **Do not access them** until Femi provides them through an authorized private method.
- Restricted repos (Midday, Formbricks, Documenso) are internal-only, never shipped or demoed.
- First validation repository after the gate passes: **`vercel/nextjs-subscription-payments`** (MIT, 55 TypeScript files, pinned in `accuracy-lab/repos.lock.json`). Real pinned public repo only, via the pinned-sha fetcher.
- Do not weaken extraction limits, authorization, secret redaction or evidence requirements. Never fabricate analysis or relationships. Do not claim CI passed unless it ran green.

## 5. Decisions that must be preserved

- **Infra** (approved): pg-boss, Fly.io Machines, hardened containers for v1 with **gVisor or a per-job microVM mandatory before public multi-tenant launch**, redacted snippet storage, Vercel for web, vendor abstraction seams.
- **Zone model**: A web, B control worker (holds credentials), C extractor and analyzer (untrusted bytes, no credentials, no network).
- **Architecture amendment to spec 6.2**: Fly Machines have no "no network" setting and cannot take piped stdin from a remote worker. So v1 is one job per Fly Machine, with the extractor as a **confined child process** inside it. This is weaker than a separate microVM and is recorded in the threat model. The analyzer should run in the same one-job machine, not in the worker, because it parses untrusted code.
- **Analyzer** stays on TypeScript 6.0.x (document the limitation, test supported repo versions).
- **Extraction rules** (spec 6.2, 6.3): enforce limits while streaming; the manifest is untrusted and re-validated by the worker with zod; secrets are scanned inside the extractor; credential files excluded by name without reading; redaction before anything else sees bytes; findings never contain values. `.npmrc` is kept with its token redacted (a deliberate choice).
- **Known extractor limits**: seccomp is a denylist, not the spec's allowlist; cross-script lookalike characters are not detected as collisions; the 20:1 expansion rule can reject legitimate highly compressible repos; unlabelled high-entropy strings in lockfiles are not scanned (integrity hashes); scanning is a floor, not proof of absence; redaction columns can shift; scratch tmpfs counts against VM memory.
- **Three isolation controls are not individually noticed by any check**: `writable-root`, `no-private-mnt`, and `no-pids-rlimit` while cgroups are present. Each is covered by another layer.
- **Authorization model**: worker reaches data only through SECURITY DEFINER functions that derive the project from the job row; lease checks; FORCE RLS; explicit per-function revokes (M0 defect: schema-scoped default privileges cannot remove the global PUBLIC execute default).
- **Product rules**: every node and edge carries evidence (file, range, snippet hash); unresolved relationships are recorded as explicit `unresolved` records with a reason, never guessed; completeness is stated honestly (`partial` markers).
- Test fixtures build fake credentials at run time from fragments.

## 6. Tests and checks

### Last known results (with provenance)
| Item | Result | Source |
|---|---|---|
| CI `typecheck, lint, test` job | **passed** | GitHub run 45336179658, real runner |
| CI database and authorization suite | **passed** (real PostgreSQL) | same run |
| CI web job | **failed**, 11 e2e failures, 36 passed | same run |
| Local full workspace at M3a: typecheck 16/16, lint 16/16, build 11/11, `pnpm audit` no known vulnerabilities | passed | local, before W1, W2 and W3 additions |
| Local package tests at M3a: config 35, design-tokens 35, shared 19, authz 12, graph-model 11, bench 4, ui 53, web 100, secrets 72, extractor 75, db 44 | passed | local |
| Isolation matrix | 30/30 (cgroup v1) and 30/30 (no cgroup) | local only, not Fly |
| collector 34, ingest 82, db 89 (45 new) | passed per worker reports | **I did not re-run these myself** |

### Not run or not verified
- Fly isolation test (section 4). Supabase probe. Docker image build.
- Full turbo run (`build`, `typecheck`, `lint`, `test`) **after** the W1, W2, W3 additions, including the modified `graph-model` and `db/package.json` and the new lockfile. Unknown whether CI's frozen-lockfile install and workspace build still pass with them.
- No real GitHub fetch and no real untrusted repository has ever been processed.
- Accuracy numbers: none exist. The analyzer has no fixtures or scorer yet. Accuracy targets are approved as initial targets and must be calibrated on independent ground truth and never lowered to pass.
- No penetration test (planned for M13). Browser e2e and visual baselines have only ever been verified in this container.

### How to run things
- Workspace: `pnpm run build`, `pnpm run check` (typecheck, lint, test). Turbo stops at the first failure, so run per package with `pnpm --filter <pkg> run test` for final counts.
- **db tests cannot run as root.** Run as `pgrunner`: `rm -rf packages/db/node_modules/.vite-temp; mkdir packages/db/node_modules/.vite-temp; chown pgrunner packages/db/node_modules/.vite-temp; su pgrunner -s /bin/bash -c 'cd /home/claude/system-dna/packages/db && export PATH=/home/claude/.npm-global/bin:$PATH && pnpm run test'`, then remove `.vite-temp`.
- Sandbox tests run only as root on Linux and use **`/var/tmp`, never `/tmp`** (the sandbox mounts its own tmpfs over `/tmp`). Unmount scratch after every run.
- Isolation: `node infra/isolation/matrix.mjs` (as root), `bash infra/isolation/mutations.sh` from the repo root.
- Serialize installs: `flock /var/tmp/pnpm.lock pnpm install`. There is no `rsync`; copy trees with `tar -cf - ... | tar -xf - -C dest`.
- Versions: Node 22.23.5 (`/opt/node22/bin/node`), TypeScript 6.0.3, pnpm 12.21, zod 4.6.7, vitest 5.1.1, fast-check 4.10.3, Next 16.4.6, Turborepo 2.11.13, Vite 8.3.8.

## 7. The exact next tasks, in order

1. **Preserve the work.** Sync the working tree to the clone and push. The clone is `/home/claude/-system-dna` (git, branch `main`, remote `origin`). Copy with tar excluding `node_modules`, `dist`, `.next`, `.turbo`, `.git`, `apps/extractor/sandbox/seccomp-exec`, `infra/isolation/results`, `.pgdata`. Secret-scan the staged files with `packages/secrets` first (the previous push flagged only test fixtures and localhost test credentials). Commit with the attribution trailer required by the session, push with `git -c push.negotiate=true push origin main`. Push in a way that keeps the frozen lockfile consistent: either push everything including `pnpm-lock.yaml`, or nothing from the new packages.
2. **Run the full local suite** on the combined tree to find breakage from the new packages (especially `graph-model`).
3. **Fix the CI web job**: diagnose the 11 failures (confirm they are all screenshot comparisons), then generate the visual baselines on the CI runner (for example a manual workflow with `--update-snapshots` that uploads the images as an artifact, reviewed and committed) instead of from this container. Do not weaken the accessibility or e2e checks.
4. **Finish the analyzer** (critical path for the end-to-end demo), in this order: (a) files, symbols, imports and resolved edges with evidence on a few hand-written fixtures; (b) unresolved records and the impact (reverse reachability) query with depth; (c) remaining fixture categories, hand-written ground truth, scorer (precision and recall per edge type) with honestly stated thresholds, performance budget test, `docs/analyzer.md`. Fixture categories: barrel re-exports, circular imports, path aliases, default vs named exports, inheritance, interface implementations, generics, dynamic imports (must be unresolved), `any` calls (unresolved), JSX components, Next app-router routes, type-only imports, enums, namespace imports, declaration merging. Public API to expose to the ingest worker: `Analyzer.analyze(snapshot, signal)` returning `{analyzerVersion, summary}`, throwing `AnalysisError(code, retryable)` (the port is defined in `packages/ingest/src/ports.ts`).
5. **Wire `persistGraph`** (nodes, edges, evidence tables and RLS) and a read path, then **display evidence-backed results in `apps/web`**, replacing sample data only where real data exists and keeping sample data labelled elsewhere.
6. **Femi runs the Fly gate.** Once a clean result file is back, run `vercel/nextjs-subscription-payments` (pinned) through fetch, extract, collect, analyze, persist, display.
7. Femi runs the Supabase probe before anything claims Supabase compatibility (pg-boss needs the session pooler; unverified).
8. Extractor image build and Fly deployment (needs Docker), then gVisor or microVM before any public multi-tenant launch.

Open design gaps found by W2 to keep in view: skip reasons are counted but not stored per file; a lost queue message leaves a job queued until re-enqueued; cancel of a queued job takes effect only at next claim; shutdown abort counts as a retryable failure toward poison; each retry re-runs fetch and extract from the start; the fetcher's sha verification uses the unauthenticated GitHub API (60 requests per hour per address).

## 8. Git status

- Remote: `https://github.com/oluwafemi667/-system-dna` (private). Branch `main`, tracking `origin/main`.
- Pushed commits (2): `02fcc54` "SYSTEM DNA: M0 to M3a (monorepo, design system, app shell, safe extractor, secrets, isolation harness)" and `78c77ea` "CI fixes found by the first real run" (web job builds with `turbo --filter=@system-dna/web...`; widened a wall-clock bound in the 200,000 entry test that a shared runner exceeded at 61 s).
- The clone `/home/claude/-system-dna` is clean at `78c77ea`. 217 tracked files at the first commit.
- **Uncommitted and unpushed, present only in `/home/claude/system-dna` (not a git repo):**
  - New: `packages/collector/`, `packages/ingest/`, `packages/analyzer/` (partial), `packages/db/migrations/0002_m3b_ingestion.sql`, `packages/db/src/ingestion.test.ts`, `apps/extractor/Dockerfile`, `apps/extractor/.dockerignore`, `apps/extractor/Dockerfile.dockerignore`, `infra/fly/` (`fly.toml`, `README.md`, `simulate-layout.sh`), `docs/m3b-design.md`, `docs/PROJECT_HANDOVER.md`.
  - Modified: `docs/threat-model.md` (M3a and M3b rows, T19 to T27), `packages/db/package.json`, `packages/graph-model/src/index.ts` and `index.test.ts` (additive node model), `pnpm-lock.yaml`.
- A tarball of the tree as of M3a exists at `/home/claude/system-dna-m3a.tgz`; it predates all uncommitted work above.
- Related session tooling: the repo is attached with push access through the session's add_repo tool. The session's git proxy allows only 2 concurrent smart-HTTP operations; clone or push one at a time.

## 9. File map

| Path | What |
|---|---|
| `docs/m0-report.md`, `m1-report.md`, `m2-report.md`, `m3a-report.md` | Milestone reports |
| `docs/m3b-design.md` | Queue and ingestion design, honest verification status |
| `docs/threat-model.md` | Threats T1 to T27, defects found, known gaps |
| `docs/supabase-probe.md` | How Femi runs the Supabase probe |
| `docs/validation-corpus.md`, `accuracy-lab/repos.lock.json` | Corpus policy and pinned repos |
| `docs/cost-and-accounts.md`, `budgets.md`, `stack-audit.md` | Costs, budgets, dependency audit |
| `apps/extractor/src/{extract,tar,paths,manifest,limits,cli}.ts` | Extractor core |
| `apps/extractor/src/{attack,leak,extract}.test.ts`, `sandbox.e2e.test.ts` | Attack suite, sink-leak test, core, sandboxed |
| `apps/extractor/sandbox/` | `launch.sh`, `init.sh`, `seccomp-exec.c` |
| `infra/isolation/` | `matrix.mjs`, `mutations.sh`, `probe.mjs`, `fly-test.sh` |
| `infra/fly/` | Fly machine template and README |
| `packages/secrets/`, `packages/collector/` | Scanner and redactor; worker-side collector |
| `packages/db/migrations/0001`, `0002`, `packages/db/src/*.test.ts` | Authz spike and M3b schema, tests |
| `packages/ingest/src/{ports,handler,queue,store,fetcher,adapters}.ts` | Ingestion |
| `packages/analyzer/src/` | Analyzer foundation (partial) |
| `packages/graph-model/` | Graph schema, evidence, node model |
| `packages/authz/` | HMAC job capability and authorization |
| `packages/ui/`, `packages/design-tokens/`, `apps/web/` | Design system, tokens, app shell |
| `.github/workflows/ci.yml` | CI (actions pinned by SHA; three jobs) |
| `/mnt/user-data/uploads/SYSTEM_DNA_Technical_Specification.md`, `_Technical_Architecture.md`, `_Design_Strategy.md` | The specs. They live outside the repo; in a fresh environment Femi must re-attach them |

## 10. Preferences and working style for the next chat

- No em dashes in any written content. No emojis. Lucide icons only.
- Be critical, challenge weak decisions, present tradeoffs, reject generic patterns.
- Report honestly: what is complete, what is not, what was not run. Never claim CI passed unless it did, never claim Fly or Supabase verification, never present sample data as analysis.
- Work in batches, no narration after small steps, one consolidated report with: what is complete, what is being built, what needs Femi's action, what blocks the end-to-end demo, estimated completion, test results and unresolved risks.
- No cosmetic redesign, repeated architecture discussion, or rewrites of accepted M0 to M2 work unless a real defect exists.
