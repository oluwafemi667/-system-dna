# M3a report: safe extraction

Status: **built and tested locally. The Fly no-network gate is NOT passed, because it has not been run.** No untrusted repository has been processed. The only archives the extractor has seen are ones I generated myself (attack fixtures and a three-file demo).

## 1. The gate, stated plainly

Your rule: prove Fly isolation before processing any untrusted repository. I cannot run that proof. It needs a Fly account and a token, and I have neither, and a credential for it must never go through chat. `infra/isolation/fly-test.sh` is written but **has never been executed**. Treat it as untested code until it produces a result file.

What I can say is limited to a local Linux namespace sandbox. That is evidence about the design, not about Fly.

### What you need to do (about 10 minutes, cents of cost)

1. Install `flyctl` and create or choose a Fly organization. Fly will want a payment method on file.
2. In your own terminal, never in chat: `fly auth login`, or create a token and `export FLY_ACCESS_TOKEN=...`.
3. From the repository root: `infra/isolation/fly-test.sh --org YOUR_ORG`
4. Send me the two files it writes under `infra/isolation/results/` (`fly-<stamp>.json` and `.log`). They contain only fake canary values.

The script creates one throwaway machine, runs the matrix unconfined first (the baseline must reach the network, otherwise "cannot reach" proves nothing), then confined, saves the evidence, and destroys the app. It passes only if both conditions hold.

## 2. Architecture amendment you should know about

Spec 6.2 describes the extractor as a separate container fed by the worker. Fly Machines have no "no network" setting, and a remote worker cannot pipe stdin into another machine. So v1 is:

- One job per Fly Machine (a Firecracker VM).
- Inside it, the extractor runs as a **confined child process**: empty network namespace, uid 61234, no capabilities, `no_new_privs`, seccomp filter, rlimits, cgroup limits where writable, read-only minimal root, scrubbed environment, tmpfs scratch with quotas.
- The worker (zone B, credentials) is not in that child's reach, and the child is given nothing to reach.

This is weaker than a separate microVM per extraction. **gVisor or a per-job microVM is still required before public multi-tenant launch.** That condition is carried in the threat model.

## 3. Isolation results (local, this container)

`node infra/isolation/matrix.mjs`: **30/30**, cgroup v1. Also **30/30 with cgroups disabled**, which is the realistic Fly worst case.

The unconfined baseline reached `1.1.1.1:443` and `169.254.169.254:80` (the cloud metadata address), its own loopback listener, its unix socket and a host canary file, so the probes are sensitive. The confined process reached none of them.

Checks: identity (uid, no groups, no capabilities, `no_new_privs`, seccomp active, `setuid(0)` refused), network (only loopback, no host listener, no external or private targets, no unix socket, no DNS, cannot open an inet socket), filesystem (minimal root, host hidden, canary unreadable, environment scrubbed, parent environment unreadable through `/proc`, only the sandbox pid visible, read-only root), tools (mount, unshare, chroot, mknod all fail), resources (processes, disk, memory, CPU, wall-clock), and cleanup.

### Mutation results: does each control get noticed when removed?

| Mutant | Checks that failed |
|---|---|
| network namespace and seccomp both removed | id-seccomp, net-no-interfaces, net-control-tcp, net-external, net-listen |
| network namespace removed | net-no-interfaces (seccomp still blocks sockets: two locks) |
| seccomp removed | id-seccomp, net-listen |
| capabilities kept | id-no-caps |
| environment leaked | fs-env-scrubbed |
| pid namespace removed | fs-pid-ns |
| disk quota removed | res-disk |
| CPU limit removed | res-cpu |
| **no cgroup**, baseline | none (30/30) after the fix below |
| no cgroup, pid rlimit removed | res-pids |
| no cgroup, address-space limit removed | res-memory |
| no cgroup, CPU limit removed | res-cpu |
| **writable root** (read-only remount removed) | **nothing noticed** |
| **private mount propagation** removed | **nothing noticed** |
| **pid rlimit** removed, cgroup present | **nothing noticed** (cgroup covers it; noticed once cgroups are off) |

The three unnoticed rows are honest gaps in the test suite, not proof the controls are useless. Writable root is covered by file permissions for an unprivileged uid. Mount propagation is covered by `unshare`'s private default. The pid rlimit is covered by the cgroup. They are defence in depth that I have not shown to be individually load-bearing.

## 4. The extractor

`apps/extractor`: streaming tar.gz extraction that enforces every limit while reading, never creates links, and writes only plain files under a root it controls.

