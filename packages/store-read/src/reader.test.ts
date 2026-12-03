import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startTestDb, type TestDb } from "@system-dna/db/testdb";
import { createReader, isSnapshotId, type Reader } from "./index.js";

/** Real local PostgreSQL, restricted reader role. Not verified on Supabase. */
let db: TestDb;
let reader: Reader;
const P = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const Q = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const U = "ca000000-0000-4000-8000-00000000000a";
const SHA = "0123456789abcdef0123456789abcdef01234567";
const H = "b".repeat(32);
const ev = (file: string, line: number, rule = "call") => ({ file, startLine: line, endLine: line, snippetHash: H, analyzer: "t", analyzerVersion: "1", rule });
let snapP = "";
let snapQ = "";

async function build(project: string, repoId: number): Promise<string> {
  const s = await db.admin.query("insert into public.repository_sources (project_id, owner, repo, repo_id, pinned_sha) values ($1, 'acme', $2, $3, $4) returning id", [project, `r${repoId}`, repoId, SHA]);
  const asUser = new pg.Client({ connectionString: db.adminUrl });
  await asUser.connect();
  await asUser.query("begin");
  await asUser.query("set local role authenticated");
  await asUser.query("select set_config('request.jwt.claim.sub', $1, true)", [U]);
  const job = (await asUser.query("select public.create_ingestion_job($1) as r", [s.rows[0].id])).rows[0].r.jobId as string;
  await asUser.query("commit");
  await asUser.end();
  const w = new pg.Client({ connectionString: db.workerUrl });
  await w.connect();
  const lease = (await w.query("select public.worker_claim_job($1, 'w') as t", [job])).rows[0].t as string;
  for (const st of ["fetching", "extracting", "analyzing"]) {
    await w.query("select public.worker_begin_stage($1, $2, $3)", [job, lease, st]);
    await w.query("select public.worker_complete_stage($1, $2, $3, '{}'::jsonb)", [job, lease, st]);
  }
  await w.query("select public.worker_begin_stage($1, $2, 'persisting')", [job, lease]);
  await w.query("select public.worker_open_snapshot($1, $2, 'ex-1', 'an-1')", [job, lease]);
  const files = [
    { path: "a.ts", sha256: "a".repeat(64), sizeBytes: 40, language: "typescript", redacted: false },
    { path: "README.md", sha256: "c".repeat(64), sizeBytes: 5, language: "markdown", redacted: false },
  ];
  await w.query("select public.worker_record_files($1, $2, $3::jsonb)", [job, lease, JSON.stringify(files)]);
  await w.query("select public.worker_record_sources($1, $2, $3::jsonb)", [job, lease, JSON.stringify([{ path: "a.ts", content: "export function f() {\n  return g();\n}\nfunction g() {}\n" }])]);
  const nodes = [
    { id: "file:a.ts", kind: "file", name: "a.ts", qualifiedName: "a.ts", file: "a.ts", startLine: 1, endLine: 5, evidence: [ev("a.ts", 1, "file")] },
    { id: "sym:a.ts#f", kind: "function", name: "f", qualifiedName: "f", file: "a.ts", startLine: 1, endLine: 3, exported: true, evidence: [ev("a.ts", 1, "declaration-function")] },
    { id: "sym:a.ts#g", kind: "function", name: "g", qualifiedName: "g", file: "a.ts", startLine: 4, endLine: 4, exported: false, attrs: { entry: "x" }, evidence: [ev("a.ts", 4, "declaration-function")] },
  ];
  await w.query("select public.worker_record_nodes($1, $2, $3::jsonb)", [job, lease, JSON.stringify(nodes)]);
  const edges = [
    { id: "e1", src: "sym:a.ts#f", dst: "sym:a.ts#g", relation: "calls", resolution: "resolved", evidence: [ev("a.ts", 2)] },
    { id: "e2", src: "sym:a.ts#f", dst: null, relation: "calls", resolution: "unresolved", reason: "callee type is any", evidence: [ev("a.ts", 2)] },
  ];
  await w.query("select public.worker_record_edges($1, $2, $3::jsonb)", [job, lease, JSON.stringify(edges)]);
  await w.query("select public.worker_set_graph_meta($1, $2, false, $3::jsonb, $4::jsonb, 3, 2)", [job, lease, JSON.stringify([{ reason: "max_files", detail: "limit" }]), JSON.stringify({ resolved: 1, unresolved: 1 })]);
  await w.query("select public.worker_finish_job($1, $2, 2, 0)", [job, lease]);
  await w.end();
  return (await db.admin.query("select id from public.snapshots where job_id = $1", [job])).rows[0].id as string;
}

