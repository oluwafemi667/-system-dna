# Cost picture, accounts and commercial restrictions

Date: 2026-11-21. Every price and limit below was read from the provider's own page on this date, except where marked **not verified**. Prices change, so re-check before paying. Computed figures show their arithmetic and assumptions, and none of them has been measured on the real system yet. All amounts are USD.

## Summary
- **Building M1 to M7 can cost about 0 to 10 USD a month.** Everything needed has a free tier or per-second billing. The one real constraint is that the free tiers carry rules (below) that matter once real users arrive.
- **Before the first external user, plan on about 49 to 59 USD a month of fixed cost** (Vercel Pro, Supabase Pro, a small always-on Fly worker), plus model usage, plus a domain.
- **Model usage is the only cost that scales with use.** A verified AI answer is roughly 1 to 6 cents depending on the model tier, under the stated assumptions.

## Services and accounts

| Service | Needed for | Free tier (verified) | Paid (verified) | Commercial or usage restriction | Create the account |
|---|---|---|---|---|---|
| GitHub | Source, CI, the GitHub App for reading customer repos | not verified this session | not verified | GitHub App terms and publication rules **not verified** | now (you have one); App in M3b |
| Supabase | Database, auth, row level security | 2 active projects, 500 MB database each, paused after 1 week of inactivity, 50,000 monthly active users, 1 GB files, 5 GB egress, **no backups and no point-in-time recovery** | Pro from 25 per month: includes 10 per month compute credit (one Micro instance), 8 GB disk per project (then 0.125 per GB), 250 GB egress (then 0.09 per GB). Team from 599 per month | The pricing page states no commercial restriction for Free. IPv4 add-on price is on a separate page I did not read | M2 (dev project), staging at M3b |
| Vercel | Hosting the web app | Hobby is free with 100 GB data transfer, 1M function invocations, 4 CPU-hours and more | Pro: 20 per month platform fee with 1 deploying seat and 20 usage credit included, extra deploying seats 20 each, viewer seats free. Spend notification defaults to 200 per billing cycle | Terms of Service section 4, quoted: "You shall only use the Services under a Hobby plan for your personal or non-commercial use." Not defined further | not before M2 (local development needs no Vercel); Pro before any external user |
| Fly.io | Control worker and one machine per analysis job | No free tier for new organizations. A personal organization whose monthly bill is under 5 has it waived. 1 trial credit for 7 days | Billed per second. Shared 1x 256 MB 2.19 per month, 512 MB 3.69, 1 GB 6.70, shared 2x 2 GB 13.39, performance 1x 2 GB 33.00, performance 2x 4 GB 66.00 (continuous, cheapest regions). Extra RAM 6.00 per GB per month. Volumes 0.15 per GB per month. Egress 0.02 per GB in North America and Europe, 0.12 per GB in Africa and India | None stated on the pricing page. Choose a North America or Europe region for the cheapest compute and egress | M3a |
| Google Gemini API | Explanations and claim verification | Free tier exists for several models. **On the free tier, content is used to improve Google products** | Paid, per million tokens (input / output): gemini-3.5-flash 1.50 / 9.00, gemini-3.1-flash-lite 0.25 / 1.50, gemini-3.1-pro-preview 2.00 / 12.00, gemini-2.5-flash 0.30 / 2.50, gemini-2.5-flash-lite 0.10 / 0.40. **On the paid tier, content is not used to improve Google products** | Never send non-public code on the free tier | M10 (free key earlier for public repos only) |
| Sentry | Error tracking | Developer plan: 1 user, 5,000 errors, 30-day lookback, no integrations | Team 29 per month, or 26 billed annually, with 50,000 errors | The pricing page says nothing about commercial use of the free plan | M2 |
| Cloudflare R2 | Short-lived archive artifacts, exported snapshots | 10 GB-month storage, 1M Class A and 10M Class B operations per month | 0.015 per GB-month, Class A 4.50 per million, Class B 0.36 per million, **egress free** | Not stated on the pricing page. Whether a card is required at signup is **not verified** | M3a (Supabase Storage with 1 GB free is an alternative) |
| Domain name | Public product site | none | Vercel Pro includes one free first-year domain on 16 listed TLDs including .app, .dev and .tech, for paid Pro teams only (not on a trial). Otherwise the registrar price is **not verified** | n/a | at Pro upgrade |
| Container registry | Images for the extractor, analyzer and worker | **not verified** (GitHub and Fly both offer one) | **not verified** | | M3a |

