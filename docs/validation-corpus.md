# Validation corpus

Date: 2026-11-21. Pinned list: `accuracy-lab/repos.lock.json`. Every entry was cloned shallowly on this date and measured; nothing here comes from memory.

## Public repositories

| Repository | License (read from the LICENSE file) | Size class | Frameworks found | Last commit | Allowed use |
|---|---|---|---|---|---|
| vercel/nextjs-subscription-payments | MIT | S (55 TS files) | Next.js, supabase-js, SQL migrations | 2025-01-23 | public demos allowed |
| nextjs/saas-starter | MIT | S (41 TS files) | Next.js, Drizzle | 2025-12-11 | public demos allowed |
| calcom/cal.com | MIT, no carve-outs in the file | L, marginally (5,037 TS files, 550k lines) | Next.js, Prisma, tRPC, Hono | 2026-11-13 | public demos allowed |
| documenso/documenso | AGPL-3.0, has a CLA and a `packages/ee` directory | M (2,342 TS files, 312k lines) | **React Router (Remix app), not Next.js**, Hono, tRPC, Prisma, Kysely | 2026-11-20 | internal only |
| formbricks/formbricks | AGPL-3.0 with proprietary carve-outs: `apps/web/modules/ee` (about 1,300 TypeScript files by path) is under a separate commercial license, and several packages carry their own terms | L (6,408 TS files, 1.09M lines) | Next.js, Prisma | 2026-11-20 | internal only, exclude the `ee` directory |
| midday-ai/midday | AGPL-3.0, and the README says "for non-commercial use", commercial use needs a license | M (2,032 TS files, 349k lines) | Next.js, Hono, tRPC, Drizzle, supabase-js | 2026-06-13 | internal only until a license decision |

## What changed from the spec's candidate list
- Documenso is a Remix / React Router app. The spec described it as a Next.js app. M5 needs a React Router route adapter, not only the Next.js one.
- Three of the six candidates carry AGPL or proprietary terms, and one (Midday) restricts commercial use in its README. A commercial product that shows another project's code in demos or screenshots should not rely on these. They remain useful as **internal** accuracy-lab inputs, which do not distribute the code.
- Only three repositories are cleanly MIT, and two of those are 40 to 55 file starters. The medium and large MIT coverage is effectively cal.com alone.

## Gaps to close before M5
1. No verified MIT or Apache-2.0 repository for Express or Fastify.
2. No medium-size MIT repository using Drizzle or supabase-js table access.
3. No repository in the upper half of size class L or in class XL. Scale tests will use a synthetic generator, shown only in the lab.

I will search for permissively licensed candidates in M4, verify each the same way, and add them to the lock file before M5 depends on them.

## Rules for internal-only repositories
1. Keep them only in the accuracy-lab environment. Never commit their source, put it in fixtures, or include their snippets in screenshots, marketing, documentation or the demo product.
2. Findings (counts, precision, recall) may be published. Their code may not.
3. Exclude directories under separate licenses (for example Formbricks `apps/web/modules/ee`) from analysis input.
4. Revisit with a lawyer before any public launch, as the launch checklist already requires.

## Private repositories: Payflow AI and Farmledger
They were deliberately **not** accessed or cloned in M0. Rules, to apply when you provide them:
1. They never enter `repos.lock.json`, CI, fixtures, screenshots or any committed file. A separate `private-corpus/` directory is ignored by git and lives only on the machine or session that is authorized to hold it.
2. Analysis runs locally. Their source and snippets are never sent to any model provider while Gemini is on the free tier, and never to any external service during validation.
3. Logs record counts and tier ratios only, never source text, file contents or secrets.
4. Published accuracy numbers may include them as "private project A and B", with no names, code or paths.
5. They get the full secret scan first. If either repository contains a secret, the finding is reported to you by location and type only.
6. Deleting them from the lab removes every derived artifact.

I need you to decide how to provide them (see the M0 report).

## Verification method
`git clone --depth 1`, then `git rev-parse HEAD` for the pin, the LICENSE file read directly, file and line counts from `git ls-files`, framework detection by dependency names in every `package.json`. Not verified: transitive dependency licenses and whether any directory contains vendored third-party code.
