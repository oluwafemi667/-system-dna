import { PgBoss } from "pg-boss";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startTestDb, type TestDb } from "./testdb.js";

/**
 * M0 spike: pg-boss against a real PostgreSQL server using a dedicated queue role.
 * Proves the queue can run under its own least-privilege login, separate from the worker data role.
 * It does NOT prove behavior on Supabase's pooler. See src/supabase-verify.ts for that.
 */

let db: TestDb;
let boss: PgBoss;

beforeAll(async () => {
  db = await startTestDb({ migrations: [] });
  // A dedicated role that owns only the pgboss schema.
  await db.admin.query(`
    create role sd_queue login password 'queue-pw' nobypassrls nocreaterole;
    grant create on database sd to sd_queue;
  `);
  boss = new PgBoss({
    connectionString: `postgres://sd_queue:queue-pw@127.0.0.1:${db.port}/sd`,
    schema: "pgboss",
  });
  boss.on("error", () => {});
  await boss.start();
}, 180_000);

afterAll(async () => {
  await boss?.stop({ graceful: false }).catch(() => {});
  await db?.stop();
});

describe("pg-boss on real PostgreSQL", () => {
  it("creates its schema under the dedicated role, not as a superuser", async () => {
    const r = await db.admin.query(
      "select nspowner::regrole::text as owner from pg_namespace where nspname = 'pgboss'",
    );
    expect(r.rows[0].owner).toBe("sd_queue");
  });

  it("delivers an ids-only job exactly once and completes it", async () => {
    await boss.createQueue("analyze");
    const payload = { jobId: "11111111-1111-4111-8111-111111111111" };
    const id = await boss.send("analyze", payload);
    expect(id).toBeTruthy();

    const first = await boss.fetch<typeof payload>("analyze");
    expect(first).toHaveLength(1);
    expect(first[0]?.data).toEqual(payload);

    const second = await boss.fetch("analyze");
    expect(second).toHaveLength(0);

    await boss.complete("analyze", first[0]!.id);
    const state = await boss.getJobById("analyze", first[0]!.id);
    expect(state?.state).toBe("completed");
  });

  it("retries a failed job with backoff configuration accepted", async () => {
    await boss.createQueue("retry-q");
    await boss.send("retry-q", { jobId: "22222222-2222-4222-8222-222222222222" }, { retryLimit: 2, retryDelay: 1 });
    const [job] = await boss.fetch("retry-q");
    await boss.fail("retry-q", job!.id);
    await new Promise((r) => setTimeout(r, 2500));
    const again = await boss.fetch("retry-q");
    expect(again.length).toBe(1);
  });

  it("the queue role cannot read application tables", async () => {
    await db.admin.query("create table public.secret_stuff (v text); insert into public.secret_stuff values ('x');");
    const { default: pg } = await import("pg");
    const c = new pg.Client({ connectionString: `postgres://sd_queue:queue-pw@127.0.0.1:${db.port}/sd` });
    await c.connect();
    const err = await c.query("select * from public.secret_stuff").then(() => undefined, (e: { code?: string }) => e.code);
    await c.end();
    expect(err).toBe("42501");
  });
});