## Findings that matter

1. **Vercel Hobby cannot be used for the commercial product.** Developing locally needs no Vercel at all. If you want preview deployments before launch, treat Hobby as acceptable only for private, non-public previews, and move to Pro before any external user or paying customer. This is my reading of an undefined phrase; a pre-launch legal review should settle it (it is already on the launch list).
2. **Supabase Free allows 2 active projects.** SYSTEM DNA needs at least a development and a staging project. You already build on Supabase, so check how many active projects your account holds before creating these. If they are used up, SYSTEM DNA starts on Pro (25 per month) or in a separate organization.
3. **Supabase Free has no backups.** Do not keep anything you cannot recreate in the free development project.
4. **Direct Supabase connections use IPv6 by default.** An IPv4 address is a paid add-on on Pro and above, and the session-mode pooler (port 5432) works over IPv4 without it. Whether Fly Machines can reach the direct connection over IPv6 is **not verified**. This must be tested in M3b because the job queue needs a direct or session-mode connection, not the transaction pooler.
5. **Fly Machines run as Firecracker microVMs** ("Application code runs in Firecracker microVMs... based on strong hardware virtualization"). A separate Machine per analysis job therefore already gives hardware-virtualization isolation. This probably changes the "hardened container now, gVisor before launch" decision, because the container runs inside a microVM per job. It is **not verified** that a Machine can be started with no network access, which our design requires for the extractor and analyzer. M3a starts with that test, and the sandbox decision is revisited with its result.
6. **Gemini free versus paid tier.** The free tier is acceptable for development against public repositories. It must never receive Payflow AI, Farmledger, or any customer code. The paid tier requires billing to be enabled.

## Computed cost examples (assumptions stated)

**Analysis job on Fly (per second billing, 30 day month = 2,592,000 s):**
- Small repo, 60 s on performance 1x 2 GB: 33.00 / 2,592,000 x 60 = about 0.0008.
- Large repo, 20 min on performance 2x 4 GB plus 2 GB extra RAM: (66.00 + 12.00) / 2,592,000 x 1,200 = about 0.036.
- These use the spec's own time budgets, not measured times. M4 replaces them with measurements.

**One verified AI answer** (assumed 20,000 context tokens and 1,500 answer tokens, then a verifier call of 5,000 in and 500 out; the assumptions are the spec's, not measured):
- On gemini-3.1-flash-lite for both calls: about 0.009.
- On gemini-3.5-flash for both calls: about 0.056.
- The spec said "a fraction of a cent to a few cents". With these token assumptions the range is 0.9 to 5.6 cents, so the spec's lower bound was too low.
- A full evaluation run of 300 answers (50 questions on each of 6 repos) is about 2.78 on the lite model and 16.65 on the stronger model.

These formulas are implemented and tested in `packages/shared/src/cost.ts` (19 tests, including hand-checked arithmetic and a budget alarm evaluator).

## Cost by phase

| Phase | What runs | Monthly cost |
|---|---|---|
| M1 to M2 | Local development, Supabase Free project, Sentry Developer | about 0 |
| M3 to M7 | Add Fly (a small control worker stopped when not in use, per-job machines at cents), Gemini free key on public repos, R2 or Supabase Storage free tier | about 0 to 10. Fly is waived under 5 per month for a personal organization, which is not the case once the account is a company organization (**not verified**) |
| M10 evaluation runs | Paid Gemini key | 3 to 17 per full run depending on model, so budget 30 to 170 for about ten runs |
| Private beta (first external users) | Vercel Pro 20 + Supabase Pro 25 + always-on Fly worker 3.69 to 13.39 | about 49 to 59 fixed, plus model usage, plus a domain |
| Before public launch | External penetration test, legal review | spec estimate: a few thousand to tens of thousands for the test. **Not a quote** |

The spec's private beta range of 120 to 600 per month is still reasonable once model usage and observability grow, but the fixed part is about 50, not the 20 to 60 for web plus 25 to 100 for database that the spec listed separately.

## Not verified
GitHub plan terms and App publication rules; Supabase IPv4 add-on price; domain registrar prices; container registry pricing; whether Fly's personal-organization waiver applies to this account; whether R2 needs a card; any commercial restriction text for Supabase Free, Sentry Developer or R2 beyond what the pricing pages state (they state none).
