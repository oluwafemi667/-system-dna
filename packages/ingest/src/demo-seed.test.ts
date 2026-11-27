/**
 * Demo seeder, skipped unless SD_DEMO=1. It runs the REAL pipeline (extractor port over a directory, TypeScript analyzer,
 * persistence) over a TRUSTED tree (this repository exported with `git archive` to /tmp/demo-src), then keeps an embedded
 * PostgreSQL up for 25 minutes and writes the restricted reader URL to /tmp/demo-db.txt. Never point it at untrusted code
 * until the Fly isolation gate has passed.
 */
import { it } from "vitest";
import { writeFileSync } from "node:fs";
import { runIngestionJob } from "./handler.js";
import { deps, dirSnapshot, okExtractor, startHarness, PROJECT_A } from "./testkit.js";
import { typescriptAnalyzer } from "./typescript-analyzer.js";

it.skipIf(!process.env.SD_DEMO)("seed a demo database from a trusted tarball and keep it up", async () => {
  const h = await startHarness();
  const j = await h.newJob(PROJECT_A, /^[0-9a-f]{40}$/.test(process.env.SD_DEMO_SHA ?? "") ? process.env.SD_DEMO_SHA : undefined);
  const out = await runIngestionJob(deps(h, { extractor: okExtractor(dirSnapshot("/tmp/demo-src")), analyzer: typescriptAnalyzer({ scratchParent: "/tmp" }) }), j.payload);
  const sha = process.env.SD_DEMO_SHA ?? "";
  if (/^[0-9a-f]{40}$/.test(sha)) await h.db.admin.query("update public.repository_sources set owner = 'oluwafemi667', repo = '-system-dna', pinned_sha = $1 where project_id = $2", [sha, PROJECT_A]).catch(() => undefined);
  await h.db.admin.query("update public.projects set public_demo = true where id = $1", [PROJECT_A]);
  writeFileSync("/tmp/demo-db.txt", `${h.db.readerUrl}\n${JSON.stringify(out)}\n`);
  await new Promise((r) => setTimeout(r, 25 * 60_000));
  await h.stop();
}, 40 * 60_000);
