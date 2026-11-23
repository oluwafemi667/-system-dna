# M0 report

Date: 2026-11-21. Scope: M0 only. M1 has not been started and will not start without your approval.

## Verification run today
- Non-db packages: typecheck, lint and tests run from a forced (uncached) turbo run: 19 of 19 tasks successful. Tests: config 20, graph-model 11, design-tokens 27, shared 19, bench 4, authz 12 = 93.
- Database suite: 41 of 41 pass, run as a non-root user on a fresh copy of the repo (PostgreSQL refuses to run as root).
- Total 134 tests. `pnpm audit` reported no known vulnerabilities for the installed set.
- Not run: the GitHub Actions workflow. It is written but there is no remote, so it has never executed.

## Results against each exit criterion

| Exit criterion | Status | Evidence and caveat |
|---|---|---|
| Monorepo and CI | **Met locally, CI unexecuted** | pnpm 12 and Turborepo workspace builds, typechecks, lints and tests. `.github/workflows/ci.yml` exists but has never run, and its action versions are major tags I did not look up |
| Stack audit | **Met, with one exception** | `docs/stack-audit.md`. TypeScript is 6.0.3, not the latest 7.0.2, because 7 has no compiler API that ts-morph needs |
| Supabase spike | **Partly met** | Authorization layers L2 to L5 are proven on real PostgreSQL 18.7 (41 tests, mutation checks that found and fixed a real defect). **Not verified on real Supabase.** The probe (`docs/supabase-probe.md`) now also executes SECURITY DEFINER functions under FORCE RLS with negative controls and reads PUBLIC from the ACL. It passes locally, including on Node 22.12.0, but needs a throwaway Supabase project |
| Demo repo verification | **Met for 6 repos** | `docs/validation-corpus.md`. Only 3 are cleanly MIT. Gaps listed |
| Pricing, terms and cost skeleton | **Met for researched services** | `docs/cost-and-accounts.md`. GitHub terms, IPv4 add-on price, registry and domain prices are not verified |
| Benchmark harness skeleton | **Met** | `accuracy-lab/bench`, first baseline in `docs/budgets.md`. Parse only, single runs on 2 vCPU |
| Threat model v1 | **Met** | `docs/threat-model.md`. 18 threats, each marked tested or designed |
| Custom lint rules | **Met** | no-emoji, no-raw-color, no-large-radius, 20 tests plus a deliberate violation check |

## Cost picture (detail in `docs/cost-and-accounts.md`)
- Development through M7: about 0 to 10 per month.
- First external user: about 49 to 59 per month fixed (Vercel Pro 20, Supabase Pro 25, small Fly worker), plus model usage and a domain.
- One verified AI answer: about 0.9 to 5.6 cents under the spec's token assumptions. The spec's "fraction of a cent" lower bound was too low.
- Accounts to create, in order: Supabase (M2), Sentry (M2), Fly.io (M3a), Gemini key (free for public repos only), Cloudflare R2 optional (M3a), Vercel Pro and a domain only before the first external user.

## Amendments to the spec found in M0
1. TypeScript 6.0.x for the analyzer and tooling (TS 7 has no compiler API).
2. Tailwind 4 needs a CSS `@theme` output, not a JS preset.
3. Documenso is Remix / React Router, so M5 needs a React Router route adapter.
4. The extractor must decode UTF-16 before classifying a file as binary.
5. PUBLIC execute had to be revoked per function, not by schema default privileges (a real defect, fixed).
6. Fly Machines are Firecracker microVMs, which may change the gVisor decision.
7. **Design token change needing your approval:** `text3` moved from #6F7783 to #838B98. The approved value measured 4.11:1 on bg1 and 3.53:1 on bg3, below the 4.5:1 minimum for text. The new value measures 5.41:1 and 4.64:1.

## Unresolved risks
1. Supabase behavior unverified: custom roles, direct versus pooler connection, and the PostgreSQL version differ from my PG 18.7 test database.
2. Fly Machine with no network is unverified. Our extractor and analyzer design depends on it.
3. Fly reaching Supabase over IPv6 is unverified.
4. License exposure: Midday's README restricts commercial use, Formbricks has a proprietary `ee` directory, Documenso and Formbricks are AGPL. They stay internal-only. No MIT Express or Fastify repo and no medium MIT Drizzle repo yet.
5. Vercel Hobby forbids commercial use, so it cannot host the product.
6. Supabase Free allows 2 active projects, and I don't know how many you already use.
7. The CI has never run, and the test database is a beta PostgreSQL package.
8. The hackathon deadline of December 4 comes from a search result and is not confirmed by the Devpost Rules tab. Please check it. If it is correct, 13 days remain and M0 to M7 is a tight plan, so I will say plainly in M1 planning what we cut first.
9. Every accuracy and performance target is still unmeasured except parse speed.

## Decisions needed before M1
1. Approve or reject the `text3` colour change.
2. Accept the TypeScript 6.0.x analyzer line.
3. Confirm the private-repo policy in `docs/validation-corpus.md`, and tell me how Payflow AI and Farmledger will be provided (a local path on your machine, or uploaded to a private location). I have not touched either.
4. Provide a throwaway Supabase project and its connection string to run the probe now, or defer it to M3b. I recommend now, since M3b builds on it. A free project is enough, and it must not hold anything you care about.
5. Tell me how many active Supabase projects you hold.
6. Confirm the deadline from the Devpost Rules tab.

I will wait for your approval before starting M1.
