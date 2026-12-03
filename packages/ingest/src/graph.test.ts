import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { runIngestionJob } from "./handler.js";
import type { Analyzer } from "./ports.js";
import { deps, dirSnapshot, okExtractor, startHarness, type Harness } from "./testkit.js";
import { typescriptAnalyzer } from "./typescript-analyzer.js";

/** Ingestion with real analysis: real fixtures, real TypeScript analyzer, real local PostgreSQL. Not Supabase. */

const FIXTURES = fileURLToPath(new URL("../../../accuracy-lab/fixtures/", import.meta.url));
let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.stop();
});
const rows = async (sql: string, params: unknown[] = []) => (await h.db.admin.query(sql, params)).rows;

describe("real analysis persisted end to end", () => {
  it("analyzes a fixture, persists nodes, edges and evidence, and completes with an honest completeness flag", async () => {
    const j = await h.newJob();
    const out = await runIngestionJob(deps(h, { extractor: okExtractor(dirSnapshot(`${FIXTURES}barrel`)), analyzer: typescriptAnalyzer() }), j.payload);
    expect(out.kind).toBe("completed");
    const snap = (await rows("select id, status, graph_status, node_count, edge_count, analysis_partial, analyzer_version from public.snapshots where job_id = $1", [j.jobId]))[0];
    expect(snap).toMatchObject({ status: "complete", graph_status: "complete", analysis_partial: [] });
    expect(snap.analyzer_version).toMatch(/^system-dna-typescript-/);
    expect(snap.node_count).toBeGreaterThanOrEqual(7);
    // the exact relationship the ground truth expects, with evidence pointing at the right file and line
    const e = await rows(
      `select g.resolution, ev.file_path, ev.start_line, ev.rule, ev.snippet_hash from public.graph_edges g
         join public.evidence ev on ev.snapshot_id = g.snapshot_id and ev.owner_kind = 'edge' and ev.owner_id = g.edge_id
        where g.snapshot_id = $1 and g.src = 'sym:src/main.ts#run' and g.dst = 'sym:src/a.ts#foo' and g.relation = 'calls'`,
      [snap.id],
    );
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ resolution: "resolved", file_path: "src/main.ts", start_line: 4, rule: "call" });
    expect(e[0].snippet_hash).toMatch(/^[0-9a-f]{32}$/);
    // every stored node and edge has evidence
    expect((await rows("select count(*)::int n from public.graph_nodes n where snapshot_id = $1 and not exists (select 1 from public.evidence e where e.snapshot_id = n.snapshot_id and e.owner_kind = 'node' and e.owner_id = n.node_id)", [snap.id]))[0].n).toBe(0);
    expect((await rows("select count(*)::int n from public.graph_edges g where snapshot_id = $1 and not exists (select 1 from public.evidence e where e.snapshot_id = g.snapshot_id and e.owner_kind = 'edge' and e.owner_id = g.edge_id)", [snap.id]))[0].n).toBe(0);
    // the checkpoint holds counts only
    const cp = (await rows("select artifact from public.job_checkpoints where job_id = $1 and stage = 'analyzing'", [j.jobId]))[0].artifact as Record<string, unknown>;
    expect(Object.values(cp).every((v) => typeof v === "number" || typeof v === "string")).toBe(true);
  });

  it("stores unresolved and inferred relationships with their reasons, never as resolved", async () => {
    const j = await h.newJob();
    await runIngestionJob(deps(h, { extractor: okExtractor(dirSnapshot(`${FIXTURES}dynamic`)), analyzer: typescriptAnalyzer() }), j.payload);
    const snap = (await rows("select id from public.snapshots where job_id = $1", [j.jobId]))[0].id as string;
    const r = await rows("select resolution, dst, reason, relation from public.graph_edges where snapshot_id = $1 and resolution <> 'resolved' order by resolution, relation", [snap]);
    expect(r.map((x) => `${x.relation}:${x.resolution}:${x.dst === null ? "null" : "dst"}`)).toEqual(["imports:inferred:dst", "calls:unresolved:null", "imports:unresolved:null"]);
    expect(r.every((x) => typeof x.reason === "string" && x.reason.length > 0)).toBe(true);
  });

  it("a budget hit is recorded as partial and the snapshot says so", async () => {
    const j = await h.newJob();
    await runIngestionJob(deps(h, { extractor: okExtractor(dirSnapshot(`${FIXTURES}barrel`)), analyzer: typescriptAnalyzer({ budgets: { maxFiles: 2 } }) }), j.payload);
    const s = (await rows("select graph_status, analysis_partial from public.snapshots where job_id = $1", [j.jobId]))[0];
    expect(s.graph_status).toBe("partial");
    expect(s.analysis_partial.map((p: { reason: string }) => p.reason)).toContain("max_files");
  });

  it("an analyzer that emits a dangling edge cannot produce a complete snapshot (the database refuses)", async () => {
    const j = await h.newJob();
    const ev = { file: "src/a.ts", startLine: 1, endLine: 1, snippetHash: "d".repeat(32), analyzer: "t", analyzerVersion: "1", rule: "call" };
    const bad: Analyzer = {
      analyzerVersion: "bad-1",
      analyze: async () => ({
        analyzerVersion: "bad-1",
        summary: { nodes: 1, edges: 1 },
        graph: {
          nodes: [{ id: "file:src/a.ts", kind: "file", name: "a.ts", qualifiedName: "src/a.ts", file: "src/a.ts", evidence: [ev] }],
          edges: [{ id: "e1", src: "file:src/a.ts", dst: "sym:ghost", relation: "calls", resolution: "resolved", evidence: [ev] }],
          complete: true,
          partial: [],
          stats: { nodes: 1 },
        },
      }),
    };
    const out = await runIngestionJob(deps(h, { extractor: okExtractor(dirSnapshot(`${FIXTURES}barrel`)), analyzer: bad }), j.payload);
    expect(out.kind).not.toBe("completed");
    expect((await rows("select status from public.snapshots where job_id = $1", [j.jobId])).every((r) => r.status !== "complete")).toBe(true);
    expect((await h.status(j.jobId)).status).not.toBe("ready");
  });

  it("a retried persisting stage ends with exactly one snapshot and no duplicated graph rows", async () => {
    const j = await h.newJob();
    let crash = true;
    const flaky: Analyzer = {
      analyzerVersion: "flaky-1",
      analyze: async (s, sig) => {
        const real = await typescriptAnalyzer().analyze(s, sig);
        if (crash) {
          crash = false;
          // fail AFTER the graph is built: make the first persist attempt blow up on the database side
          return { ...real, graph: { ...real.graph!, edges: [...real.graph!.edges, { ...real.graph!.edges[0]!, id: "dangling", dst: "sym:ghost" }] } };
        }
        return real;
      },
    };
    const first = await runIngestionJob(deps(h, { extractor: okExtractor(dirSnapshot(`${FIXTURES}barrel`)), analyzer: flaky }), j.payload);
    expect(first.kind).toBe("retry");
    const second = await runIngestionJob(deps(h, { extractor: okExtractor(dirSnapshot(`${FIXTURES}barrel`)), analyzer: flaky }), j.payload);
    expect(second.kind).toBe("completed");
    const snaps = await rows("select id, node_count, edge_count from public.snapshots where job_id = $1", [j.jobId]);
    expect(snaps).toHaveLength(1);
    const n = (await rows("select count(*)::int n from public.graph_nodes where snapshot_id = $1", [snaps[0].id]))[0].n;
    const e = (await rows("select count(*)::int n from public.graph_edges where snapshot_id = $1", [snaps[0].id]))[0].n;
    expect([n, e]).toEqual([snaps[0].node_count, snaps[0].edge_count]);
    expect((await rows("select count(*)::int n from public.graph_edges where snapshot_id = $1 and edge_id = 'dangling'", [snaps[0].id]))[0].n).toBe(0);
  });
});

