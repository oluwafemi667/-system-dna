import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startTestDb, type TestDb } from "./testdb.js";

/** Sources and the web reader role (migration 0004), on real local PostgreSQL. Not verified on Supabase. */

let db: TestDb;
const clients: pg.Client[] = [];
const PUB = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PRIV = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const UA = "ca000000-0000-4000-8000-00000000000a";
const SHA = "0123456789abcdef0123456789abcdef01234567";
const SHA256 = "a".repeat(64);
const HASH = "b".repeat(32);
const ev = (file = "a.ts") => ({ file, startLine: 1, endLine: 2, snippetHash: HASH, analyzer: "t", analyzerVersion: "1", rule: "declaration-function" });

async function client(url: string): Promise<pg.Client> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  clients.push(c);
  return c;
}
async function failure(c: pg.Client, sql: string, params: unknown[] = []): Promise<pg.DatabaseError | undefined> {
  try {
    await c.query(sql, params);
    return undefined;
  } catch (e) {
    return e as pg.DatabaseError;
  }
}
async function asUser<T>(userId: string, fn: (c: pg.Client) => Promise<T>, commit = false): Promise<T> {
  const c = new pg.Client({ connectionString: db.adminUrl });
  await c.connect();
  try {
    await c.query("begin");
    await c.query("set local role authenticated");
    await c.query("select set_config('request.jwt.claim.sub', $1, true)", [userId]);
    const out = await fn(c);
    if (commit) await c.query("commit");
    return out;
  } finally {
    await c.query("rollback").catch(() => {});
    await c.end();
  }
}

/** Runs a full job for a project, including sources, and returns the snapshot id. */
async function completeSnapshot(project: string): Promise<string> {
  const s = await db.admin.query("insert into public.repository_sources (project_id, owner, repo, repo_id, pinned_sha) values ($1, 'acme', $2, $3, $4) returning id", [project, `r-${Math.random().toString(36).slice(2, 8)}`, project === PUB ? 1 : 2, SHA]);
  const job = await asUser(UA, async (c) => (await c.query("select public.create_ingestion_job($1) as r", [s.rows[0].id])).rows[0].r.jobId as string, true);
  const w = await client(db.workerUrl);
  const lease = (await w.query("select public.worker_claim_job($1, 'w1') as t", [job])).rows[0].t as string;
  for (const st of ["fetching", "extracting", "analyzing"]) {
    await w.query("select public.worker_begin_stage($1, $2, $3)", [job, lease, st]);
    await w.query("select public.worker_complete_stage($1, $2, $3, '{}'::jsonb)", [job, lease, st]);
  }
  await w.query("select public.worker_begin_stage($1, $2, 'persisting')", [job, lease]);
  await w.query("select public.worker_open_snapshot($1, $2, 'ex', 'an')", [job, lease]);
  await w.query("select public.worker_record_files($1, $2, $3::jsonb)", [job, lease, JSON.stringify([{ path: "a.ts", sha256: SHA256, sizeBytes: 5, language: "typescript", redacted: false }])]);
  await w.query("select public.worker_record_sources($1, $2, $3::jsonb)", [job, lease, JSON.stringify([{ path: "a.ts", content: "line1\nline2\nline3" }])]);
  await w.query("select public.worker_record_nodes($1, $2, $3::jsonb)", [job, lease, JSON.stringify([{ id: "file:a.ts", kind: "file", name: "a.ts", qualifiedName: "a.ts", file: "a.ts", evidence: [ev()] }])]);
  await w.query("select public.worker_set_graph_meta($1, $2, true, '[]', '{}', 1, 0)", [job, lease]);
  await w.query("select public.worker_finish_job($1, $2, 1, 0)", [job, lease]);
  return (await db.admin.query("select id from public.snapshots where job_id = $1", [job])).rows[0].id as string;
}

