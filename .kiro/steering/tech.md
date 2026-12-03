# Technology and commands

- pnpm monorepo with Turborepo. TypeScript 6, Node 22, vitest, Playwright, axe.
- apps/web: Next.js 16, React 19, Tailwind CSS 4. Reads data through packages/store-read (PostgreSQL reader role, or a static bundle in apps/web/demo-data).
- packages/analyzer: TypeScript analyzer using a restricted read-only compiler host.
- packages/graph-model: node kinds, edge kinds, tiers and validation. Consumed through its built dist: rebuild after source changes.
- packages/db: migrations, forced row level security, worker functions. packages/secrets: secret scanner used before anything is stored.
- Checks: `pnpm -r typecheck`, `pnpm -r lint`, `pnpm -r test`. Database tests need real PostgreSQL and run in CI.
- Visual regression baselines are generated on the CI image. Do not regenerate them locally.