describe("redacted source text", () => {
  it("stores the text of the analyzed files so the workbench can show evidence in context", async () => {
    const j = await h.newJob();
    await runIngestionJob(deps(h, { extractor: okExtractor(dirSnapshot(`${FIXTURES}barrel`)), analyzer: typescriptAnalyzer() }), j.payload);
    const snap = (await rows("select id from public.snapshots where job_id = $1", [j.jobId]))[0].id as string;
    const r = await rows("select path, content, line_count from public.file_sources where snapshot_id = $1 and path = 'src/main.ts'", [snap]);
    expect(r).toHaveLength(1);
    expect(r[0].content).toContain("export function run()");
    // the evidence line range points at real text in the stored source
    const line = (r[0].content as string).split("\n")[3];
    expect(line).toContain("foo()");
  });

  it("skips binary and invalid UTF-8 instead of storing them lossily", async () => {
    const { selectSources } = await import("./sources.js");
    const files: Record<string, Buffer> = { "a.ts": Buffer.from("ok"), "b.bin": Buffer.from([0xff, 0xfe, 0x00, 0x01]), "c.ts": Buffer.from("nul\u0000inside"), "bom.ts": Buffer.from("﻿x") };
    const snap = { readFile: (p: string) => files[p]! } as never;
    const r = selectSources(snap, Object.keys(files));
    expect(r.records.map((x) => x.path).sort()).toEqual(["a.ts", "bom.ts"]);
    expect(r.records.find((x) => x.path === "bom.ts")?.content).toBe("x");
    expect(r.skipped.binary).toBe(2);
  });
});