beforeAll(async () => {
  db = await startTestDb({ migrations: ["0001_authz_spike.sql", "0002_m3b_ingestion.sql", "0003_graph.sql", "0004_sources_and_reader.sql", "0005_table_nodes.sql"] });
  await db.admin.query(`
    insert into auth.users (id, email) values ('${U}', 'a@x.test');
    insert into public.projects (id, name, repo_id) values ('${P}', 'P', 1), ('${Q}', 'Q', 2);
    insert into public.project_members values ('${P}', '${U}', 'owner'), ('${Q}', '${U}', 'owner');`);
  snapP = await build(P, 1);
  snapQ = await build(Q, 2);
  reader = createReader(db.readerUrl);
}, 180_000);
afterAll(async () => {
  await reader?.close();
  await db?.stop();
});

describe("visibility is decided by the database", () => {
  it("shows nothing until an operator flags the project public_demo", async () => {
    expect(await reader.listAnalyses()).toEqual([]);
    expect(await reader.loadGraph(snapP)).toBeNull();
    expect(await reader.loadSource(snapP, "a.ts")).toBeNull();
  });

  it("then shows only the flagged project's snapshot", async () => {
    await db.admin.query("update public.projects set public_demo = true where id = $1", [P]);
    const list = await reader.listAnalyses();
    expect(list.map((a) => a.id)).toEqual([snapP]);
    expect(list[0]).toMatchObject({ owner: "acme", repo: "r1", commit: SHA, graphStatus: "partial", nodes: 3, edges: 2, files: 2 });
    expect(await reader.loadGraph(snapQ)).toBeNull();
    expect(await reader.loadSource(snapQ, "a.ts")).toBeNull();
  });
});

describe("shaping", () => {
  it("returns nodes, edges and evidence in the graph-model shape, with completeness stated", async () => {
    const g = (await reader.loadGraph(snapP))!;
    expect(g.snapshot).toMatchObject({ graphStatus: "partial", analyzerVersion: "an-1", partial: [{ reason: "max_files", detail: "limit" }], stats: { resolved: 1, unresolved: 1 } });
    expect(g.files).toEqual([
      { path: "README.md", language: "markdown", sizeBytes: 5, redacted: false, hasSource: false },
      { path: "a.ts", language: "typescript", sizeBytes: 40, redacted: false, hasSource: true },
    ]);
    expect(g.nodes.map((n) => n.id)).toEqual(["file:a.ts", "sym:a.ts#f", "sym:a.ts#g"]);
    expect(g.nodes[2]).toMatchObject({ exported: false, attrs: { entry: "x" } });
    expect(g.nodes[0]!.attrs).toBeUndefined();
    const e2 = g.edges.find((e) => e.id === "e2")!;
    expect(e2).toMatchObject({ dst: null, resolution: "unresolved", reason: "callee type is any" });
    expect(e2.evidence[0]).toEqual({ file: "a.ts", startLine: 2, endLine: 2, snippetHash: H, analyzer: "t", analyzerVersion: "1", rule: "call" });
    expect(g.edges.find((e) => e.id === "e1")!.reason).toBeUndefined();
  });

  it("reads source and clamped line ranges", async () => {
    expect((await reader.loadSource(snapP, "a.ts"))).toMatchObject({ path: "a.ts", lineCount: 5 });
    expect(await reader.loadLines(snapP, "a.ts", 2, 3)).toEqual({ startLine: 2, lines: ["  return g();", "}"] });
    expect(await reader.loadLines(snapP, "a.ts", -5, 1)).toEqual({ startLine: 1, lines: ["export function f() {"] });
    expect((await reader.loadLines(snapP, "a.ts", 4, 9999))!.lines.length).toBeLessThanOrEqual(200);
    expect(await reader.loadLines(snapP, "README.md", 1, 1)).toBeNull();
  });
});

describe("hostile input", () => {
  it("rejects malformed ids and paths without querying injection-prone text", async () => {
    for (const bad of ["", "x", "1; drop table snapshots", `${snapP}' or '1'='1`, "../../etc/passwd"]) {
      expect(isSnapshotId(bad)).toBe(false);
      expect(await reader.loadGraph(bad)).toBeNull();
    }
    expect(await reader.loadSource(snapP, "x".repeat(1025))).toBeNull();
    expect(await reader.loadSource(snapP, "a.ts' or '1'='1")).toBeNull();
    expect(await reader.loadSource(snapP, "")).toBeNull();
  });

  it("is read-only at the connection level", async () => {
    const c = new pg.Client({ connectionString: db.readerUrl, options: "-c default_transaction_read_only=on" });
    await c.connect();
    await expect(c.query("update public.projects set name = 'x'")).rejects.toThrow();
    await c.end();
  });
});
