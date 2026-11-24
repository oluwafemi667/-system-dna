import { signJobCapability } from "@system-dna/authz";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AnalysisError, StoreError, type Fetcher } from "./ports.js";
import { FetchError } from "./fetcher.js";
import { runIngestionJob, type IngestLogEvent } from "./handler.js";
import { PROJECT_A, SECRET, USER_A, archiveOf, deps, fakeSnapshot, okAnalyzer, okExtractor, startHarness, type Harness } from "./testkit.js";
import { collectorExtractor } from "./adapters.js";

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 180_000);
afterAll(async () => {
  await h?.stop();
});

const rows = async (sql: string, params: unknown[] = []) => (await h.db.admin.query(sql, params)).rows;

describe("happy path", () => {
  it("claims, runs all stages, persists the snapshot and completes", async () => {
    const j = await h.newJob();
    const logs: IngestLogEvent[] = [];
    const snap = fakeSnapshot({
      files: [{ path: "src/a.ts" }, { path: "src/b.ts" }, { path: "leaked.ts", quarantined: true }],
      findings: [{ file: "src/a.ts", type: "github_token", startLine: 2, endLine: 2 }],
      quarantined: [{ file: "leaked.ts", type: "stripe_key", startLine: 1, endLine: 1 }],
    });
    const out = await runIngestionJob(deps(h, { extractor: okExtractor(snap), log: (e) => logs.push(e) }), j.payload);
    expect(out).toEqual({ kind: "completed", files: 2, findings: 2 });
    expect(await h.status(j.jobId)).toMatchObject({ status: "ready", attempt: 1 });
    const snapRow = (await rows("select status, file_count, finding_count, commit_sha, extractor_version, analyzer_version from public.snapshots where job_id = $1", [j.jobId]))[0];
    expect(snapRow).toEqual({ status: "complete", file_count: 2, finding_count: 2, commit_sha: j.sha, extractor_version: "ex-test", analyzer_version: "an-test" });
    expect((await rows("select path from public.files order by path")).map((r) => r.path)).toEqual(expect.arrayContaining(["src/a.ts", "src/b.ts"]));
    // A file quarantined by the second scan is NOT stored, and shows up as a finding instead.
    expect((await rows("select 1 from public.files f join public.snapshots s on s.id = f.snapshot_id where s.job_id = $1 and f.path = 'leaked.ts'", [j.jobId]))).toHaveLength(0);
    const finds = await rows("select file_path, finding_type from public.secret_findings f join public.snapshots s on s.id = f.snapshot_id where s.job_id = $1 order by 2", [j.jobId]);
    expect(finds).toEqual([{ file_path: "src/a.ts", finding_type: "github_token" }, { file_path: "leaked.ts", finding_type: "rescan_stripe_key" }]);
    const cps = await rows("select stage, artifact from public.job_checkpoints where job_id = $1 order by stage", [j.jobId]);
    expect(cps.map((c) => c.stage)).toEqual(["analyzing", "extracting", "fetching"]);
    expect(cps.find((c) => c.stage === "analyzing")?.artifact).toEqual({ analyzerVersion: "an-test", nodes: 3, edges: 2 });
    // Logs carry ids, stages and codes only.
    for (const e of logs) expect(Object.keys(e).every((k) => ["event", "jobId", "stage", "code"].includes(k))).toBe(true);
  });

  it("writes a large snapshot in batches", async () => {
    const j = await h.newJob();
    const files = Array.from({ length: 4500 }, (_, i) => ({ path: `src/f${i}.ts` }));
    const out = await runIngestionJob(deps(h, { extractor: okExtractor(fakeSnapshot({ files })), batchSize: 1000 }), j.payload);
    expect(out).toMatchObject({ kind: "completed", files: 4500 });
    expect((await rows("select file_count from public.snapshots where job_id = $1", [j.jobId]))[0].file_count).toBe(4500);
  });

  it("verifies the repo before fetching, and a verifier failure stops the job before any bytes", async () => {
    const j = await h.newJob();
    let fetched = false;
    const fetcher: Fetcher = { fetch: async () => ((fetched = true), archiveOf()) };
    const verifier = { verify: async () => { throw new FetchError("repo_mismatch", false); } };
    const out = await runIngestionJob(deps(h, { fetcher, verifier }), j.payload);
    expect(out).toEqual({ kind: "failed", code: "fetch_repo_mismatch" });
    expect(fetched).toBe(false);
    expect(await h.status(j.jobId)).toMatchObject({ status: "failed", reason_code: "fetch_repo_mismatch" });
  });
});