- Limits: compressed size, uncompressed size, 20:1 expansion ratio (with grace), per-file size, entry count (200,000), depth, path and component length, written-bytes quota, metadata sizes, idle and total timeouts, finding count.
- Paths: absolute, drive, backslash, NUL, control and bidirectional characters, zero-width characters, dot components, Windows reserved names, trailing dot or space, invalid UTF-8 are all refused and recorded, never used.
- Collisions: NFKC plus lowercase keys, file and directory conflicts, duplicate paths (first wins).
- Entries: symlinks, hardlinks, devices, FIFOs, sparse and unknown types are skipped and recorded.
- Node has no `openat`, so the writer uses `O_EXCL|O_NOFOLLOW`, stepwise `mkdir` and `lstat` and `realpath` checks.
- The manifest is untrusted. The worker validates it with zod before using it.
- Bundled to one file (`dist/sd-extract.mjs`, rolldown 1.2.19) so the sandbox needs to see a single read-only file.

### Secrets (`packages/secrets`)

Scanned inside the extractor, before anything else sees the bytes. Credential files are excluded by name without being read. Matches are replaced with a placeholder. Findings carry type, file and line range only, never a value. 72 tests.

### Run inside the sandbox

The real bundle, through the real launcher, on a fixture repo: `ok: true`, `.env` excluded, the planted GitHub token redacted, zero secret values in any output byte. A 300 MB gzip bomb through the same path aborts with `expansion_ratio`. Both are in `src/sandbox.e2e.test.ts`, which runs only where the sandbox can (root, Linux).

## 5. Tests

| Package | Tests |
|---|---|
| config | 35 |
| design-tokens | 35 |
| shared | 19 |
| authz | 12 |
| graph-model | 11 |
| bench | 4 |
| ui | 53 |
| web | 100 |
| secrets | 72 |
| **extractor** | **75** (18 core, 46 attack, 8 secret-leak, 3 sandboxed) |
| db (real PostgreSQL, as the `pgrunner` user) | 44 |

Typecheck 16/16, lint 16/16, build 11/11, `pnpm audit`: no known vulnerabilities. `db` cannot run as root, so it is run as `pgrunner` separately.

CI has **never executed**. The GitHub app cannot see `oluwafemi667/system-dna`. None of the above is a CI result.

## 6. Real defects found by this milestone's tests

1. **Memory was not limited without cgroups.** A process allocating far past the limit exited cleanly. Fixed with an address-space limit and a permanent mutation check.
2. **The scanner missed secrets inside JSON-escaped strings.** Fixed in three patterns.
3. **Secrets in file names reached manifest paths**, and a hint could show part of a token. Such entries are now dropped and hints are redacted before truncation.
4. **The scratch tmpfs stayed mounted**, holding RAM per job. Added `--discard-out`; the caller owns the unmount otherwise. I leaked six mounts before noticing.
5. Test-design mistakes I made and corrected: a header-only flood hit the ratio rule before the entry cap, so the 200,000-entry test now uses incompressible names. A loose top-level file next to the root directory aborts as `multiple_roots`, which is stricter than my test assumed.

One decision I reversed: I briefly excluded `.npmrc` outright, then restored the earlier behaviour (kept, token redacted) because no leak existed and it was a deliberate prior choice.

## 7. Known limits (no overselling)

- **Fly gate not run.** Everything above is local.
- seccomp is a **denylist**, not the spec's allowlist. An allowlist derived from `strace` of real runs is a later task.
- cgroup availability on Fly is unknown. That is why the rlimits are tested alone.
- Scratch is tmpfs, so it counts against the VM's memory.
- Cross-script lookalike characters (Cyrillic `a` against Latin `a`) are not collapsed. Both files are kept.
- The 20:1 expansion rule can reject a legitimate, highly compressible repository.
- Redaction column offsets can shift on redacted lines.
- Pattern and entropy scanning is a **floor, not proof of absence**. Unlabelled random strings in lockfiles are not scanned, by design.
- Three isolation controls are not individually noticed by any check (section 3).
- `fly-test.sh` is untested.

## 8. What is next, in order

1. **You run the Fly gate.** Nothing untrusted is processed until that result is in and clean.
2. Meanwhile, without touching untrusted input: the extractor image (multi-stage, compiles `seccomp-exec`), and the worker-side collector that validates the manifest and audits the returned tree before use.
3. After the gate passes: one real pinned public repository through the full pipeline. Candidate: `vercel/nextjs-subscription-payments` (MIT, 55 TypeScript files, pinned in `accuracy-lab/repos.lock.json`).
4. The Supabase probe stays a prerequisite for M3b. It is yours to run on a disposable project in a separate account, with credentials in environment secrets only.
5. GitHub access for CI is still unresolved. I will not claim CI passed until a run exists.