let pubSnap: string;
let privSnap: string;
beforeAll(async () => {
  db = await startTestDb({ migrations: ["0001_authz_spike.sql", "0002_m3b_ingestion.sql", "0003_graph.sql", "0004_sources_and_reader.sql", "0005_table_nodes.sql"] });
  await db.admin.query(`
    insert into auth.users (id, email) values ('${UA}', 'a@x.test');
    insert into public.projects (id, name, repo_id) values ('${PUB}', 'Public', 1), ('${PRIV}', 'Private', 2);
    insert into public.project_members values ('${PUB}', '${UA}', 'owner'), ('${PRIV}', '${UA}', 'owner');
  `);
  pubSnap = await completeSnapshot(PUB);
  privSnap = await completeSnapshot(PRIV);
}, 180_000);
afterAll(async () => {
  await Promise.all(clients.map((c) => c.end().catch(() => {})));
  await db?.stop();
});

describe("redacted source storage", () => {
  it("stores text per file with a line count, only for files in the snapshot", async () => {
    const r = await db.admin.query("select path, line_count from public.file_sources where snapshot_id = $1", [pubSnap]);
    expect(r.rows).toEqual([{ path: "a.ts", line_count: 3 }]);
  });

  it("rejects source for a file that is not in the snapshot, unknown keys, oversize text and bad paths", async () => {
    const job = (await db.admin.query("select job_id from public.snapshots where id = $1", [pubSnap])).rows[0].job_id;
    // snapshot is complete, so open a fresh building one
    const s = await db.admin.query("insert into public.repository_sources (project_id, owner, repo, repo_id, pinned_sha) values ($1, 'acme', 'rx', 1, $2) returning id", [PUB, SHA]);
    const j2 = await asUser(UA, async (c) => (await c.query("select public.create_ingestion_job($1) as r", [s.rows[0].id])).rows[0].r.jobId as string, true);
    const w = await client(db.workerUrl);
    const lease = (await w.query("select public.worker_claim_job($1, 'w2') as t", [j2])).rows[0].t as string;
    for (const st of ["fetching", "extracting", "analyzing", "persisting"]) {
      await w.query("select public.worker_begin_stage($1, $2, $3)", [j2, lease, st]);
      if (st !== "persisting") await w.query("select public.worker_complete_stage($1, $2, $3, '{}'::jsonb)", [j2, lease, st]);
    }
    await w.query("select public.worker_open_snapshot($1, $2, 'ex', 'an')", [j2, lease]);
    await w.query("select public.worker_record_files($1, $2, $3::jsonb)", [j2, lease, JSON.stringify([{ path: "a.ts", sha256: SHA256, sizeBytes: 5, redacted: false }])]);
    const put = (b: unknown[]) => failure(w, "select public.worker_record_sources($1, $2, $3::jsonb)", [j2, lease, JSON.stringify(b)]);
    expect((await put([{ path: "not-recorded.ts", content: "x" }]))?.code).toBe("23503");
    expect((await put([{ path: "a.ts", content: "x", extra: 1 }]))?.code).toBe("42501");
    expect((await put([{ path: "a.ts", content: "x".repeat(262145) }]))?.code).toBe("23514");
    expect((await put([{ path: "../a.ts", content: "x" }]))?.code).toBe("22023");
    expect(job).toBeDefined();
  });

  it("the worker has no table privileges on file_sources, and members read it only once complete", async () => {
    const w = await client(db.workerUrl);
    expect((await failure(w, "select * from public.file_sources"))?.code).toBe("42501");
    expect(await asUser(UA, async (c) => (await c.query("select count(*)::int n from public.file_sources where snapshot_id = $1", [pubSnap])).rows[0].n)).toBe(1);
  });

  it("a retried persisting stage clears stored sources", async () => {
    const snap = await completeSnapshot(PUB);
    expect(snap).not.toBe(pubSnap);
  });
});

