import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startTestDb, type TestDb } from "./testdb.js";

/** M4: graph persistence (nodes, edges, evidence) per snapshot, on real local PostgreSQL. Not verified on Supabase. */

let db: TestDb;
const clients: pg.Client[] = [];
const PA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const UA = "ca000000-0000-4000-8000-00000000000a";
const UB = "cb000000-0000-4000-8000-00000000000b";
const UVIEW = "cc000000-0000-4000-8000-00000000000c";
const SHA = "0123456789abcdef0123456789abcdef01234567";
const SHA256 = "a".repeat(64);
const HASH = "b".repeat(32);

async function newWorker(): Promise<pg.Client> {
  const c = new pg.Client({ connectionString: db.workerUrl });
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
async function newJob(project: string, user: string): Promise<string> {
  const s = await db.admin.query(
    "insert into public.repository_sources (project_id, owner, repo, repo_id, pinned_sha) values ($1, 'acme', $2, $3, $4) returning id",
    [project, `repo-${Math.random().toString(36).slice(2, 8)}`, project === PA ? 1 : 2, SHA],
  );
  return asUser(user, async (c) => (await c.query("select public.create_ingestion_job($1) as r", [s.rows[0].id])).rows[0].r.jobId as string, true);
}
const begin = (w: pg.Client, j: string, t: string, s: string) => w.query("select public.worker_begin_stage($1, $2, $3)", [j, t, s]);
const done = (w: pg.Client, j: string, t: string, s: string) => w.query("select public.worker_complete_stage($1, $2, $3, '{}'::jsonb)", [j, t, s]);

/** A job in the persisting stage with an open snapshot and one file recorded. */
async function persisting(project = PA, user = UA): Promise<{ w: pg.Client; job: string; lease: string }> {
  const job = await newJob(project, user);
  const w = await newWorker();
  const lease = (await w.query("select public.worker_claim_job($1, 'w1') as t", [job])).rows[0].t as string;
  for (const s of ["fetching", "extracting", "analyzing"]) {
    await begin(w, job, lease, s);
    await done(w, job, lease, s);
  }
  await begin(w, job, lease, "persisting");
  await w.query("select public.worker_open_snapshot($1, $2, 'ex-1', 'an-1')", [job, lease]);
  await w.query("select public.worker_record_files($1, $2, $3::jsonb)", [job, lease, JSON.stringify([{ path: "a.ts", sha256: SHA256, sizeBytes: 10, language: "typescript", redacted: false }])]);
  return { w, job, lease };
}
const ev = (file = "a.ts", extra: object = {}) => ({ file, startLine: 1, endLine: 2, snippetHash: HASH, analyzer: "t", analyzerVersion: "1", rule: "declaration-function", ...extra });
const node = (id: string, kind = "function", extra: object = {}) => ({ id, kind, name: id, qualifiedName: id, file: "a.ts", startLine: 1, endLine: 2, evidence: [ev()], ...extra });
const edge = (id: string, src: string, dst: string | null, resolution = "resolved", extra: object = {}) => ({ id, src, dst, relation: "calls", resolution, ...(resolution === "resolved" ? {} : { reason: "because" }), evidence: [ev()], ...extra });
const nodes = (c: pg.Client, j: string, l: string, b: unknown[]) => c.query("select public.worker_record_nodes($1, $2, $3::jsonb) as n", [j, l, JSON.stringify(b)]);
const edges = (c: pg.Client, j: string, l: string, b: unknown[]) => c.query("select public.worker_record_edges($1, $2, $3::jsonb) as n", [j, l, JSON.stringify(b)]);
const meta = (c: pg.Client, j: string, l: string, nn: number, ne: number, complete = true, partial: unknown[] = []) =>
  c.query("select public.worker_set_graph_meta($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7)", [j, l, complete, JSON.stringify(partial), JSON.stringify({ resolved: 1 }), nn, ne]);
const finish = (c: pg.Client, j: string, l: string) => c.query("select public.worker_finish_job($1, $2, 1, 0)", [j, l]);

beforeAll(async () => {
  db = await startTestDb({ migrations: ["0001_authz_spike.sql", "0002_m3b_ingestion.sql", "0003_graph.sql", "0005_table_nodes.sql"] });
  await db.admin.query(`
    insert into auth.users (id, email) values ('${UA}', 'a@x.test'), ('${UB}', 'b@x.test'), ('${UVIEW}', 'v@x.test');
    insert into public.projects (id, name, repo_id) values ('${PA}', 'A', 1), ('${PB}', 'B', 2);
    insert into public.project_members values ('${PA}', '${UA}', 'owner'), ('${PB}', '${UB}', 'owner'), ('${PA}', '${UVIEW}', 'viewer');
  `);
}, 180_000);
afterAll(async () => {
  await Promise.all(clients.map((c) => c.end().catch(() => {})));
  await db?.stop();
});

describe("ACLs", () => {
  it("no function in public is executable by PUBLIC; new worker functions go to the worker only; helpers to nobody", async () => {
    const r = await db.admin.query(`
      select p.proname, has_function_privilege('sd_worker', p.oid, 'execute') as worker,
             has_function_privilege('authenticated', p.oid, 'execute') as authed,
             has_function_privilege('public', p.oid, 'execute') as public_
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'`);
    const by = Object.fromEntries(r.rows.map((x) => [x.proname as string, x]));
    expect(r.rows.filter((x) => x.public_)).toEqual([]);
    for (const f of ["worker_record_nodes", "worker_record_edges", "worker_set_graph_meta"]) expect(by[f]).toMatchObject({ worker: true, authed: false, public_: false });
    for (const f of ["_valid_attrs", "_insert_evidence"]) expect(by[f]).toMatchObject({ worker: false, authed: false, public_: false });
  });

  it("the worker has no table privileges on the graph tables", async () => {
    const w = await newWorker();
    for (const t of ["graph_nodes", "graph_edges", "evidence"]) {
      expect((await failure(w, `select * from public.${t}`))?.code).toBe("42501");
      expect((await failure(w, `insert into public.${t} default values`))?.code).toBe("42501");
      expect((await failure(w, `delete from public.${t}`))?.code).toBe("42501");
    }
  });

  it("evidence has no column that could carry source text", async () => {
    const r = await db.admin.query("select column_name from information_schema.columns where table_name = 'evidence' order by 1");
    expect(r.rows.map((x) => x.column_name)).toEqual(["analyzer", "analyzer_version", "end_line", "file_path", "id", "owner_id", "owner_kind", "project_id", "rule", "snapshot_id", "snippet_hash", "start_line"]);
  });
});

describe("round trip and visibility", () => {
  it("stores nodes, edges and evidence, completes, and shows them to members only once complete", async () => {
    const { w, job, lease } = await persisting();
    await nodes(w, job, lease, [node("sym:a.ts#f"), node("sym:a.ts#g"), node("external:zod", "external", { file: undefined, evidence: [ev("a.ts")] }), node("table:users", "table", { file: undefined, evidence: [ev("a.ts")] })]);
    await edges(w, job, lease, [edge("e1", "sym:a.ts#f", "sym:a.ts#g"), edge("e2", "sym:a.ts#f", null, "unresolved"), edge("e3", "sym:a.ts#g", "external:zod", "inferred"), edge("e4", "sym:a.ts#f", "table:users", "inferred")]);
    const snap = (await db.admin.query("select id from public.snapshots where job_id = $1", [job])).rows[0].id as string;

    // building: invisible to members
    expect(await asUser(UA, async (c) => (await c.query("select count(*)::int n from public.graph_nodes where snapshot_id = $1", [snap])).rows[0].n)).toBe(0);

    await meta(w, job, lease, 4, 4, true);
    await finish(w, job, lease);

    const read = (u: string, t: string) => asUser(u, async (c) => (await c.query(`select count(*)::int n from public.${t} where snapshot_id = $1`, [snap])).rows[0].n as number);
    expect(await read(UA, "graph_nodes")).toBe(4);
    expect(await read(UA, "graph_edges")).toBe(4);
    expect(await read(UA, "evidence")).toBe(8);
    expect(await read(UVIEW, "graph_edges")).toBe(4);
    expect(await read(UB, "graph_nodes")).toBe(0);
    expect(await read(UB, "evidence")).toBe(0);
    const s = (await db.admin.query("select status, graph_status, node_count, edge_count from public.snapshots where id = $1", [snap])).rows[0];
    expect(s).toEqual({ status: "complete", graph_status: "complete", node_count: 4, edge_count: 4 });
  });

  it("members cannot write graph rows", async () => {
    for (const t of ["graph_nodes", "graph_edges", "evidence"]) {
      const err = await asUser(UA, async (c) => failure(c, `delete from public.${t}`));
      expect(err?.code).toBe("42501");
    }
  });
});

describe("evidence and tier rules are enforced by the database", () => {
  it.each([
    ["a node without evidence", (j: string, l: string, w: pg.Client) => nodes(w, j, l, [node("n1", "function", { evidence: [] })]), "23514"],
    ["an evidence entry with source text", (j: string, l: string, w: pg.Client) => nodes(w, j, l, [node("n1", "function", { evidence: [ev("a.ts", { text: "secret()" })] })]), "42501"],
    ["a bad snippet hash", (j: string, l: string, w: pg.Client) => nodes(w, j, l, [node("n1", "function", { evidence: [ev("a.ts", { snippetHash: "not-hex" })] })]), "23514"],
    ["an evidence path that escapes", (j: string, l: string, w: pg.Client) => nodes(w, j, l, [node("n1", "function", { evidence: [ev("../x.ts")] })]), "22023"],
    ["an unknown node key", (j: string, l: string, w: pg.Client) => nodes(w, j, l, [node("n1", "function", { source: "code" })]), "42501"],
    ["nested attrs", (j: string, l: string, w: pg.Client) => nodes(w, j, l, [node("n1", "function", { attrs: { a: { b: 1 } } })]), "22023"],
    ["a non-external node without a file", (j: string, l: string, w: pg.Client) => nodes(w, j, l, [node("n1", "function", { file: undefined })]), "23514"],
    ["an unknown kind", (j: string, l: string, w: pg.Client) => nodes(w, j, l, [node("n1", "wizard")]), "23514"],
    ["an edge without evidence", (j: string, l: string, w: pg.Client) => edges(w, j, l, [edge("e1", "a", "b", "resolved", { evidence: [] })]), "23514"],
    ["a resolved edge with no destination", (j: string, l: string, w: pg.Client) => edges(w, j, l, [edge("e1", "a", null, "resolved")]), "23514"],
    ["an unresolved edge with no reason", (j: string, l: string, w: pg.Client) => edges(w, j, l, [{ ...edge("e1", "a", null, "unresolved"), reason: undefined }]), "23514"],
    ["an inferred edge with no reason", (j: string, l: string, w: pg.Client) => edges(w, j, l, [{ ...edge("e1", "a", "b", "inferred"), reason: undefined }]), "23514"],
    ["an unknown relation", (j: string, l: string, w: pg.Client) => edges(w, j, l, [edge("e1", "a", "b", "resolved", { relation: "teleports" })]), "23514"],
  ])("rejects %s", async (_name, run, code) => {
    const { w, job, lease } = await persisting();
    const err = await failure(w, "select 1").then(async () => {
      try {
        await run(job, lease, w);
        return undefined;
      } catch (e) {
        return e as pg.DatabaseError;
      }
    });
    expect(err?.code).toBe(code);
  });

  it("refuses to finish when an edge points at a node that does not exist", async () => {
    const { w, job, lease } = await persisting();
    await nodes(w, job, lease, [node("sym:a.ts#f")]);
    await edges(w, job, lease, [edge("e1", "sym:a.ts#f", "sym:missing.ts#ghost")]);
    await meta(w, job, lease, 1, 1, true);
    expect((await failure(w, "select public.worker_finish_job($1, $2, 1, 0)", [job, lease]))?.code).toBe("23514");
    expect((await db.admin.query("select status from public.snapshots where job_id = $1", [job])).rows[0].status).toBe("building");
  });

  it("refuses to finish when an edge's source node does not exist", async () => {
    const { w, job, lease } = await persisting();
    await nodes(w, job, lease, [node("sym:a.ts#f")]);
    await edges(w, job, lease, [edge("e1", "sym:ghost", "sym:a.ts#f")]);
    await meta(w, job, lease, 1, 1, true);
    expect((await failure(w, "select public.worker_finish_job($1, $2, 1, 0)", [job, lease]))?.code).toBe("23514");
  });

  it("detects a lost batch: counts must match the rows", async () => {
    const { w, job, lease } = await persisting();
    await nodes(w, job, lease, [node("n1"), node("n2")]);
    expect((await failure(w, "select public.worker_set_graph_meta($1, $2, true, '[]', '{}', 3, 0)", [job, lease]))?.code).toBe("55000");
  });

  it("a complete analysis cannot carry partial markers, and partial markers are validated", async () => {
    const { w, job, lease } = await persisting();
    await nodes(w, job, lease, [node("n1")]);
    expect((await failure(w, "select public.worker_set_graph_meta($1, $2, true, $3::jsonb, '{}', 1, 0)", [job, lease, JSON.stringify([{ reason: "max_files", detail: "x" }])]))?.code).toBe("22023");
    expect((await failure(w, "select public.worker_set_graph_meta($1, $2, false, $3::jsonb, '{}', 1, 0)", [job, lease, JSON.stringify([{ reason: "max_files", detail: "x", extra: 1 }])]))?.code).toBe("22023");
    await meta(w, job, lease, 1, 0, false, [{ reason: "max_files", detail: "limit reached" }]);
    expect((await db.admin.query("select graph_status, analysis_partial from public.snapshots where job_id = $1", [job])).rows[0]).toEqual({ graph_status: "partial", analysis_partial: [{ reason: "max_files", detail: "limit reached" }] });
  });
});

describe("immutability and retry", () => {
  it("a completed snapshot's graph cannot be changed by the worker", async () => {
    const { w, job, lease } = await persisting();
    await nodes(w, job, lease, [node("n1")]);
    await meta(w, job, lease, 1, 0, true);
    await finish(w, job, lease);
    // The lease is cleared at finish, so the lease check refuses first.
    expect((await failure(w, "select public.worker_record_nodes($1, $2, $3::jsonb)", [job, lease, JSON.stringify([node("n2")])]))?.code).toBe("42501");
    expect((await db.admin.query("select count(*)::int n from public.graph_nodes where snapshot_id = (select id from public.snapshots where job_id = $1)", [job])).rows[0].n).toBe(1);
  });

  it("row level security alone also refuses writes to a complete snapshot, even for the definer role with a valid project pin", async () => {
    const { w, job, lease } = await persisting();
    await nodes(w, job, lease, [node("n1")]);
    await meta(w, job, lease, 1, 0, true);
    await finish(w, job, lease);
    const snap = (await db.admin.query("select id from public.snapshots where job_id = $1", [job])).rows[0].id as string;
    const c = new pg.Client({ connectionString: db.adminUrl });
    await c.connect();
    clients.push(c);
    for (const sql of [
      `insert into public.graph_nodes (project_id, snapshot_id, node_id, kind, name, qualified_name, file_path) values ('${PA}', '${snap}', 'late', 'function', 'late', 'late', 'a.ts')`,
      `insert into public.evidence (project_id, snapshot_id, owner_kind, owner_id, file_path, start_line, end_line, snippet_hash, analyzer, analyzer_version, rule) values ('${PA}', '${snap}', 'node', 'n1', 'a.ts', 1, 1, '${HASH}', 't', '1', 'x')`,
    ]) {
      await c.query("begin");
      await c.query("set local role sd_definer");
      await c.query(`select set_config('app.job_project_id', '${PA}', true)`);
      expect((await failure(c, sql))?.code).toBe("42501");
      await c.query("rollback");
    }
    for (const t of ["graph_nodes", "graph_edges", "evidence"]) {
      await c.query("begin");
      await c.query("set local role sd_definer");
      await c.query(`select set_config('app.job_project_id', '${PA}', true)`);
      const r = await c.query(`delete from public.${t} where snapshot_id = $1`, [snap]);
      expect(r.rowCount).toBe(0);
      await c.query("rollback");
    }
  });

  it("re-opening the snapshot on a retry clears every graph row", async () => {
    const { w, job, lease } = await persisting();
    await nodes(w, job, lease, [node("n1")]);
    await edges(w, job, lease, [edge("e1", "n1", "n1")]);
    await meta(w, job, lease, 1, 1, true);
    await w.query("select public.worker_open_snapshot($1, $2, 'ex-1', 'an-1')", [job, lease]);
    const c = async (t: string) => (await db.admin.query(`select count(*)::int n from public.${t} where snapshot_id = (select id from public.snapshots where job_id = $1)`, [job])).rows[0].n as number;
    expect([await c("graph_nodes"), await c("graph_edges"), await c("evidence")]).toEqual([0, 0, 0]);
    expect((await db.admin.query("select graph_status, node_count from public.snapshots where job_id = $1", [job])).rows[0]).toEqual({ graph_status: "none", node_count: 0 });
  });

  it("a job from another project cannot write into this one's snapshot (the project is derived from the job)", async () => {
    const a = await persisting(PA, UA);
    const b = await persisting(PB, UB);
    await nodes(b.w, b.job, b.lease, [node("sym:b#x")]);
    expect((await db.admin.query("select count(*)::int n from public.graph_nodes where snapshot_id = (select id from public.snapshots where job_id = $1)", [a.job])).rows[0].n).toBe(0);
    expect((await failure(a.w, "select public.worker_record_nodes($1, $2, $3::jsonb)", [a.job, b.lease, JSON.stringify([node("x")])]))).toBeDefined();
  });
});
