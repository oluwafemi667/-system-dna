import { signJobCapability } from "@system-dna/authz";
import { PgBoss } from "pg-boss";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FetchError } from "./fetcher.js";
import { IngestQueue } from "./queue.js";
import { PROJECT_A, SECRET, archiveOf, deps, startHarness, type Harness } from "./testkit.js";
import type { Fetcher } from "./ports.js";

let h: Harness;
let boss: PgBoss;
let q: IngestQueue;

beforeAll(async () => {
  h = await startHarness();
  // The queue has its own least-privilege login that owns only the pgboss schema (as in the M0 spike).
  await h.db.admin.query(`create role sd_queue login password 'queue-pw' nobypassrls nocreaterole; grant create on database sd to sd_queue;`);
  boss = new PgBoss({ connectionString: `postgres://sd_queue:queue-pw@127.0.0.1:${h.db.port}/sd`, schema: "pgboss" });
  boss.on("error", () => {});
  await boss.start();
  q = new IngestQueue({ boss, capabilitySecret: SECRET, retryLimit: 3, retryDelaySeconds: 1 });
  await q.init();
}, 180_000);

afterAll(async () => {
  await boss?.stop({ graceful: false }).catch(() => {});
  await h?.stop();
});

const claims = (j: { jobId: string; projectId: string; repoId: number; sha: string }) => ({ jobId: j.jobId, projectId: j.projectId, repoId: j.repoId, sha: j.sha });

describe("queue", () => {
  it("init is repeatable", async () => {
    await q.init();
  });

  it("carries ids and a signed capability only, and is idempotent per job", async () => {
    const j = await h.newJob();
    const id = await q.enqueue(claims(j));
    expect(id).toBeTruthy();
    expect(await q.enqueue(claims(j))).toBeNull(); // singletonKey: not duplicated while waiting
    const msg = await boss.getJobById<Record<string, unknown>>(q.queueName, id!);
    expect(Object.keys(msg!.data).sort()).toEqual(["capability", "jobId"]);
    const raw = JSON.stringify(msg!.data);
    expect(raw).not.toMatch(/owner|repo|token|password|path|acme/i);
    // drain so later tests start clean
    const r = await q.processOne(deps(h));
    expect(r.outcome.kind).toBe("completed");
  });

  it("runs a job end to end and settles the delivery", async () => {
    const j = await h.newJob();
    const id = await q.enqueue(claims(j));
    const r = await q.processOne(deps(h));
    expect(r).toMatchObject({ jobId: j.jobId, outcome: { kind: "completed" } });
    expect((await boss.getJobById(q.queueName, id!))?.state).toBe("completed");
    expect(await h.status(j.jobId)).toMatchObject({ status: "ready" });
    expect((await q.processOne(deps(h))).outcome.kind).toBe("empty");
  });

  it("a retryable failure is redelivered with backoff and then succeeds, with one snapshot", async () => {
    const j = await h.newJob();
    const id = await q.enqueue(claims(j));
    let calls = 0;
    const flaky: Fetcher = { fetch: async () => { if (++calls === 1) throw new FetchError("timeout", true); return archiveOf(); } };
    expect((await q.processOne(deps(h, { fetcher: flaky }))).outcome).toMatchObject({ kind: "retry" });
    expect((await boss.getJobById(q.queueName, id!))?.state).toBe("retry");
    await new Promise((r) => setTimeout(r, 2500));
    expect((await q.processOne(deps(h, { fetcher: flaky }))).outcome.kind).toBe("completed");
    expect((await h.db.admin.query("select count(*)::int as n from public.snapshots where job_id = $1", [j.jobId])).rows[0].n).toBe(1);
  }, 30_000);

  it("a poisoned job is copied to the dead-letter queue and the delivery is settled", async () => {
    const j = await h.newJob();
    await q.enqueue(claims(j));
    const bad: Fetcher = { fetch: async () => { throw new FetchError("timeout", true); } };
    expect((await q.processOne(deps(h, { fetcher: bad }))).outcome.kind).toBe("retry");
    await new Promise((r) => setTimeout(r, 2500));
    const r = await q.processOne(deps(h, { fetcher: bad }));
    expect(r.outcome).toMatchObject({ kind: "poison" });
    const [dead] = await boss.fetch<{ jobId: string; reason: string }>(q.deadLetterName, { batchSize: 10 });
    expect(dead?.data).toEqual({ jobId: j.jobId, reason: "fetch_timeout" });
    expect(await h.status(j.jobId)).toMatchObject({ status: "poison" });
  }, 30_000);

  it("a forged message injected into the queue is rejected without touching job state, and is not retried forever", async () => {
    const victim = await h.newJob();
    const forged = signJobCapability("e".repeat(40), claims(victim), 3600);
    const id = await boss.send(q.queueName, { jobId: victim.jobId, capability: forged });
    const r = await q.processOne(deps(h));
    expect(r.outcome).toEqual({ kind: "rejected", code: "capability_bad_signature" });
    expect((await boss.getJobById(q.queueName, id!))?.state).toBe("completed");
    expect(await h.status(victim.jobId)).toMatchObject({ status: "queued", attempt: 0 });
    // The legitimate message for the same job still works afterwards.
    await q.enqueue(claims(victim));
    expect((await q.processOne(deps(h))).outcome.kind).toBe("completed");
  });

  it("an unexpected error (database down) fails the delivery so it is retried, and propagates", async () => {
    const j = await h.newJob();
    const id = await q.enqueue(claims(j));
    const brokenStore = { ...h.store, claim: async () => { throw new Error("connection terminated"); } } as unknown as typeof h.store;
    await expect(q.processOne(deps(h, { store: brokenStore }))).rejects.toThrow(/connection terminated/);
    expect((await boss.getJobById(q.queueName, id!))?.state).toBe("retry");
    await new Promise((r) => setTimeout(r, 2500));
    expect((await q.processOne(deps(h))).outcome.kind).toBe("completed");
  }, 30_000);

  it("the queue login cannot read application tables", async () => {
    const { default: pg } = await import("pg");
    const c = new pg.Client({ connectionString: `postgres://sd_queue:queue-pw@127.0.0.1:${h.db.port}/sd` });
    await c.connect();
    const err = await c.query("select * from public.jobs").then(() => undefined, (e: { code?: string }) => e.code);
    await c.end();
    expect(err).toBe("42501");
    void PROJECT_A;
  });

  it("run() polls until aborted", async () => {
    const j = await h.newJob();
    await q.enqueue(claims(j));
    const ctl = new AbortController();
    const loop = q.run(deps(h), { signal: ctl.signal, idleMs: 50 });
    for (let i = 0; i < 60 && (await h.status(j.jobId)).status !== "ready"; i++) await new Promise((r) => setTimeout(r, 100));
    ctl.abort();
    await loop;
    expect((await h.status(j.jobId)).status).toBe("ready");
  });
});
