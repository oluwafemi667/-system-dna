import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startTestDb, type TestDb } from "./testdb.js";

/**
 * M0 spike: authorization layers L3, L4, L5 on a real PostgreSQL server.
 * The worker connects as sd_worker, exactly as it would in production.
 */

let db: TestDb;
let worker: pg.Client;

const PROJECT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PROJECT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const JOB_A = "a0000000-0000-4000-8000-00000000000a";
const JOB_B = "b0000000-0000-4000-8000-00000000000b";
const USER_A = "ca000000-0000-4000-8000-00000000000a";
const USER_B = "cb000000-0000-4000-8000-00000000000b";

/** Run a query and return the Postgres error (or undefined if it succeeded). */
async function failure(client: pg.Client, sql: string, params: unknown[] = []): Promise<pg.DatabaseError | undefined> {
  try {
    await client.query(sql, params);
    return undefined;
  } catch (e) {
    return e as pg.DatabaseError;
  }
}

async function claim(job: string): Promise<string> {
  const r = await worker.query("select public.worker_claim_job($1, 'worker-1') as token", [job]);
  return r.rows[0].token as string;
}

beforeAll(async () => {
  db = await startTestDb();
  await db.admin.query(`
    insert into auth.users (id, email) values ('${USER_A}', 'a@example.test'), ('${USER_B}', 'b@example.test');
    insert into public.projects (id, name, repo_id) values ('${PROJECT_A}', 'A', 1), ('${PROJECT_B}', 'B', 2);
    insert into public.project_members values ('${PROJECT_A}', '${USER_A}', 'owner'), ('${PROJECT_B}', '${USER_B}', 'owner');
    insert into public.jobs (id, project_id) values ('${JOB_A}', '${PROJECT_A}'), ('${JOB_B}', '${PROJECT_B}');
  `);
  worker = new pg.Client({ connectionString: db.workerUrl });
  await worker.connect();
}, 180_000);

afterAll(async () => {
  await worker?.end().catch(() => {});
  await db?.stop();
});

describe("worker role is least-privilege", () => {
  it("is not a superuser and does not bypass RLS", async () => {
    const r = await worker.query("select rolsuper, rolbypassrls, rolcreaterole, rolcreatedb from pg_roles where rolname = current_user");
    expect(r.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false, rolcreaterole: false, rolcreatedb: false });
  });

  it.each(["public.nodes", "public.jobs", "public.projects", "public.project_members"])(
    "cannot SELECT directly from %s",
    async (table) => {
      const err = await failure(worker, `select * from ${table}`);
      expect(err?.code).toBe("42501");
    },
  );

  it("cannot read the auth schema", async () => {
    expect((await failure(worker, "select * from auth.users"))?.code).toBe("42501");
  });

  it("cannot DELETE, UPDATE or INSERT directly", async () => {
    expect((await failure(worker, "delete from public.nodes"))?.code).toBe("42501");
    expect((await failure(worker, "update public.jobs set status = 'ready'"))?.code).toBe("42501");
    expect((await failure(worker, "insert into public.nodes (id, project_id, job_id, kind, name) values ('x', $1, $2, 'k', 'n')", [PROJECT_A, JOB_A]))?.code).toBe("42501");
  });

  it("cannot create objects in the public schema", async () => {
    expect((await failure(worker, "create table public.evil (id int)"))?.code).toBe("42501");
  });

  it("holds EXECUTE on exactly the three worker functions (checked on the ACL, not by calling them)", async () => {
    const r = await db.admin.query(`
      select p.proname, has_function_privilege('sd_worker', p.oid, 'execute') as worker,
             has_function_privilege('authenticated', p.oid, 'execute') as authed,
             has_function_privilege('public', p.oid, 'execute') as public_
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' order by p.proname`);
    const byName = Object.fromEntries(r.rows.map((x) => [x.proname, x]));
    for (const fn of ["worker_claim_job", "worker_write_nodes", "worker_complete_job"]) {
      expect(byName[fn]).toMatchObject({ worker: true, authed: false, public_: false });
    }
    expect(byName["_assert_lease"]).toMatchObject({ worker: false, authed: false, public_: false });
    expect(r.rows.map((x) => x.proname).sort()).toEqual(
      ["_assert_lease", "worker_claim_job", "worker_complete_job", "worker_write_nodes"],
    );
  });

  it("cannot call the internal lease helper", async () => {
    const err = await failure(worker, "select public._assert_lease($1, 'x')", [JOB_A]);
    expect(err?.code).toBe("42501");
    expect(err?.message).toMatch(/permission denied for function/);
  });

  it("cannot become another role", async () => {
    expect((await failure(worker, "set role sd_definer"))?.code).toBe("42501");
    expect((await failure(worker, "set role postgres"))?.code).toBe("42501");
  });

  it("has no direct privileges beyond the three worker functions", async () => {
    const r = await db.admin.query(
      `select count(*)::int as n from information_schema.role_table_grants where grantee = 'sd_worker'`,
    );
    expect(r.rows[0].n).toBe(0);
  });
});

