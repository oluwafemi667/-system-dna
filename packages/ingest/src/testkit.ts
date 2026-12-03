/** Test support only (excluded from the build): a real local PostgreSQL with both migrations, and fake ports. */
import { signJobCapability } from "@system-dna/authz";
import { startTestDb, type TestDb } from "@system-dna/db/testdb";
import pg from "pg";
import { Readable } from "node:stream";
import { cpSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { IngestDeps } from "./handler.js";
import { PgWorkerStore } from "./store.js";
import type { Analyzer, Extractor, FetchedArchive, Fetcher, SnapshotView } from "./ports.js";

export const SECRET = "0123456789abcdef0123456789abcdef-test-only";
export const PROJECT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
export const PROJECT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
export const USER_A = "ca000000-0000-4000-8000-00000000000a";
export const USER_B = "cb000000-0000-4000-8000-00000000000b";

export interface Harness {
  db: TestDb;
  pool: pg.Pool;
  store: PgWorkerStore;
  stop(): Promise<void>;
  newJob(project?: string, sha?: string): Promise<{ jobId: string; projectId: string; repoId: number; sha: string; capability: string; payload: { jobId: string; capability: string } }>;
  status(jobId: string): Promise<{ status: string; stage: string | null; reason_code: string | null; attempt: number }>;
}

let n = 0;
export async function startHarness(): Promise<Harness> {
  const db = await startTestDb({ migrations: ["0001_authz_spike.sql", "0002_m3b_ingestion.sql", "0003_graph.sql", "0004_sources_and_reader.sql", "0005_table_nodes.sql"] });
  await db.admin.query(`
    insert into auth.users (id, email) values ('${USER_A}', 'a@x.test'), ('${USER_B}', 'b@x.test');
    insert into public.projects (id, name, repo_id) values ('${PROJECT_A}', 'A', 1), ('${PROJECT_B}', 'B', 2);
    insert into public.project_members values ('${PROJECT_A}', '${USER_A}', 'owner'), ('${PROJECT_B}', '${USER_B}', 'owner');
  `);
  const pool = new pg.Pool({ connectionString: db.workerUrl, max: 6 });
  const h: Harness = {
    db,
    pool,
    store: new PgWorkerStore(pool),
    async stop() {
      await pool.end().catch(() => {});
      await db.stop();
    },
    async newJob(project = PROJECT_A, sha) {
      n += 1;
      const pin = sha ?? n.toString(16).padStart(40, "0");
      const repoId = project === PROJECT_A ? 1 : 2;
      const src = await db.admin.query(
        "insert into public.repository_sources (project_id, owner, repo, repo_id, pinned_sha) values ($1, 'acme', $2, $3, $4) returning id",
        [project, `repo${n}`, repoId, pin],
      );
      // The user-facing enqueue function, exactly as the web app calls it, as the project's owner.
      const user = project === PROJECT_A ? USER_A : USER_B;
      const c = new pg.Client({ connectionString: db.adminUrl });
      await c.connect();
      let jobId: string;
      try {
        await c.query("begin");
        await c.query("set local role authenticated");
        await c.query("select set_config('request.jwt.claim.sub', $1, true)", [user]);
        jobId = (await c.query("select public.create_ingestion_job($1) as r", [src.rows[0].id])).rows[0].r.jobId as string;
        await c.query("commit");
      } finally {
        await c.end();
      }
      const capability = signJobCapability(SECRET, { jobId, projectId: project, repoId, sha: pin }, 3600);
      return { jobId, projectId: project, repoId, sha: pin, capability, payload: { jobId, capability } };
    },
    async status(jobId) {
      return (await db.admin.query("select status, stage, reason_code, attempt from public.jobs where id = $1", [jobId])).rows[0];
    },
  };
  return h;
}

export const SHA256 = "c".repeat(64);

export interface FakeSnapshotOptions {
  files?: Array<{ path: string; quarantined?: boolean }>;
  findings?: Array<{ file: string; type: string; startLine?: number; endLine?: number }>;
  quarantined?: Array<{ file: string; type: string; startLine?: number; endLine?: number }>;
  skipped?: number;
}
export function fakeSnapshot(o: FakeSnapshotOptions = {}): SnapshotView {
  const files = (o.files ?? [{ path: "src/a.ts" }, { path: "src/b.ts" }]).map((f) => ({
    path: f.path, size: 10, sha256: SHA256, language: "typescript" as const, redacted: false, reencoded: false, quarantined: f.quarantined ?? false,
  }));
  return {
    manifest: { skipped: Array.from({ length: o.skipped ?? 0 }, () => ({})), findings: o.findings ?? [] },
    files,
    quarantined: o.quarantined ?? [],
    readFile: () => Buffer.from("x"),
    materialize: () => undefined,
  } as unknown as SnapshotView;
}

export function archiveOf(bytes = 100): FetchedArchive {
  return { stream: Readable.from([Buffer.alloc(bytes)]), bytes: () => bytes };
}
export const okFetcher: Fetcher = { fetch: async () => archiveOf() };
export function okExtractor(snapshot: SnapshotView = fakeSnapshot()): Extractor {
  return { extractorVersion: "ex-test", extract: async (_i, use) => ({ kind: "complete", value: await use(snapshot) }) };
}
export const okAnalyzer: Analyzer = { analyzerVersion: "an-test", analyze: async () => ({ analyzerVersion: "an-test", summary: { nodes: 3, edges: 2 } }) };

export function deps(h: Harness, over: Partial<IngestDeps> = {}): IngestDeps {
  return { store: h.store, fetcher: okFetcher, extractor: okExtractor(), analyzer: okAnalyzer, capabilitySecret: SECRET, workerId: "test-worker", leaseSeconds: 60, heartbeatMs: 40, ...over };
}

/**
 * A SnapshotView backed by a real directory (for example an accuracy-lab fixture). `materialize` copies the real files,
 * so the analyzer reads real bytes through its restricted host. Test support only.
 */
export function dirSnapshot(root: string): SnapshotView {
  const paths: string[] = [];
  const walk = (d: string): void => {
    for (const n of readdirSync(d).sort()) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else paths.push(relative(root, p).split("\\").join("/"));
    }
  };
  walk(root);
  const files = paths.map((path) => ({ path, size: statSync(join(root, path)).size, sha256: SHA256, language: "typescript" as const, redacted: false, reencoded: false, quarantined: false }));
  return {
    manifest: { skipped: [], findings: [] },
    files,
    quarantined: [],
    readFile: (p: string) => readFileSync(join(root, p)),
    materialize: (dest: string) => {
      for (const p of paths) {
        mkdirSync(dirname(join(dest, p)), { recursive: true });
        cpSync(join(root, p), join(dest, p));
      }
    },
  } as unknown as SnapshotView;
}
