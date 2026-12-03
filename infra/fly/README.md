# Fly deployment notes for the extractor

Status: **template only.** The Fly no-network isolation gate (`infra/isolation/fly-test.sh --org <org>`) has not been run.
No untrusted repository may be processed on Fly, or anywhere, until that result exists and is clean.

- `apps/extractor/Dockerfile` has never been built in the authoring environment (no Docker daemon). Build it from the
  repository root: `docker build -f apps/extractor/Dockerfile -t sd-extractor .` and report any failure.
- The base tag `node:22.23.5-bookworm(-slim)` is assumed to exist and is not yet pinned by digest. Pin the digest after the
  first successful build.
- One job per machine: auto destroy, restart policy `no`, no services, no volumes.
- The extractor runs as a confined child (empty network namespace, uid 61234, no capabilities, seccomp, rlimits).
  This amends spec 6.2 (see docs/m3a-report.md). gVisor or a per-job microVM is required before public multi-tenant launch.
- `infra/fly/simulate-layout.sh` runs the real sandbox from the same directory layout the image uses. It proves the layout,
  not the image.