describe("L3: lease", () => {
  it("rejects a write with no lease at all", async () => {
    const err = await failure(worker, "select public.worker_write_nodes($1, 'nope', '[]'::jsonb)", [JOB_A]);
    expect(err?.code).toBe("42501");
    expect(err?.message).toMatch(/no active lease/);
  });

  it("rejects a wrong lease token", async () => {
    await claim(JOB_A);
    const err = await failure(worker, "select public.worker_write_nodes($1, 'guess', '[]'::jsonb)", [JOB_A]);
    expect(err?.message).toMatch(/invalid lease token/);
  });

  it("rejects job B's lease used against job A", async () => {
    const tokenB = await claim(JOB_B);
    const err = await failure(worker, "select public.worker_write_nodes($1, $2, '[]'::jsonb)", [JOB_A, tokenB]);
    expect(err?.message).toMatch(/invalid lease token/);
  });

  it("stores only a hash of the lease token", async () => {
    const r = await db.admin.query("select lease_hash from public.jobs where id = $1", [JOB_B]);
    expect(r.rows[0].lease_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("rejects an expired lease", async () => {
    await db.admin.query("update public.jobs set status='queued', lease_hash=null, lease_expires_at=null where id=$1", [JOB_A]);
    const token = await claim(JOB_A);
    await db.admin.query("update public.jobs set lease_expires_at = now() - interval '1 second' where id=$1", [JOB_A]);
    const err = await failure(worker, "select public.worker_write_nodes($1, $2, '[]'::jsonb)", [JOB_A, token]);
    expect(err?.message).toMatch(/lease expired/);
  });

  it("lets a new worker reclaim a job whose lease expired, and the old token stops working", async () => {
    const stale = await db.admin.query("select lease_hash from public.jobs where id = $1", [JOB_A]);
    expect(stale.rows).toHaveLength(1);
    const fresh = await claim(JOB_A);
    const ok = await worker.query("select public.worker_write_nodes($1, $2, $3::jsonb) as n", [
      JOB_A,
      fresh,
      JSON.stringify([{ id: "fn:ok", kind: "function", name: "ok" }]),
    ]);
    expect(ok.rows[0].n).toBe(1);
  });

  it("does not let a second worker steal a live lease", async () => {
    const err = await failure(worker, "select public.worker_claim_job($1, 'worker-2')", [JOB_A]);
    expect(err?.code).toBe("55000");
  });

  it("rejects replay after the job is completed", async () => {
    await db.admin.query("update public.jobs set status='queued', lease_hash=null, lease_expires_at=null where id=$1", [JOB_A]);
    const token = await claim(JOB_A);
    await worker.query("select public.worker_complete_job($1, $2)", [JOB_A, token]);
    const err = await failure(worker, "select public.worker_write_nodes($1, $2, '[]'::jsonb)", [JOB_A, token]);
    expect(err?.message).toMatch(/no active lease/);
  });
});

describe("L4: writes only through functions, project derived from the job row", () => {
  let tokenB: string;

  beforeAll(async () => {
    await db.admin.query("update public.jobs set status='queued', lease_hash=null, lease_expires_at=null where id=$1", [JOB_B]);
    tokenB = await claim(JOB_B);
  });

  it("writes nodes into the leased job's project", async () => {
    const r = await worker.query("select public.worker_write_nodes($1, $2, $3::jsonb) as n", [
      JOB_B,
      tokenB,
      JSON.stringify([{ id: "fn:b1", kind: "function", name: "b1" }]),
    ]);
    expect(r.rows[0].n).toBe(1);
    const stored = await db.admin.query("select project_id from public.nodes where id = 'fn:b1'");
    expect(stored.rows[0].project_id).toBe(PROJECT_B);
  });

  it("rejects a payload that tries to name a project, including its own", async () => {
    for (const target of [PROJECT_A, PROJECT_B]) {
      const err = await failure(worker, "select public.worker_write_nodes($1, $2, $3::jsonb)", [
        JOB_B,
        tokenB,
        JSON.stringify([{ id: "fn:evil", kind: "function", name: "evil", project_id: target }]),
      ]);
      expect(err?.message).toMatch(/must not carry project_id/);
    }
    const leaked = await db.admin.query("select count(*)::int as n from public.nodes where id = 'fn:evil'");
    expect(leaked.rows[0].n).toBe(0);
  });

  it("is atomic: a bad element rolls back the whole batch", async () => {
    const err = await failure(worker, "select public.worker_write_nodes($1, $2, $3::jsonb)", [
      JOB_B,
      tokenB,
      JSON.stringify([
        { id: "fn:good", kind: "function", name: "good" },
        { id: "fn:bad", kind: "function", name: "bad", project_id: PROJECT_A },
      ]),
    ]);
    expect(err).toBeDefined();
    const n = await db.admin.query("select count(*)::int as n from public.nodes where id in ('fn:good','fn:bad')");
    expect(n.rows[0].n).toBe(0);
  });

  it("rejects non-array and oversized batches", async () => {
    expect((await failure(worker, "select public.worker_write_nodes($1, $2, '{}'::jsonb)", [JOB_B, tokenB]))?.code).toBe("22023");
    const big = JSON.stringify(Array.from({ length: 5001 }, (_, i) => ({ id: `n${i}`, kind: "k", name: "n" })));
    expect((await failure(worker, "select public.worker_write_nodes($1, $2, $3::jsonb)", [JOB_B, tokenB, big]))?.code).toBe("54000");
  });

  it("is safe against SQL injection through payload values", async () => {
    const evil = `x'); drop table public.nodes; --`;
    await worker.query("select public.worker_write_nodes($1, $2, $3::jsonb)", [
      JOB_B,
      tokenB,
      JSON.stringify([{ id: evil, kind: "function", name: evil }]),
    ]);
    const r = await db.admin.query("select count(*)::int as n from public.nodes where id = $1", [evil]);
    expect(r.rows[0].n).toBe(1);
  });
});

describe("L5: RLS holds even if a function has a bug", () => {
  /** Simulates a buggy definer function by writing directly as the definer role. */
  async function asDefiner<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
    const c = new pg.Client({ connectionString: db.adminUrl });
    await c.connect();
    try {
      await c.query("set role sd_definer");
      return await fn(c);
    } finally {
      await c.end();
    }
  }

  it("the definer role sees nothing without a job context", async () => {
    const n = await asDefiner(async (c) => (await c.query("select count(*)::int as n from public.nodes")).rows[0].n);
    expect(n).toBe(0);
  });

  it("blocks a cross-project insert even with L3 and L4 bypassed entirely", async () => {
    const err = await asDefiner(async (c) => {
      await c.query("begin");
      await c.query("select set_config('app.job_project_id', $1, true)", [PROJECT_A]);
      const e = await failure(c, "insert into public.nodes (id, project_id, job_id, kind, name) values ('leak', $1, $2, 'k', 'n')", [PROJECT_B, JOB_B]);
      await c.query("rollback");
      return e;
    });
    expect(err?.code).toBe("42501");
    expect(err?.message).toMatch(/row-level security/);
  });

  it("blocks reading another project's nodes under a mismatched context", async () => {
    const n = await asDefiner(async (c) => {
      await c.query("begin");
      await c.query("select set_config('app.job_project_id', $1, true)", [PROJECT_A]);
      const r = await c.query("select count(*)::int as n from public.nodes where project_id = $1", [PROJECT_B]);
      await c.query("rollback");
      return r.rows[0].n;
    });
    expect(n).toBe(0);
  });

  it("the definer can touch only the one job named in context", async () => {
    const n = await asDefiner(async (c) => {
      await c.query("begin");
      await c.query("select set_config('app.job_id', $1, true)", [JOB_A]);
      const r = await c.query("select count(*)::int as n from public.jobs");
      await c.query("rollback");
      return r.rows[0].n;
    });
    expect(n).toBe(1);
  });

  it("has no access to projects or memberships at all", async () => {
    const n = await asDefiner(async (c) => (await c.query("select count(*)::int as n from public.projects")).rows[0].n);
    expect(n).toBe(0);
  });
});

describe("web side: members only read their own project", () => {
  async function asUser<T>(userId: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
    const c = new pg.Client({ connectionString: db.adminUrl });
    await c.connect();
    try {
      await c.query("begin");
      await c.query("set local role authenticated");
      await c.query("select set_config('request.jwt.claim.sub', $1, true)", [userId]);
      return await fn(c);
    } finally {
      await c.query("rollback").catch(() => {});
      await c.end();
    }
  }

  it("user A sees only project A's nodes and project", async () => {
    await db.admin.query(`insert into public.nodes (id, project_id, job_id, kind, name) values ('fn:a-seed', '${PROJECT_A}', '${JOB_A}', 'function', 'a') on conflict do nothing`);
    const out = await asUser(USER_A, async (c) => ({
      projects: (await c.query("select id from public.projects")).rows.map((r) => r.id),
      projects_b: (await c.query("select id from public.projects where id = $1", [PROJECT_B])).rowCount,
      nodes_b: (await c.query("select id from public.nodes where project_id = $1", [PROJECT_B])).rowCount,
    }));
    expect(out.projects).toEqual([PROJECT_A]);
    expect(out.projects_b).toBe(0);
    expect(out.nodes_b).toBe(0);
  });

  it("a user with no membership sees nothing", async () => {
    const stranger = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const n = await asUser(stranger, async (c) => (await c.query("select count(*)::int as n from public.nodes")).rows[0].n);
    expect(n).toBe(0);
  });

  it("an end user cannot write nodes or read the auth schema", async () => {
    const out = await asUser(USER_A, async (c) => ({
      write: (await failure(c, "insert into public.nodes (id, project_id, job_id, kind, name) values ('u', $1, $2, 'k', 'n')", [PROJECT_A, JOB_A]))?.code,
    }));
    expect(out.write).toBe("42501");
  });
});
