# Stack audit

Date: 2026-11-21. Method: `npm view <package> version engines peerDependencies` for every planned dependency, then install and run for the ones M0 uses. Advisory check: `pnpm audit` on the installed set returned "No known vulnerabilities found".

## Version policy
Latest stable at audit time, unless a compatibility finding below says otherwise. Versions are pinned exactly (no ranges) in each `package.json` and in `pnpm-lock.yaml`.

## Installed and exercised in M0

| Package | Version | Node engine | Note |
|---|---|---|---|
| pnpm | 12.21.0 | >=18 | Blocks dependency build scripts by default. One exception allowed in `pnpm-workspace.yaml`: `@embedded-postgres/linux-x64` (test-only) |
| turbo | 2.11.13 | none stated | |
| typescript | 6.0.3 (latest is 7.0.2, see finding 1) | >=16.20 | |
| vite | 8.3.8 | n/a | Required peer of vitest |
| vitest | 5.1.1 | ^22.12 or ^24 or >=26 | Peers: vite ^6.4, ^7 or ^8 |
| eslint | 10.15.0 | ^20.19 or ^22.13 or >=24 | |
| typescript-eslint | 8.73.0 | | Peer typescript >=4.8.4 <6.1.0, so TS 7 is also incompatible here |
| @eslint/js | 10.0.1 | | |
| zod | 4.6.7 | | |
| fast-check | 4.10.3 | | |
| ts-morph | 28.0.0 | | Bundles TypeScript 6.0.2 (verified: `ts.version`) |
| pg | 8.23.1 | >=16 | |
| pg-boss | 12.38.2 | >=22.12 | Ran against real PostgreSQL with a dedicated role (4 tests) |
| embedded-postgres | 18.7.0-beta.19 | | Real PostgreSQL 18.7 binaries, test-only, a beta package |
| @types/node | 22.20.5 | | |

## Resolved but not installed yet (to be installed in the milestone that uses them)

| Package | Latest | Notes |
|---|---|---|
| next | 16.4.6 | Peer react ^18.2 or ^19. Node >=20.9 |
| react, react-dom | 19.3.1 | |
| tailwindcss | 4.3.5 | See finding 2 |
| @tanstack/react-query | 5.108.2 | |
| @tanstack/react-table | 9.3.1 | New major, API must be re-checked in M1 |
| @tanstack/react-virtual | 3.14.26 | |
| zustand | 5.1.0 | |
| cmdk | 1.1.1 | |
| lucide-react | 1.77.0 | |
| @radix-ui/react-dialog | 1.3.1 | Other Radix packages resolve per component in M1 |
| sigma | 4.0.6 | See finding 6 |
| graphology | 0.26.0 | |
| graphology-layout-forceatlas2 | 0.10.1 | |
| graphology-communities-louvain | 2.0.2 | |
| @codemirror/view, @codemirror/state | 6.43.15, 6.7.6 | |
| @supabase/supabase-js | 2.119.2 | Node >=22 |
| @supabase/ssr | 0.12.7 | Peer supabase-js ^2.114 |
| @google/genai | 3.6.1 | Node >=22 |
| @octokit/app | 16.1.4 | |
| @sentry/nextjs | 11.16.0 | Peer next ^14, ^15 or ^16. Node >=20.19 <22 or >=22.12 |
| @opentelemetry/api | 1.10.0 | Peer of pg-boss and supabase-js |
| @playwright/test | 1.65.1 | |
| @axe-core/playwright | 4.14.0 | |
| stylelint | 18.1.0 | Node ^22.22.2 or ^24.15 or >=26 |
| web-tree-sitter | 0.27.2 | |
| tar-stream | 3.2.2 | Candidate for the extractor, to be evaluated in M3a |

Node: 22.23.5 is installed here and satisfies every engine requirement above. `.nvmrc` says 22. Node 24 has not been tested.

## Findings that change the plan

1. **TypeScript 7 cannot be used by the analyzer.** `typescript@7.0.2` is the `latest` tag but it is a native build: `require("typescript")` exposes only `version` and `versionMajorMinor`, with no `createProgram` or other compiler API. ts-morph 28.0.0 depends on `@ts-morph/common` and bundles TypeScript 6.0.2. The analyzer therefore runs on the TypeScript 6.0.x line, and repository tooling is pinned to 6.0.3. Risk: analyzed repositories that rely on TypeScript 7 behavior may produce different diagnostics. Track in M4.
2. **Tailwind 4 is configured in CSS, not with a JS preset.** The spec's "Tailwind preset generated from tokens" is obsolete. M1 must emit the tokens as CSS variables inside an `@theme` block.
3. **pnpm 12 blocks dependency build scripts by default.** Handled with an explicit allowlist of one package.
4. **TanStack Table is on a new major (9.x).** The M1 design system must check the API before building the table component.
5. **The test database is PostgreSQL 18.7 from a beta npm package.** Supabase may run a different major version. The Supabase probe (`packages/db/src/supabase-verify.ts`) exists to close that gap.
6. **sigma 4 and graphology 0.26 compatibility is unverified.** sigma declares no peer dependencies. M6 starts with a small spike.
7. **`pnpm audit` covers only what is installed.** It must be re-run as the web stack is added. CI runs it with `--audit-level high`.

## Not verified
Dependabot or Renovate configuration is not set up. GitHub Actions versions in `ci.yml` use major tags (`@v4`) that were not looked up this session.