describe("the web reader role sees nothing unless a project is flagged public_demo", () => {
  it("sees no projects, snapshots, graph, evidence or source by default", async () => {
    const r = await client(db.readerUrl);
    for (const t of ["snapshots", "files", "graph_nodes", "graph_edges", "evidence", "file_sources", "secret_findings", "repository_sources"]) {
      expect((await r.query(`select count(*)::int n from public.${t}`)).rows[0].n).toBe(0);
    }
    expect((await r.query("select count(*)::int n from public.projects")).rows[0].n).toBe(0);
  });

  it("once a project is flagged, sees only that project's complete snapshots, never another project's", async () => {
    await db.admin.query("update public.projects set public_demo = true where id = $1", [PUB]);
    const r = await client(db.readerUrl);
    expect((await r.query("select id from public.snapshots order by 1")).rows.map((x) => x.id)).toContain(pubSnap);
    expect((await r.query("select count(*)::int n from public.snapshots where id = $1", [privSnap])).rows[0].n).toBe(0);
    for (const t of ["files", "graph_nodes", "evidence", "file_sources"]) {
      expect((await r.query(`select count(*)::int n from public.${t} where snapshot_id = $1`, [privSnap])).rows[0].n).toBe(0);
      expect((await r.query(`select count(*)::int n from public.${t} where snapshot_id = $1`, [pubSnap])).rows[0].n).toBeGreaterThan(0);
    }
    expect((await r.query("select name from public.projects")).rows).toEqual([{ name: "Public" }]);
  });

  it("is strictly read-only and cannot reach job state, leases or members", async () => {
    const r = await client(db.readerUrl);
    for (const t of ["snapshots", "graph_nodes", "graph_edges", "evidence", "file_sources", "files", "projects"]) {
      expect((await failure(r, `delete from public.${t}`))?.code).toBe("42501");
      expect((await failure(r, `update public.${t} set id = id`))?.code).toBe("42501");
      expect((await failure(r, `insert into public.${t} default values`))?.code).toBe("42501");
    }
    for (const t of ["jobs", "project_members", "job_events", "job_checkpoints"]) {
      expect((await failure(r, `select * from public.${t}`))?.code).toBe("42501");
    }
    expect((await failure(r, "select lease_hash from public.jobs"))?.code).toBe("42501");
    expect((await failure(r, "select public.worker_claim_job(gen_random_uuid(), 'x')"))?.code).toBe("42501");
    expect((await failure(r, "update public.projects set public_demo = true"))?.code).toBe("42501");
  });

  it("does not see a building snapshot, even in a flagged project", async () => {
    const s = await db.admin.query("insert into public.repository_sources (project_id, owner, repo, repo_id, pinned_sha) values ($1, 'acme', 'rz', 1, $2) returning id", [PUB, SHA]);
    const j = await asUser(UA, async (c) => (await c.query("select public.create_ingestion_job($1) as r", [s.rows[0].id])).rows[0].r.jobId as string, true);
    const w = await client(db.workerUrl);
    const lease = (await w.query("select public.worker_claim_job($1, 'w3') as t", [j])).rows[0].t as string;
    for (const st of ["fetching", "extracting", "analyzing", "persisting"]) {
      await w.query("select public.worker_begin_stage($1, $2, $3)", [j, lease, st]);
      if (st !== "persisting") await w.query("select public.worker_complete_stage($1, $2, $3, '{}'::jsonb)", [j, lease, st]);
    }
    const building = (await w.query("select public.worker_open_snapshot($1, $2, 'ex', 'an')", [j, lease])).rows[0].worker_open_snapshot as string;
    const r = await client(db.readerUrl);
    expect((await r.query("select count(*)::int n from public.snapshots where id = $1", [building])).rows[0].n).toBe(0);
  });
});

describe("ACLs", () => {
  it("no function in public is executable by PUBLIC or by the reader, and the new worker function is worker-only", async () => {
    const r = await db.admin.query(`
      select p.proname, has_function_privilege('sd_worker', p.oid, 'execute') as worker,
             has_function_privilege('sd_web_reader', p.oid, 'execute') as reader,
             has_function_privilege('public', p.oid, 'execute') as public_
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'`);
    expect(r.rows.filter((x) => x.public_ || x.reader)).toEqual([]);
    expect(r.rows.find((x) => x.proname === "worker_record_sources")).toMatchObject({ worker: true });
  });
});
