import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { publicCanExecute, runProbe, type ProbeOptions, type ProbeResult } from "./supabase-verify.js";
import { startTestDb, type TestDb } from "./testdb.js";

/**
 * The probe is meant for a real Supabase project, but its own logic must be correct. This runs it
 * against local PostgreSQL as a NON-superuser that can create roles, which is the closest local
 * match to Supabase's `postgres` role. It proves the probe passes on a compliant server, fails when a
 * capability is missing, and leaves nothing behind.
 */

let db: TestDb;

beforeAll(async () => {
  db = await startTestDb({ migrations: [] });
  await db.admin.query(`create role sd_like_supabase login password 'pw' createrole nobypassrls nosuperuser`);
  await db.admin.query(`grant create on database sd to sd_like_supabase`);
  await db.admin.query(`create role sd_no_createrole login password 'pw' nocreaterole nobypassrls nosuperuser`);
  await db.admin.query(`grant create on database sd to sd_no_createrole`);
}, 180_000);

afterAll(async () => {
  await db?.stop();
});

async function probeAs(role: string, options: ProbeOptions = {}): Promise<ProbeResult[]> {
  const c = new pg.Client({ connectionString: `postgres://${role}:pw@127.0.0.1:${db.port}/sd` });
  await c.connect();
  try {
    return await runProbe(c, options);
  } finally {
    await c.end();
  }
}

describe("supabase probe logic", () => {
  it("passes every check for a non-superuser role that can create roles", async () => {
    const results = await probeAs("sd_like_supabase");
    const failed = results.filter((r) => !r.ok);
    expect(failed, JSON.stringify(failed, null, 2)).toEqual([]);
    expect(results.length).toBeGreaterThanOrEqual(11);
    for (const name of ["RLS under FORCE: the worker calls", "RLS under FORCE: a write into another project", "control: without FORCE"]) {
      expect(results.find((r) => r.name.startsWith(name))?.ok, name).toBe(true);
    }
  });

  it("reports a failure, not a crash, when the role cannot create roles", async () => {
    const results = await probeAs("sd_no_createrole");
    const create = results.find((r) => r.name.startsWith("can create a restricted role"));
    expect(create?.ok).toBe(false);
    expect(create?.detail).toMatch(/42501/);
  });

  it("flags a superuser connection, because RLS would not be exercised", async () => {
    const results = await runProbe(db.admin); // the admin connection is a superuser
    const su = results.find((r) => r.name.startsWith("prerequisite: connecting role"));
    expect(su?.ok).toBe(false);
    expect(su?.detail).toMatch(/superuser or bypasses RLS/);
  });

  it("detects a missing FORCE ROW LEVEL SECURITY (mutation: the behavior checks must fail)", async () => {
    const results = await probeAs("sd_like_supabase", { testOnlySkipForce: true });
    const inScope = results.find((r) => r.name.startsWith("RLS under FORCE: the worker calls"));
    const cross = results.find((r) => r.name.startsWith("RLS under FORCE: a write into another project"));
    expect(inScope?.ok).toBe(false);
    expect(inScope?.detail).toMatch(/RLS did not filter the owner/);
    expect(cross?.ok).toBe(false);
    expect(cross?.detail).toMatch(/was not denied/);
  });

  it("leaves no role or schema behind after any run", async () => {
    const left = await db.admin.query(
      `select (select count(*) from pg_roles where rolname = 'sd_probe_worker')::int as r,
              (select count(*) from pg_namespace where nspname = 'sd_probe_schema')::int as s`,
    );
    expect(left.rows[0]).toEqual({ r: 0, s: 0 });
  });
});

describe("PUBLIC execute detection", () => {
  it("reads PUBLIC from the ACL: a new function is public, a revoked one is not", async () => {
    await db.admin.query("create function public.acl_probe() returns int language sql as $$ select 1 $$");
    expect(await publicCanExecute(db.admin, "public.acl_probe()")).toBe(true);
    await db.admin.query("revoke execute on function public.acl_probe() from public");
    expect(await publicCanExecute(db.admin, "public.acl_probe()")).toBe(false);
    // An explicit grant to a role must not be mistaken for a PUBLIC grant.
    await db.admin.query("grant execute on function public.acl_probe() to sd_like_supabase");
    expect(await publicCanExecute(db.admin, "public.acl_probe()")).toBe(false);
    await db.admin.query("grant execute on function public.acl_probe() to public");
    expect(await publicCanExecute(db.admin, "public.acl_probe()")).toBe(true);
  });

  it("records how has_function_privilege treats the name 'public' on this server", async () => {
    await db.admin.query("create function public.acl_probe2() returns int language sql as $$ select 1 $$");
    await db.admin.query("revoke execute on function public.acl_probe2() from public");
    let outcome: string;
    try {
      const r = await db.admin.query(
        "select has_function_privilege('public', 'public.acl_probe2()'::regprocedure, 'execute') as p",
      );
      outcome = `returned ${String(r.rows[0].p)}`;
    } catch (e) {
      outcome = `error ${(e as { code?: string }).code}`;
    }
    // Informational: the probe does not depend on this. Print it so the behavior is on record.
    process.stdout.write(`has_function_privilege('public', ...) on this server: ${outcome}\n`);
    expect(await publicCanExecute(db.admin, "public.acl_probe2()")).toBe(false);
  });
});
