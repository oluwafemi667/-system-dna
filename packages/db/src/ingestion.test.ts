import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startTestDb, type TestDb } from "./testdb.js";

/**
 * M3b: the ingestion state machine, snapshots and their authorization, on real local PostgreSQL.
 * NOT verified on Supabase. The worker connects as sd_worker, exactly as in production.
 */

let db: TestDb;
const clients: pg.Client[] = [];

const PA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const UA = "ca000000-0000-4000-8000-00000000000a";
const UB = "cb000000-0000-4000-8000-00000000000b";
const UVIEW = "cc000000-0000-4000-8000-00000000000c";
const SHA = "0123456789abcdef0123456789abcdef01234567";
const SHA2 = "fedcba9876543210fedcba9876543210fedcba98";
const SHA256 = "a".repeat(64);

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
/** Creates a source for a project (as admin) and a queued job through the user-facing function. */
async function newJob(project: string, user: string, sha = SHA): Promise<{ jobId: string; sourceId: string }> {
  const repoId = project === PA ? 1 : 2;
  const s = await db.admin.query(
    "insert into public.repository_sources (project_id, owner, repo, repo_id, pinned_sha) values ($1, 'acme', $2, $3, $4) returning id",
    [project, `repo-${sha.slice(0, 6)}-${Math.random().toString(36).slice(2, 8)}`, repoId, sha],
  );
  const sourceId = s.rows[0].id as string;
  const jobId = await asUser(user, async (c) => (await c.query("select public.create_ingestion_job($1) as r", [sourceId])).rows[0].r.jobId as string, true);
  return { jobId, sourceId };
}
async function claim(w: pg.Client, job: string, who = "w1"): Promise<string> {
  return (await w.query("select public.worker_claim_job($1, $2) as t", [job, who])).rows[0].t as string;
}
const begin = (w: pg.Client, j: string, t: string, s: string) => w.query("select public.worker_begin_stage($1, $2, $3)", [j, t, s]);
const done = (w: pg.Client, j: string, t: string, s: string, a: object = {}) =>
  w.query("select public.worker_complete_stage($1, $2, $3, $4::jsonb)", [j, t, s, JSON.stringify(a)]);
async function toPersisting(w: pg.Client, j: string, t: string): Promise<void> {
  for (const s of ["fetching", "extracting", "analyzing"]) {
    await begin(w, j, t, s);
    await done(w, j, t, s, { n: 1 });
  }
  await begin(w, j, t, "persisting");
}
const file = (path: string) => ({ path, sha256: SHA256, sizeBytes: 10, language: "typescript", redacted: false });
async function status(job: string): Promise<{ status: string; stage: string | null; reason_code: string | null; attempt: number }> {
  return (await db.admin.query("select status, stage, reason_code, attempt from public.jobs where id = $1", [job])).rows[0];
}