describe("forged, tampered and replayed messages", () => {
  it("rejects bad payload shapes without touching the database", async () => {
    for (const bad of [null, {}, { jobId: "x" }, { jobId: "11111111-1111-4111-8111-111111111111" }, { jobId: "11111111-1111-4111-8111-111111111111", capability: "short" }, { jobId: "11111111-1111-4111-8111-111111111111", capability: "x".repeat(40), extra: 1 }]) {
      expect(await runIngestionJob(deps(h), bad)).toEqual({ kind: "rejected", code: "bad_payload" });
    }
  });

  it("rejects a token signed with another secret, a tampered token, an expired token and a token for another job", async () => {
    const j = await h.newJob();
    const other = await h.newJob();
    const wrongSecret = signJobCapability("f".repeat(40), { jobId: j.jobId, projectId: j.projectId, repoId: j.repoId, sha: j.sha }, 3600);
    const tampered = j.capability.slice(0, -3) + (j.capability.endsWith("AAA") ? "BBB" : "AAA");
    const expired = signJobCapability(SECRET, { jobId: j.jobId, projectId: j.projectId, repoId: j.repoId, sha: j.sha }, 60, Date.now() - 3_600_000);
    const cases: Array<[string, unknown, string]> = [
      ["wrong secret", { jobId: j.jobId, capability: wrongSecret }, "capability_bad_signature"],
      ["tampered", { jobId: j.jobId, capability: tampered }, "capability_bad_signature"],
      ["expired", { jobId: j.jobId, capability: expired }, "capability_expired"],
      ["another job's token", { jobId: j.jobId, capability: other.capability }, "capability_mismatch"],
      ["garbage", { jobId: j.jobId, capability: "not.a.token-at-all-but-long-enough" }, "capability_malformed"],
    ];
    for (const [name, payload, code] of cases) {
      expect(await runIngestionJob(deps(h), payload), name).toEqual({ kind: "rejected", code });
    }
    // None of those reached the database: the job was never claimed.
    expect(await h.status(j.jobId)).toMatchObject({ status: "queued", attempt: 0 });
  });

  it("a validly signed capability whose claims disagree with the job row is refused after the claim, non-retryably", async () => {
    for (const wrong of [{ sha: "9".repeat(40) }, { repoId: 99 }, { projectId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd" }]) {
      const fresh = await h.newJob();
      const forged = signJobCapability(SECRET, { jobId: fresh.jobId, projectId: fresh.projectId, repoId: fresh.repoId, sha: fresh.sha, ...wrong }, 3600);
      const out = await runIngestionJob(deps(h), { jobId: fresh.jobId, capability: forged });
      expect(out).toEqual({ kind: "failed", code: "capability_mismatch" });
      expect(await h.status(fresh.jobId)).toMatchObject({ status: "failed", reason_code: "capability_mismatch" });
    }
  });

  it("a replay after completion is ignored and does no work", async () => {
    const j = await h.newJob();
    await runIngestionJob(deps(h), j.payload);
    let fetched = false;
    const out = await runIngestionJob(deps(h, { fetcher: { fetch: async () => ((fetched = true), archiveOf()) } }), j.payload);
    expect(out).toEqual({ kind: "ignored", code: "job_terminal" });
    expect(fetched).toBe(false);
    expect((await rows("select count(*)::int as n from public.snapshots where job_id = $1", [j.jobId]))[0].n).toBe(1);
  });

  it("an unknown job id is ignored", async () => {
    const id = "99999999-9999-4999-8999-999999999999";
    const cap = signJobCapability(SECRET, { jobId: id, projectId: PROJECT_A, repoId: 1, sha: "a".repeat(40) }, 3600);
    expect(await runIngestionJob(deps(h), { jobId: id, capability: cap })).toEqual({ kind: "ignored", code: "not_found" });
  });
});

describe("failure classification, retries and poison", () => {
  it("a retryable failure returns the job to queued; the same stage failing twice is poison", async () => {
    const j = await h.newJob();
    const flaky: Fetcher = { fetch: async () => { throw new FetchError("timeout", true); } };
    expect(await runIngestionJob(deps(h, { fetcher: flaky }), j.payload)).toEqual({ kind: "retry", code: "fetch_timeout" });
    expect(await h.status(j.jobId)).toMatchObject({ status: "queued", reason_code: "fetch_timeout", attempt: 1 });
    expect(await runIngestionJob(deps(h, { fetcher: flaky }), j.payload)).toEqual({ kind: "poison", code: "fetch_timeout" });
    expect(await h.status(j.jobId)).toMatchObject({ status: "poison", reason_code: "repeated_stage_failure" });
    expect(await runIngestionJob(deps(h), j.payload)).toEqual({ kind: "ignored", code: "job_terminal" });
  });

  it("a transient failure followed by success completes, with the failure on record", async () => {
    const j = await h.newJob();
    let calls = 0;
    const flaky: Fetcher = { fetch: async () => { if (++calls === 1) throw new FetchError("network_error", true); return archiveOf(); } };
    expect((await runIngestionJob(deps(h, { fetcher: flaky }), j.payload)).kind).toBe("retry");
    expect((await runIngestionJob(deps(h, { fetcher: flaky }), j.payload)).kind).toBe("completed");
    expect(await h.status(j.jobId)).toMatchObject({ status: "ready", attempt: 2 });
    const ev = (await rows("select event, code from public.job_events where job_id = $1 and event in ('retry_scheduled','complete') order by id", [j.jobId]));
    expect(ev).toEqual([{ event: "retry_scheduled", code: "fetch_network_error" }, { event: "complete", code: null }]);
  });

  it("extractor refusals are final, with their reason code, and the snapshot is never created", async () => {
    const j = await h.newJob();
    const bomb = { extractorVersion: "x", extract: async () => ({ kind: "failed" as const, code: "extract_expansion_ratio", retryable: false }) };
    expect(await runIngestionJob(deps(h, { extractor: bomb }), j.payload)).toEqual({ kind: "failed", code: "extract_expansion_ratio" });
    expect(await h.status(j.jobId)).toMatchObject({ status: "failed", reason_code: "extract_expansion_ratio" });
    expect((await rows("select count(*)::int as n from public.snapshots where job_id = $1", [j.jobId]))[0].n).toBe(0);
  });

  it("analyzer errors carry their own retry flag; unknown errors are retryable internal errors", async () => {
    const a = await h.newJob();
    const parse = { analyzerVersion: "an", analyze: async () => { throw new AnalysisError("analyze_budget_exceeded", false); } };
    expect(await runIngestionJob(deps(h, { analyzer: parse }), a.payload)).toEqual({ kind: "failed", code: "analyze_budget_exceeded" });
    const b = await h.newJob();
    const boom = { analyzerVersion: "an", analyze: async () => { throw new Error("secret-bearing message that must not be stored: ghp_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"); } };
    expect(await runIngestionJob(deps(h, { analyzer: boom }), b.payload)).toEqual({ kind: "retry", code: "internal_error" });
    // The error message is never persisted: only the reason code is.
    const all = JSON.stringify(await rows("select * from public.job_events"));
    expect(all).not.toContain("ghp_");
  });

  it("a hostile reason code from a port is sanitised before it reaches the database", async () => {
    const j = await h.newJob();
    const evil = { extractorVersion: "x", extract: async () => ({ kind: "failed" as const, code: "../etc/passwd'; drop table jobs;--", retryable: false }) };
    const out = await runIngestionJob(deps(h, { extractor: evil }), j.payload);
    expect(out.kind).toBe("failed");
    expect((await rows("select to_regclass('public.jobs') as t"))[0].t).toBe("jobs");
    expect((await h.status(j.jobId)).reason_code).toMatch(/^[a-z0-9_]{3,48}$/);
  });

  it("a crash in the persisting stage retries into a single, clean snapshot", async () => {
    const j = await h.newJob();
    let boom = true;
    const persistGraph = async () => { if (boom) { boom = false; throw new Error("db hiccup"); } };
    const snap = fakeSnapshot({ files: [{ path: "src/a.ts" }, { path: "src/b.ts" }] });
    expect((await runIngestionJob(deps(h, { extractor: okExtractor(snap), persistGraph }), j.payload)).kind).toBe("retry");
    expect((await rows("select status from public.snapshots where job_id = $1", [j.jobId]))[0].status).toBe("building");
    expect((await runIngestionJob(deps(h, { extractor: okExtractor(snap), persistGraph }), j.payload)).kind).toBe("completed");
    expect((await rows("select count(*)::int as n from public.snapshots where job_id = $1", [j.jobId]))[0].n).toBe(1);
    expect((await rows("select count(*)::int as n from public.files f join public.snapshots s on s.id = f.snapshot_id where s.job_id = $1", [j.jobId]))[0].n).toBe(2);
  });

  it("a worker killed mid-run leaves a lease that expires; the next claim resumes and finishes", async () => {
    const j = await h.newJob();
    const t = await h.store.claim(j.jobId, "dead-worker", 60);
    await h.store.beginStage(j.jobId, t!, "fetching");
    await h.db.admin.query("update public.jobs set lease_expires_at = now() - interval '1 second' where id = $1", [j.jobId]);
    expect((await runIngestionJob(deps(h), j.payload)).kind).toBe("completed");
    expect(await h.status(j.jobId)).toMatchObject({ status: "ready", attempt: 2 });
    expect((await rows("select event from public.job_events where job_id = $1 and event = 'lease_expired'", [j.jobId]))).toHaveLength(1);
  });
});

describe("concurrency, cancel and lease loss", () => {
  it("two workers on one message: one does the work, the other reports busy and does none", async () => {
    const j = await h.newJob();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let fetches = 0;
    const slow: Fetcher = { fetch: async () => { fetches++; await gate; return archiveOf(); } };
    const first = runIngestionJob(deps(h, { fetcher: slow }), j.payload);
    await new Promise((r) => setTimeout(r, 200));
    const second = await runIngestionJob(deps(h, { fetcher: slow, workerId: "w2" }), j.payload);
    expect(second).toEqual({ kind: "busy" });
    release();
    expect((await first).kind).toBe("completed");
    expect(fetches).toBe(1);
  });

  it("a cancel request is seen by the heartbeat, aborts the work and ends the job as cancelled", async () => {
    const j = await h.newJob();
    let sawAbort = false;
    const hang: Fetcher = {
      fetch: (_s, { signal }) => new Promise((_res, rej) => signal.addEventListener("abort", () => { sawAbort = true; rej(new FetchError("aborted", false)); })),
    };
    const run = runIngestionJob(deps(h, { fetcher: hang }), j.payload);
    await new Promise((r) => setTimeout(r, 200));
    const c = new (await import("pg")).default.Client({ connectionString: h.db.adminUrl });
    await c.connect();
    await c.query("begin");
    await c.query("set local role authenticated");
    await c.query("select set_config('request.jwt.claim.sub', $1, true)", [USER_A]);
    expect((await c.query("select public.request_cancel_job($1) as ok", [j.jobId])).rows[0].ok).toBe(true);
    await c.query("commit");
    await c.end();
    expect(await run).toEqual({ kind: "cancelled" });
    expect(sawAbort).toBe(true);
    expect(await h.status(j.jobId)).toMatchObject({ status: "cancelled" });
    expect((await rows("select count(*)::int as n from public.snapshots where job_id = $1", [j.jobId]))[0].n).toBe(0);
  });

  it("losing the lease mid-run stops the work and does not write a failure for a job another worker now owns", async () => {
    const j = await h.newJob();
    const hang: Fetcher = { fetch: (_s, { signal }) => new Promise((_res, rej) => signal.addEventListener("abort", () => rej(new Error("aborted")))) };
    const run = runIngestionJob(deps(h, { fetcher: hang }), j.payload);
    await new Promise((r) => setTimeout(r, 200));
    await h.db.admin.query("update public.jobs set lease_hash = 'stolen' where id = $1", [j.jobId]);
    expect(await run).toEqual({ kind: "lease_lost" });
    expect(await h.status(j.jobId)).toMatchObject({ status: "claimed" });
  });
});

describe("collector adapter", () => {
  const run = (outcome: unknown, unmounted = true, value?: unknown) =>
    (async () => ({ outcome, unmounted, value })) as unknown as typeof import("@system-dna/collector").extractAndCollect;
  const ex = (r: ReturnType<typeof run>) => collectorExtractor({ launcher: { launchPath: "/x", payloadDir: "/y" }, workDir: "/w", extractorVersion: "v1", run: r });
  const call = (e: ReturnType<typeof ex>) => e.extract({ archive: archiveOf(), signal: new AbortController().signal }, async () => 1);

  it.each([
    ["aborted", { kind: "aborted", aborted: { manifest: { abort: { code: "expansion_ratio" } } } }, { kind: "failed", code: "extract_expansion_ratio", retryable: false }],
    ["untrusted output", { kind: "untrusted_output" }, { kind: "failed", code: "extract_untrusted_output", retryable: false }],
    ["timeout", { kind: "timeout" }, { kind: "failed", code: "extract_timeout", retryable: true }],
    ["setup failure", { kind: "setup_failed" }, { kind: "failed", code: "sandbox_setup_failed", retryable: true }],
    ["internal error", { kind: "internal_error" }, { kind: "failed", code: "extract_internal_error", retryable: true }],
    ["unexpected", { kind: "unexpected" }, { kind: "failed", code: "extract_unexpected", retryable: true }],
  ])("maps %s", async (_n, outcome, expected) => {
    expect(await call(ex(run(outcome)))).toEqual(expected);
  });
  it("passes the callback value through on success, and treats a scratch that stayed mounted as a failure", async () => {
    expect(await call(ex(run({ kind: "complete" }, true, 7)))).toEqual({ kind: "complete", value: 7 });
    expect(await call(ex(run({ kind: "complete" }, false, 7)))).toEqual({ kind: "failed", code: "scratch_not_unmounted", retryable: false });
  });
  it("StoreError exposes a typed code", () => {
    expect(new StoreError("lease_held", "m").code).toBe("lease_held");
    void okAnalyzer;
  });
});