beforeAll(async () => {
  db = await startTestDb({ migrations: ["0001_authz_spike.sql", "0002_m3b_ingestion.sql"] });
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

describe("ACLs are read from the catalog, not inferred by calling", () => {
  it("no function in public is executable by PUBLIC, and each has exactly the intended audience", async () => {
    const r = await db.admin.query(`
      select p.proname, has_function_privilege('sd_worker', p.oid, 'execute') as worker,
             has_function_privilege('authenticated', p.oid, 'execute') as authed,
             has_function_privilege('public', p.oid, 'execute') as public_
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'`);
    const by = Object.fromEntries(r.rows.map((x) => [x.proname as string, x]));
    expect(r.rows.filter((x) => x.public_)).toEqual([]);
    const workerFns = [
      "worker_claim_job", "worker_write_nodes", "worker_complete_job", "worker_get_job_context", "worker_heartbeat",
      "worker_begin_stage", "worker_complete_stage", "worker_open_snapshot", "worker_record_files",
      "worker_record_findings", "worker_finish_job", "worker_fail_job", "worker_ack_cancel",
    ];
    expect(r.rows.filter((x) => x.worker).map((x) => x.proname).sort()).toEqual([...workerFns].sort());
    expect(r.rows.filter((x) => x.authed).map((x) => x.proname).sort()).toEqual(["create_ingestion_job", "request_cancel_job"]);
    for (const internal of ["_assert_lease", "_lease_job", "_event", "_stage_idx", "_stage_name", "_valid_path", "_job_events_append_only"]) {
      expect(by[internal]).toMatchObject({ worker: false, authed: false, public_: false });
    }
  });

  it("the worker has no table privileges at all on the new tables", async () => {
    const w = await newWorker();
    for (const t of ["repository_sources", "snapshots", "files", "secret_findings", "job_events", "job_checkpoints"]) {
      expect((await failure(w, `select * from public.${t}`))?.code).toBe("42501");
      expect((await failure(w, `delete from public.${t}`))?.code).toBe("42501");
    }
  });

  it("findings have no column that could carry a value", async () => {
    const r = await db.admin.query("select column_name from information_schema.columns where table_name = 'secret_findings' order by 1");
    expect(r.rows.map((x) => x.column_name)).toEqual(["end_line", "file_path", "finding_type", "id", "project_id", "snapshot_id", "start_line"]);
    const err = await failure(db.admin, "insert into public.secret_findings (project_id, snapshot_id, file_path, finding_type) values ($1, gen_random_uuid(), 'a', 'ghp_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')", [PA]);
    expect(err?.code).toBe("23514");
  });
});

describe("repository sources: public and pinned only", () => {
  it.each([
    ["a branch name", "main"],
    ["a short sha", "0123456"],
    ["an uppercase sha", SHA.toUpperCase()],
    ["a tag", "v1.2.3"],
    ["a sha with a ref suffix", `${SHA}^`],
  ])("rejects %s as the pin", async (_n, pin) => {
    const err = await failure(db.admin, "insert into public.repository_sources (project_id, owner, repo, repo_id, pinned_sha) values ($1, 'acme', 'r', 1, $2)", [PA, pin]);
    expect(err?.code).toBe("23514");
  });
  it("rejects private visibility, another provider, bad owner and repo names", async () => {
    const base = "insert into public.repository_sources (project_id, owner, repo, repo_id, pinned_sha";
    expect((await failure(db.admin, `${base}, visibility) values ($1, 'acme', 'r', 1, $2, 'private')`, [PA, SHA]))?.code).toBe("23514");
    expect((await failure(db.admin, `${base}, provider) values ($1, 'acme', 'r', 1, $2, 'gitlab')`, [PA, SHA]))?.code).toBe("23514");
    expect((await failure(db.admin, `${base}) values ($1, '../x', 'r', 1, $2)`, [PA, SHA]))?.code).toBe("23514");
    expect((await failure(db.admin, `${base}) values ($1, 'acme', '..', 1, $2)`, [PA, SHA]))?.code).toBe("23514");
  });
  it("must name the repo the project is bound to", async () => {
    const err = await failure(db.admin, "insert into public.repository_sources (project_id, owner, repo, repo_id, pinned_sha) values ($1, 'acme', 'other', 999, $2)", [PA, SHA]);
    expect(err?.code).toBe("23503");
  });
  it("only an owner can add a source, a viewer and a stranger cannot", async () => {
    const add = async (u: string, project: string) =>
      asUser(u, async (c) => failure(c, "insert into public.repository_sources (project_id, owner, repo, repo_id, pinned_sha) values ($1, 'acme', 'own', $2, $3)", [project, project === PA ? 1 : 2, SHA2]));
    expect(await add(UVIEW, PA)).toBeDefined();
    expect((await add(UB, PA))?.code).toBe("42501");
    expect(await add(UA, PA)).toBeUndefined();
  });
  it("is immutable: nobody can update or delete a source", async () => {
    const err = await asUser(UA, async (c) => failure(c, "update public.repository_sources set pinned_sha = $1", [SHA]));
    expect(err?.code).toBe("42501");
    const err2 = await asUser(UA, async (c) => failure(c, "delete from public.repository_sources"));
    expect(err2?.code).toBe("42501");
  });
});

describe("enqueue and cancel (user side, RLS decides)", () => {
  it("is idempotent while a job is active and returns the existing job", async () => {
    const { jobId, sourceId } = await newJob(PA, UA);
    const again = await asUser(UA, async (c) => (await c.query("select public.create_ingestion_job($1) as r", [sourceId])).rows[0].r, true);
    expect(again).toMatchObject({ jobId, state: "active" });
  });
  it("a viewer cannot enqueue and another tenant's member cannot see the source", async () => {
    const s = await db.admin.query("insert into public.repository_sources (project_id, owner, repo, repo_id, pinned_sha) values ($1, 'acme', 'v1', 1, $2) returning id", [PA, "1".repeat(40)]);
    const id = s.rows[0].id;
    expect((await asUser(UVIEW, async (c) => failure(c, "select public.create_ingestion_job($1)", [id])))?.code).toBe("42501");
    expect((await asUser(UB, async (c) => failure(c, "select public.create_ingestion_job($1)", [id])))?.message).toMatch(/source not found/);
  });
  it("users cannot read lease material or forge job state", async () => {
    const { jobId } = await newJob(PA, UA, "2".repeat(40));
    const one = (sql: string, params: unknown[] = []) => asUser(UA, async (c) => failure(c, sql, params));
    const row = await asUser(UA, async (c) => (await c.query("select status, stage from public.jobs where id = $1", [jobId])).rows[0]);
    expect(row).toMatchObject({ status: "queued" });
    expect((await one("select lease_hash from public.jobs"))?.code).toBe("42501");
    expect((await one("select claimed_by from public.jobs"))?.code).toBe("42501");
    expect((await one("select stage_failures from public.jobs"))?.code).toBe("42501");
    expect((await one("update public.jobs set status = 'ready' where id = $1", [jobId]))?.code).toBe("42501");
    expect((await one("update public.jobs set lease_hash = 'x' where id = $1", [jobId]))?.code).toBe("42501");
    expect((await one("insert into public.jobs (project_id, status) values ($1, 'ready')", [PA]))?.code).toBe("42501");
    expect((await one("delete from public.jobs"))?.code).toBe("42501");
  });
  it("a cancel request is honoured at the next claim, and a viewer cannot request it", async () => {
    const { jobId } = await newJob(PA, UA, "3".repeat(40));
    await asUser(UVIEW, async (c) => {
      const r = await c.query("select public.request_cancel_job($1) as ok", [jobId]);
      expect(r.rows[0].ok).toBe(false);
    });
    await asUser(UA, async (c) => expect((await c.query("select public.request_cancel_job($1) as ok", [jobId])).rows[0].ok).toBe(true), true);
    const w = await newWorker();
    expect(await claim(w, jobId)).toBeNull();
    expect(await status(jobId)).toMatchObject({ status: "cancelled", reason_code: "cancelled" });
    expect((await failure(w, "select public.worker_claim_job($1, 'w')", [jobId]))?.message).toMatch(/job_terminal/);
  });
});

describe("state machine", () => {
  it("runs the full happy path and ends complete with an immutable snapshot", async () => {
    const w = await newWorker();
    const { jobId } = await newJob(PA, UA, "4".repeat(40));
    const t = await claim(w, jobId);
    expect(await status(jobId)).toMatchObject({ status: "claimed", attempt: 1 });
    const ctx = (await w.query("select public.worker_get_job_context($1, $2) as c", [jobId, t])).rows[0].c;
    expect(ctx).toMatchObject({ projectId: PA, repoId: 1, sha: "4".repeat(40), owner: "acme", attempt: 1, completedStages: [] });
    await toPersisting(w, jobId, t);
    const snap = (await w.query("select public.worker_open_snapshot($1, $2, 'ex-1', 'an-1') as id", [jobId, t])).rows[0].id;
    expect(snap).toBeTruthy();
    expect((await w.query("select public.worker_record_files($1, $2, $3::jsonb) as n", [jobId, t, JSON.stringify([file("a.ts"), file("src/b.ts")])])).rows[0].n).toBe(2);
    expect((await w.query("select public.worker_record_findings($1, $2, $3::jsonb) as n", [jobId, t, JSON.stringify([{ file: "a.ts", type: "github_token", startLine: 3, endLine: 3 }])])).rows[0].n).toBe(1);
    await w.query("select public.worker_finish_job($1, $2, 2, 1)", [jobId, t]);
    expect(await status(jobId)).toMatchObject({ status: "ready" });
    const s = (await db.admin.query("select status, file_count, finding_count from public.snapshots where id = $1", [snap])).rows[0];
    expect(s).toEqual({ status: "complete", file_count: 2, finding_count: 1 });
    // The lease is gone: replay after completion is refused.
    expect((await failure(w, "select public.worker_record_files($1, $2, '[]'::jsonb)", [jobId, t]))?.message).toMatch(/no active lease/);
    const events = (await db.admin.query("select event from public.job_events where job_id = $1 order by id", [jobId])).rows.map((r) => r.event);
    expect(events).toEqual(["claimed", "stage_started", "stage_completed", "stage_started", "stage_completed", "stage_started", "stage_completed", "stage_started", "complete"]);
  });

  it("refuses illegal transitions: skipping ahead, unknown stage, completing a stage that is not running", async () => {
    const w = await newWorker();
    const { jobId } = await newJob(PA, UA, "5".repeat(40));
    const t = await claim(w, jobId);
    expect((await failure(w, "select public.worker_begin_stage($1, $2, 'analyzing')", [jobId, t]))?.message).toMatch(/illegal stage transition/);
    expect((await failure(w, "select public.worker_begin_stage($1, $2, 'persisting')", [jobId, t]))?.code).toBe("55000");
    expect((await failure(w, "select public.worker_begin_stage($1, $2, 'bogus')", [jobId, t]))?.code).toBe("22023");
    expect((await failure(w, "select public.worker_complete_stage($1, $2, 'fetching', '{}')", [jobId, t]))?.message).toMatch(/not the running stage/);
    await begin(w, jobId, t, "fetching");
    expect((await failure(w, "select public.worker_begin_stage($1, $2, 'extracting')", [jobId, t]))?.message).toMatch(/illegal stage transition/);
    expect((await failure(w, "select public.worker_complete_stage($1, $2, 'persisting', '{}')", [jobId, t]))?.message).toMatch(/worker_finish_job/);
    expect((await failure(w, "select public.worker_complete_stage($1, $2, 'fetching', '[1]')", [jobId, t]))?.code).toBe("22023");
    expect((await failure(w, "select public.worker_complete_stage($1, $2, 'fetching', $3::jsonb)", [jobId, t, JSON.stringify({ big: "x".repeat(9000) })]))?.code).toBe("22023");
    // Finishing early is refused, and so is the legacy completion path for ingestion jobs.
    expect((await failure(w, "select public.worker_finish_job($1, $2, 0, 0)", [jobId, t]))?.message).toMatch(/not ready to finish/);
    expect((await failure(w, "select public.worker_complete_job($1, $2)", [jobId, t]))?.message).toMatch(/worker_finish_job/);
  });

  it("allows re-running an earlier stage (retry) and records it as incomplete again", async () => {
    const w = await newWorker();
    const { jobId } = await newJob(PA, UA, "6".repeat(40));
    const t = await claim(w, jobId);
    await begin(w, jobId, t, "fetching");
    await done(w, jobId, t, "fetching");
    await begin(w, jobId, t, "extracting");
    await done(w, jobId, t, "extracting");
    await begin(w, jobId, t, "fetching");
    const r = await db.admin.query("select stage, last_completed_stage from public.jobs where id = $1", [jobId]);
    expect(r.rows[0]).toEqual({ stage: "fetching", last_completed_stage: null });
    await done(w, jobId, t, "fetching", { again: true });
    await done(w, jobId, t, "fetching", { again: true }); // completing twice is idempotent
    expect((await db.admin.query("select count(*)::int as n from public.job_checkpoints where job_id = $1 and stage = 'fetching'", [jobId])).rows[0].n).toBe(1);
  });

  it("refuses to begin a stage once cancel is requested", async () => {
    const w = await newWorker();
    const { jobId } = await newJob(PA, UA, "7".repeat(40));
    const t = await claim(w, jobId);
    await asUser(UA, async (c) => c.query("select public.request_cancel_job($1)", [jobId]), true);
    expect((await w.query("select public.worker_heartbeat($1, $2, 60) as h", [jobId, t])).rows[0].h).toEqual({ cancelRequested: true });
    expect((await failure(w, "select public.worker_begin_stage($1, $2, 'fetching')", [jobId, t]))?.message).toMatch(/cancel_requested/);
    await w.query("select public.worker_ack_cancel($1, $2)", [jobId, t]);
    expect(await status(jobId)).toMatchObject({ status: "cancelled" });
  });

  it("finish refuses a snapshot whose row counts do not match what the worker believes it wrote", async () => {
    const w = await newWorker();
    const { jobId } = await newJob(PA, UA, "8".repeat(40));
    const t = await claim(w, jobId);
    await toPersisting(w, jobId, t);
    await w.query("select public.worker_open_snapshot($1, $2, 'e', 'a')", [jobId, t]);
    await w.query("select public.worker_record_files($1, $2, $3::jsonb)", [jobId, t, JSON.stringify([file("a.ts")])]);
    expect((await failure(w, "select public.worker_finish_job($1, $2, 5, 0)", [jobId, t]))?.message).toMatch(/do not match/);
    expect((await status(jobId)).status).toBe("claimed");
  });
});

describe("two workers, one job, and lease expiry", () => {
  it("only one of two concurrent claims wins; the other sees lease_held", async () => {
    const { jobId } = await newJob(PA, UA, "9".repeat(40));
    const [w1, w2] = await Promise.all([newWorker(), newWorker()]);
    const res = await Promise.allSettled([claim(w1, jobId, "w1"), claim(w2, jobId, "w2")]);
    const ok = res.filter((r) => r.status === "fulfilled");
    const bad = res.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(ok).toHaveLength(1);
    expect(bad).toHaveLength(1);
    expect((bad[0]!.reason as pg.DatabaseError).message).toMatch(/lease_held/);
    expect((await status(jobId)).attempt).toBe(1);
  });

  it("a stale worker is locked out after expiry and the new holder resumes from the checkpoint", async () => {
    const { jobId } = await newJob(PA, UA, "a".repeat(40));
    const w = await newWorker();
    const stale = await claim(w, jobId, "w1");
    await begin(w, jobId, stale, "fetching");
    await done(w, jobId, stale, "fetching");
    await db.admin.query("update public.jobs set lease_expires_at = now() - interval '1 second' where id = $1", [jobId]);
    expect((await failure(w, "select public.worker_begin_stage($1, $2, 'extracting')", [jobId, stale]))?.message).toMatch(/lease expired/);
    const fresh = await claim(w, jobId, "w2");
    expect((await status(jobId)).attempt).toBe(2);
    const ctx = (await w.query("select public.worker_get_job_context($1, $2) as c", [jobId, fresh])).rows[0].c;
    expect(ctx.completedStages).toEqual(["fetching"]);
    expect((await failure(w, "select public.worker_begin_stage($1, $2, 'extracting')", [jobId, stale]))?.message).toMatch(/invalid lease token/);
    await begin(w, jobId, fresh, "extracting");
  });

  it("the same stage expiring twice is poison, and the poisoned job cannot be claimed again", async () => {
    const { jobId } = await newJob(PA, UA, "b".repeat(40));
    const w = await newWorker();
    for (let i = 0; i < 2; i++) {
      const t = await claim(w, jobId);
      await begin(w, jobId, t, "fetching");
      await db.admin.query("update public.jobs set lease_expires_at = now() - interval '1 second' where id = $1", [jobId]);
    }
    expect(await claim(w, jobId)).toBeNull();
    expect(await status(jobId)).toMatchObject({ status: "poison", reason_code: "repeated_stage_failure" });
    expect((await failure(w, "select public.worker_claim_job($1, 'w')", [jobId]))?.message).toMatch(/job_terminal/);
  });

  it("heartbeat extends the lease but never past the cap", async () => {
    const { jobId } = await newJob(PA, UA, "c".repeat(40));
    const w = await newWorker();
    const t = await claim(w, jobId);
    await w.query("select public.worker_heartbeat($1, $2, 999999)", [jobId, t]);
    const r = await db.admin.query("select extract(epoch from lease_expires_at - now()) as s from public.jobs where id = $1", [jobId]);
    expect(Number(r.rows[0].s)).toBeLessThanOrEqual(3600);
  });
});

describe("failures, retries and idempotency", () => {
  it("retryable failure re-queues; the same stage failing twice is poison; non-retryable is failed", async () => {
    const w = await newWorker();
    const a = await newJob(PA, UA, "d".repeat(40));
    let t = await claim(w, a.jobId);
    await begin(w, a.jobId, t, "fetching");
    expect((await w.query("select public.worker_fail_job($1, $2, 'fetching', 'fetch_timeout', true) as s", [a.jobId, t])).rows[0].s).toBe("queued");
    t = await claim(w, a.jobId);
    await begin(w, a.jobId, t, "fetching");
    expect((await w.query("select public.worker_fail_job($1, $2, 'fetching', 'fetch_timeout', true) as s", [a.jobId, t])).rows[0].s).toBe("poison");

    const b = await newJob(PA, UA, "e".repeat(40));
    t = await claim(w, b.jobId);
    expect((await w.query("select public.worker_fail_job($1, $2, 'extracting', 'extract_expansion_ratio', false) as s", [b.jobId, t])).rows[0].s).toBe("failed");
    expect(await status(b.jobId)).toMatchObject({ status: "failed", reason_code: "extract_expansion_ratio" });
    // A failed job can be enqueued again as a NEW job.
    const again = await asUser(UA, async (c) => (await c.query("select public.create_ingestion_job($1) as r", [b.sourceId])).rows[0].r, true);
    expect(again.state).toBe("created");
    expect(again.jobId).not.toBe(b.jobId);
  });

  it("rejects malformed reason codes", async () => {
    const w = await newWorker();
    const { jobId } = await newJob(PA, UA, "f".repeat(40));
    const t = await claim(w, jobId);
    for (const bad of ["Bad Code", "x", "has-dash", "a".repeat(60), "../etc"]) {
      expect((await failure(w, "select public.worker_fail_job($1, $2, 'fetching', $3, true)", [jobId, t, bad]))?.code).toBe("22023");
    }
  });

  it("re-persisting after a retry starts from an empty snapshot (no stale rows) and is idempotent", async () => {
    const w = await newWorker();
    const { jobId } = await newJob(PA, UA, "1a".repeat(20));
    const t = await claim(w, jobId);
    await toPersisting(w, jobId, t);
    const s1 = (await w.query("select public.worker_open_snapshot($1, $2, 'e', 'a') as id", [jobId, t])).rows[0].id;
    await w.query("select public.worker_record_files($1, $2, $3::jsonb)", [jobId, t, JSON.stringify([file("old.ts"), file("keep.ts")])]);
    const s2 = (await w.query("select public.worker_open_snapshot($1, $2, 'e', 'a') as id", [jobId, t])).rows[0].id;
    expect(s2).toBe(s1);
    const batch = JSON.stringify([file("keep.ts")]);
    await w.query("select public.worker_record_files($1, $2, $3::jsonb)", [jobId, t, batch]);
    await w.query("select public.worker_record_files($1, $2, $3::jsonb)", [jobId, t, batch]); // duplicate delivery
    const rows = (await db.admin.query("select path from public.files where snapshot_id = $1", [s1])).rows.map((r) => r.path);
    expect(rows).toEqual(["keep.ts"]);
    await w.query("select public.worker_finish_job($1, $2, 1, 0)", [jobId, t]);
  });
});

describe("worker input validation", () => {
  let w: pg.Client;
  let job: string;
  let tok: string;
  beforeAll(async () => {
    w = await newWorker();
    job = (await newJob(PA, UA, "2b".repeat(20))).jobId;
    tok = await claim(w, job);
    await toPersisting(w, job, tok);
    await w.query("select public.worker_open_snapshot($1, $2, 'e', 'a')", [job, tok]);
  });
  const rec = (fn: string, batch: unknown) => failure(w, `select public.${fn}($1, $2, $3::jsonb)`, [job, tok, JSON.stringify(batch)]);

  it.each(["../x.ts", "/etc/passwd", "a//b.ts", "a\\b.ts", "a/./b.ts", "a/../b.ts", "a\u0000b.ts", "a\u0007b.ts", ""])("refuses file path %j", async (p) => {
    expect((await rec("worker_record_files", [file(p)]))).toBeDefined();
  });
  it("refuses a project_id, an unknown key, a bad hash, an oversize file and a non-array", async () => {
    expect((await rec("worker_record_files", [{ ...file("a.ts"), project_id: PB }]))?.code).toBe("42501");
    expect((await rec("worker_record_files", [{ ...file("a.ts"), content: "x" }]))?.code).toBe("42501");
    expect((await rec("worker_record_files", [{ ...file("a.ts"), sha256: "zz" }]))?.code).toBe("23514");
    expect((await rec("worker_record_files", [{ ...file("a.ts"), sizeBytes: 6_000_000 }]))?.code).toBe("23514");
    expect((await rec("worker_record_files", {}))?.code).toBe("22023");
    expect((await rec("worker_record_files", Array.from({ length: 5001 }, (_, i) => file(`f${i}.ts`))))?.code).toBe("54000");
  });
  it("refuses a finding that carries a value, a snippet or a match, and a malformed type", async () => {
    for (const extra of ["value", "snippet", "match", "secret", "text"]) {
      expect((await rec("worker_record_findings", [{ file: "a.ts", type: "github_token", startLine: 1, endLine: 1, [extra]: "ghp_x" }]))?.code).toBe("42501");
    }
    expect((await rec("worker_record_findings", [{ file: "a.ts", type: "ghp_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", startLine: 1, endLine: 1 }]))?.code).toBe("23514");
    expect((await rec("worker_record_findings", [{ file: "a.ts", type: "x", startLine: 0, endLine: 1 }]))?.code).toBe("23514");
  });
  it("is safe against SQL injection through payload values", async () => {
    const evil = `x'); drop table public.files; --.ts`;
    await rec("worker_record_files", [file(evil)]);
    expect((await db.admin.query("select count(*)::int as n from public.files where path = $1", [evil])).rows[0].n).toBe(1);
    expect((await db.admin.query("select to_regclass('public.files') as t")).rows[0].t).toBe("files");
  });
});

describe("cross-tenant isolation", () => {
  it("a lease on project A's job cannot be used on project B's job, for every worker function", async () => {
    const w = await newWorker();
    const a = await newJob(PA, UA, "3c".repeat(20));
    const b = await newJob(PB, UB, "4d".repeat(20));
    const ta = await claim(w, a.jobId);
    const tb = await claim(w, b.jobId);
    const calls: Array<[string, unknown[]]> = [
      ["select public.worker_get_job_context($1, $2)", [b.jobId, ta]],
      ["select public.worker_heartbeat($1, $2, 60)", [b.jobId, ta]],
      ["select public.worker_begin_stage($1, $2, 'fetching')", [b.jobId, ta]],
      ["select public.worker_complete_stage($1, $2, 'fetching', '{}')", [b.jobId, ta]],
      ["select public.worker_open_snapshot($1, $2, 'e', 'a')", [b.jobId, ta]],
      ["select public.worker_record_files($1, $2, '[]'::jsonb)", [b.jobId, ta]],
      ["select public.worker_record_findings($1, $2, '[]'::jsonb)", [b.jobId, ta]],
      ["select public.worker_finish_job($1, $2, 0, 0)", [b.jobId, ta]],
      ["select public.worker_fail_job($1, $2, 'fetching', 'fetch_timeout', true)", [b.jobId, ta]],
      ["select public.worker_ack_cancel($1, $2)", [b.jobId, ta]],
    ];
    for (const [sql, params] of calls) {
      expect((await failure(w, sql, params))?.message, sql).toMatch(/invalid lease token/);
    }
    expect((await status(b.jobId)).status).toBe("claimed");
    expect(tb).toBeTruthy();
  });

  it("rows are written into the job's own project and members of another project read nothing", async () => {
    const w = await newWorker();
    const b = await newJob(PB, UB, "5e".repeat(20));
    const tb = await claim(w, b.jobId);
    await toPersisting(w, b.jobId, tb);
    const snap = (await w.query("select public.worker_open_snapshot($1, $2, 'e', 'a') as id", [b.jobId, tb])).rows[0].id;
    await w.query("select public.worker_record_files($1, $2, $3::jsonb)", [b.jobId, tb, JSON.stringify([file("b.ts")])]);
    await w.query("select public.worker_record_findings($1, $2, $3::jsonb)", [b.jobId, tb, JSON.stringify([{ file: "b.ts", type: "stripe_key", startLine: 2, endLine: 2 }])]);
    const owner = (await db.admin.query("select project_id from public.files where snapshot_id = $1", [snap])).rows[0].project_id;
    expect(owner).toBe(PB);
    // While building, even the project's own member sees nothing.
    const during = await asUser(UB, async (c) => ({
      snaps: (await c.query("select id from public.snapshots")).rowCount,
      files: (await c.query("select id from public.files")).rowCount,
      findings: (await c.query("select id from public.secret_findings")).rowCount,
    }));
    expect(during).toEqual({ snaps: 0, files: 0, findings: 0 });
    await w.query("select public.worker_finish_job($1, $2, 1, 1)", [b.jobId, tb]);
    const after = async (u: string) =>
      asUser(u, async (c) => ({
        snaps: (await c.query("select id from public.snapshots where project_id = $1", [PB])).rowCount,
        files: (await c.query("select path from public.files")).rows.map((r) => r.path),
        findings: (await c.query("select finding_type, file_path from public.secret_findings")).rows,
        events: (await c.query("select id from public.job_events where project_id = $1", [PB])).rowCount,
      }));
    expect(await after(UB)).toMatchObject({ snaps: 1, files: ["b.ts"], findings: [{ finding_type: "stripe_key", file_path: "b.ts" }] });
    expect((await after(UB)).events).toBeGreaterThan(0);
    // UA owns project A, which has its own completed snapshots. What matters is that nothing of B is visible.
    const a = await after(UA);
    expect(a.snaps).toBe(0);
    expect(a.events).toBe(0);
    expect(a.files).not.toContain("b.ts");
    expect(a.findings.filter((f) => f.file_path === "b.ts")).toEqual([]);
  });

  it("a completed snapshot is immutable for every role, including the definer", async () => {
    const w = await newWorker();
    const j = await newJob(PA, UA, "6f".repeat(20));
    const t = await claim(w, j.jobId);
    await toPersisting(w, j.jobId, t);
    const snap = (await w.query("select public.worker_open_snapshot($1, $2, 'e', 'a') as id", [j.jobId, t])).rows[0].id;
    await w.query("select public.worker_record_files($1, $2, $3::jsonb)", [j.jobId, t, JSON.stringify([file("a.ts")])]);
    await w.query("select public.worker_finish_job($1, $2, 1, 0)", [j.jobId, t]);
    const c = new pg.Client({ connectionString: db.adminUrl });
    await c.connect();
    clients.push(c);
    await c.query("set role sd_definer");
    await c.query("begin");
    await c.query("select set_config('app.job_id', $1, true), set_config('app.job_project_id', $2, true)", [j.jobId, PA]);
    await c.query("savepoint s1");
    expect((await failure(c, "insert into public.files (project_id, snapshot_id, path, sha256, size_bytes) values ($1, $2, 'late.ts', $3, 1)", [PA, snap, SHA256]))?.code).toBe("42501");
    await c.query("rollback to savepoint s1");
    const upd = await c.query("update public.snapshots set file_count = 99 where id = $1", [snap]);
    expect(upd.rowCount).toBe(0);
    const del = await c.query("delete from public.files where snapshot_id = $1", [snap]);
    expect(del.rowCount).toBe(0);
    await c.query("rollback");
    expect((await db.admin.query("select file_count from public.snapshots where id = $1", [snap])).rows[0].file_count).toBe(1);
  });

  it("job_events is append-only", async () => {
    expect((await failure(db.admin, "update public.job_events set event = 'tampered'"))?.code).toBe("55000");
    const w = await newWorker();
    expect((await failure(w, "delete from public.job_events"))?.code).toBe("42501");
  });
});

describe("the 0001 spike path still works", () => {
  it("claims, writes nodes and completes a job that has no source", async () => {
    const j = await db.admin.query("insert into public.jobs (project_id) values ($1) returning id", [PA]);
    const id = j.rows[0].id as string;
    const w = await newWorker();
    const t = await claim(w, id);
    const n = await w.query("select public.worker_write_nodes($1, $2, $3::jsonb) as n", [id, t, JSON.stringify([{ id: "fn:legacy", kind: "function", name: "f" }])]);
    expect(n.rows[0].n).toBe(1);
    await w.query("select public.worker_complete_job($1, $2)", [id, t]);
    expect((await status(id)).status).toBe("ready");
  });
});
