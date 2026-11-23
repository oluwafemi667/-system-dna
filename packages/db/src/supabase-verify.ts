/**
 * Supabase capability probe (M0 exit criterion: "Supabase spike").
 *
 * The authorization design (spec section 7) needs a custom restricted login role, FORCE ROW LEVEL
 * SECURITY, SECURITY DEFINER functions with revoked PUBLIC execute, and a connection that keeps
 * session state (for the job queue). This script checks each of those against a REAL Supabase
 * project, which the local PostgreSQL test suite cannot do.
 *
 * Safety: every check runs inside one transaction that is always rolled back. The script creates
 * nothing permanent. It never prints the connection string.
 *
 * Usage (you create a throwaway Supabase project and pass its connection string):
 *   SUPABASE_DB_URL='postgresql://...' pnpm --filter @system-dna/db probe
 * The "probe" script runs `node --experimental-strip-types`, which Node 22.12 needs to run a
 * TypeScript file (newer releases such as 22.23.5 run it without the flag, and still accept it).
 * Run it once with the session-mode pooler string (port 5432) and, if reachable, once with the
 * direct connection string.
 */
import { pathToFileURL } from "node:url";
import pg from "pg";

export interface ProbeResult {
  name: string;
  ok: boolean;
  detail: string;
}

const SCHEMA = "sd_probe_schema";
const ROLE = "sd_probe_worker";
const DEFINER = "sd_probe_definer";
const P1 = "11111111-1111-1111-1111-111111111111";
const P2 = "22222222-2222-2222-2222-222222222222";

export interface ProbeOptions {
  /** Test-only: skip FORCE ROW LEVEL SECURITY on the "forced" table, to prove the probe notices. */
  testOnlySkipForce?: boolean;
}

/**
 * Whether PUBLIC can execute a function, read from the function's ACL. PUBLIC is a special grantee
 * (oid 0 in aclexplode), not a role, so has_function_privilege('public', ...) is not a reliable
 * way to ask. A NULL ACL means the default ACL, which GRANTS execute to PUBLIC.
 */
export async function publicCanExecute(client: pg.Client, signature: string): Promise<boolean> {
  const r = await client.query(
    `select p.proacl is null
            or exists (select 1 from aclexplode(p.proacl) a
                        where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public_exec
       from pg_proc p where p.oid = $1::regprocedure`,
    [signature],
  );
  return r.rows[0].public_exec as boolean;
}

function describeError(e: unknown): string {
  const err = e as { code?: string; message?: string };
  return `${err.code ?? "error"}: ${err.message ?? String(e)}`;
}

export async function runProbe(client: pg.Client, options: ProbeOptions = {}): Promise<ProbeResult[]> {
  const results: ProbeResult[] = [];

  // Connection behavior is checked outside any transaction.
  try {
    await client.query("select set_config('sd.probe', 'kept', false)");
    const a = await client.query("select pg_backend_pid() as pid");
    const b = await client.query("select current_setting('sd.probe', true) as v, pg_backend_pid() as pid");
    const kept = b.rows[0].v === "kept" && a.rows[0].pid === b.rows[0].pid;
    results.push({
      name: "session state persists across statements (needed by the job queue)",
      ok: kept,
      detail: kept
        ? "same backend and session setting retained: direct or session-mode connection"
        : "session state was lost: this looks like a transaction-mode pooler. Do not use it for the queue or the worker",
    });
  } catch (e) {
    results.push({ name: "session state persists", ok: false, detail: describeError(e) });
  }

  await client.query("begin");
  const check = async (name: string, fn: () => Promise<string>): Promise<void> => {
    await client.query("savepoint probe_step");
    try {
      results.push({ name, ok: true, detail: await fn() });
    } catch (e) {
      await client.query("rollback to savepoint probe_step");
      results.push({ name, ok: false, detail: describeError(e) });
    }
  };

  try {
    await check("connected role and server version", async () => {
      const r = await client.query(
        `select current_user as u, current_setting('server_version') as v,
                r.rolsuper, r.rolcreaterole, r.rolbypassrls
           from pg_roles r where r.rolname = current_user`,
      );
      const row = r.rows[0];
      return `role ${row.u}, PostgreSQL ${row.v}, superuser=${row.rolsuper}, createrole=${row.rolcreaterole}, bypassrls=${row.rolbypassrls}`;
    });

    await check("can create a restricted role (NOBYPASSRLS)", async () => {
      await client.query(`create role ${ROLE} nologin nobypassrls`);
      // PostgreSQL 16 and later no longer let a CREATEROLE role assume a role it created unless it
      // is explicitly granted membership with the SET option. The real worker setup needs this
      // grant too, so the probe checks the same thing instead of assuming it.
      const v = Number((await client.query("show server_version_num")).rows[0].server_version_num);
      await client.query(
        v >= 160000 ? `grant ${ROLE} to current_user with set true` : `grant ${ROLE} to current_user`,
      );
      return `created inside the transaction (rolled back at the end); membership granted${v >= 160000 ? " with SET" : ""}`;
    });

    await check("can create a schema, enable and FORCE row level security, add a policy", async () => {
      await client.query(`create schema ${SCHEMA}`);
      await client.query(`create table ${SCHEMA}.t (id int primary key, project_id uuid not null)`);
      await client.query(`alter table ${SCHEMA}.t enable row level security`);
      await client.query(`alter table ${SCHEMA}.t force row level security`);
      await client.query(
        `create policy p on ${SCHEMA}.t for all to ${ROLE} using (project_id = nullif(current_setting('app.pid', true), '')::uuid)`,
      );
      const r = await client.query(
        `select relrowsecurity, relforcerowsecurity from pg_class where oid = '${SCHEMA}.t'::regclass`,
      );
      if (!r.rows[0].relrowsecurity || !r.rows[0].relforcerowsecurity) throw new Error("RLS flags were not set");
      return "RLS enabled and forced";
    });

    await check("SECURITY DEFINER function: PUBLIC execute revoked (read from the ACL), worker granted", async () => {
      await client.query(
        `create function ${SCHEMA}.f() returns int language sql security definer set search_path = ${SCHEMA}, pg_temp as $$ select 1 $$`,
      );
      // Negative control first: before the revoke, the same ACL query must report PUBLIC can execute.
      // This proves the check can see the problem it is looking for.
      const before = await publicCanExecute(client, `${SCHEMA}.f()`);
      if (!before) throw new Error("control failed: a new function should be executable by PUBLIC by default");
      await client.query(`revoke execute on function ${SCHEMA}.f() from public`);
      await client.query(`grant usage on schema ${SCHEMA} to ${ROLE}`);
      await client.query(`grant execute on function ${SCHEMA}.f() to ${ROLE}`);
      const after = await publicCanExecute(client, `${SCHEMA}.f()`);
      const r = await client.query(
        `select has_function_privilege('${ROLE}', '${SCHEMA}.f()'::regprocedure, 'execute') as w,
                has_table_privilege('${ROLE}', '${SCHEMA}.t', 'select') as t`,
      );
      const { w, t } = r.rows[0];
      if (after) throw new Error("PUBLIC can still execute the function (ACL still has a grantee 0 EXECUTE entry)");
      if (!w) throw new Error("restricted role cannot execute the function");
      if (t) throw new Error("restricted role can read the table directly");
      return "control: PUBLIC could execute before the revoke; after it the ACL has no PUBLIC execute entry; worker can execute; no direct table read";
    });

    await check("the connecting role can assume the restricted role and is denied direct table access", async () => {
      await client.query(`set local role ${ROLE}`);
      // The denied select aborts the transaction, so it gets its own savepoint.
      await client.query("savepoint expect_denied");
      let denied = false;
      try {
        await client.query(`select * from ${SCHEMA}.t`);
      } catch (e) {
        if ((e as { code?: string }).code !== "42501") throw e;
        denied = true;
        await client.query("rollback to savepoint expect_denied");
      } finally {
        await client.query("reset role");
      }
      if (!denied) throw new Error("direct select unexpectedly succeeded");
      return "SET ROLE worked and the direct select failed with 42501";
    });

    await check("prerequisite: connecting role is neither superuser nor BYPASSRLS", async () => {
      const r = await client.query(
        `select (select rolsuper from pg_roles where rolname = current_user) as su,
                (select rolbypassrls from pg_roles where rolname = current_user) as bypass`,
      );
      const { su, bypass } = r.rows[0];
      if (su || bypass) throw new Error("connecting role is a superuser or bypasses RLS; superuser or BYPASSRLS connection");
      return "connecting role is not a superuser and does not bypass RLS (a role flag fact, not proof of enforcement: see the next checks)";
    });

    const v = Number((await client.query("show server_version_num")).rows[0].server_version_num);
    const forceRls = !options.testOnlySkipForce;

    await check("function-owner role setup: non-superuser, NOBYPASSRLS owner of tables and functions", async () => {
      await client.query(`create role ${DEFINER} nologin nobypassrls nosuperuser`);
      await client.query(
        v >= 160000 ? `grant ${DEFINER} to current_user with set true` : `grant ${DEFINER} to current_user`,
      );
      await client.query(`grant usage, create on schema ${SCHEMA} to ${DEFINER}`);
      for (const t of ["rls_forced", "rls_control"]) {
        await client.query(`create table ${SCHEMA}.${t} (id int primary key, project_id uuid not null)`);
        // Seed one row for each of two projects while we still own the table.
        await client.query(`insert into ${SCHEMA}.${t} values (1, '${P1}'), (2, '${P2}')`);
        await client.query(`alter table ${SCHEMA}.${t} enable row level security`);
        await client.query(
          `create policy scope on ${SCHEMA}.${t} for all to ${DEFINER}
             using (project_id = nullif(current_setting('app.pid', true), '')::uuid)
             with check (project_id = nullif(current_setting('app.pid', true), '')::uuid)`,
        );
        // rls_forced gets FORCE; rls_control deliberately does not (it is the negative control).
        // Only the owner can change this, so it is done before ownership moves to the definer role.
        if (t === "rls_forced" && forceRls) await client.query(`alter table ${SCHEMA}.${t} force row level security`);
        await client.query(`alter table ${SCHEMA}.${t} owner to ${DEFINER}`);
      }
      for (const [fn, table] of [["rw_forced", "rls_forced"], ["rw_control", "rls_control"]] as const) {
        await client.query(
          `create function ${SCHEMA}.${fn}(p_scope uuid, p_insert uuid) returns int language plpgsql
             security definer set search_path = ${SCHEMA}, pg_temp as $$
           begin
             perform set_config('app.pid', p_scope::text, true);
             insert into ${SCHEMA}.${table} (id, project_id) values ((random() * 1000000000)::int + 10, p_insert);
             return (select count(*) from ${SCHEMA}.${table})::int;
           end $$`,
        );
        await client.query(`alter function ${SCHEMA}.${fn}(uuid, uuid) owner to ${DEFINER}`);
        await client.query(`revoke execute on function ${SCHEMA}.${fn}(uuid, uuid) from public`);
        await client.query(`grant execute on function ${SCHEMA}.${fn}(uuid, uuid) to ${ROLE}`);
      }
      const c = await client.query(
        `select p.proname, o.rolname as owner, p.prosecdef, o.rolsuper, o.rolbypassrls
           from pg_proc p join pg_roles o on o.oid = p.proowner
          where p.proname in ('rw_forced', 'rw_control') and p.pronamespace = '${SCHEMA}'::regnamespace`,
      );
      for (const row of c.rows) {
        if (row.owner !== DEFINER || !row.prosecdef || row.rolsuper || row.rolbypassrls) {
          throw new Error(`unexpected function owner state: ${JSON.stringify(row)}`);
        }
      }
      const publicLeak = await publicCanExecute(client, `${SCHEMA}.rw_forced(uuid, uuid)`);
      if (publicLeak) throw new Error("PUBLIC can execute the worker function");
      return "owner is a non-superuser NOBYPASSRLS role, functions are SECURITY DEFINER owned by it, PUBLIC execute revoked, worker granted execute; two tables seeded with one row for each of two projects";
    });

    const asWorker = async <T>(fn: () => Promise<T>): Promise<T> => {
      await client.query(`set local role ${ROLE}`);
      try {
        return await fn();
      } finally {
        await client.query("reset role").catch(() => undefined);
      }
    };

    await check("RLS under FORCE: the worker calls the definer function; reads and writes stay inside one project", async () => {
      const n = await asWorker(async () => {
        const r = await client.query(`select ${SCHEMA}.rw_forced('${P1}', '${P1}') as n`);
        return r.rows[0].n as number;
      });
      // Table holds 3 rows now (P1 seed, P2 seed, the new P1 row). The owner must see only 2.
      if (n !== 2) {
        throw new Error(`function returned ${n} visible rows, expected 2 (a value of 3 means RLS did not filter the owner)`);
      }
      return "in-scope insert succeeded; the function saw 2 of 3 rows (the other project's row was filtered out for the table owner)";
    });

    await check("RLS under FORCE: a write into another project is denied even though the function owner owns the table", async () => {
      const outcome: { code?: string } = {};
      await asWorker(async () => {
        await client.query("savepoint cross_project");
        try {
          await client.query(`select ${SCHEMA}.rw_forced('${P1}', '${P2}')`);
        } catch (e) {
          outcome.code = (e as { code?: string }).code ?? "unknown";
          await client.query("rollback to savepoint cross_project");
        }
      });
      if (outcome.code !== "42501") {
        throw new Error(`cross-project insert was not denied (error code: ${outcome.code ?? "none, it succeeded"})`);
      }
      return "cross-project insert failed with 42501 (new row violates row-level security policy)";
    });

    await check("control: without FORCE the same owner bypasses RLS, which confirms the checks above can detect a missing FORCE", async () => {
      const n = await asWorker(async () => {
        const r = await client.query(`select ${SCHEMA}.rw_control('${P1}', '${P2}') as n`);
        return r.rows[0].n as number;
      });
      // Owner bypass: the cross-project insert succeeds and the owner sees all 3 rows.
      if (n !== 3) throw new Error(`control table behaved unexpectedly: saw ${n} rows, expected 3 with owner bypass`);
      return "cross-project insert succeeded and all 3 rows were visible, i.e. without FORCE the owner is exempt from RLS";
    });

  } finally {
    await client.query("rollback");
  }

  const leftover = await client.query(
    `select (select count(*) from pg_roles where rolname = '${ROLE}')::int as roles,
            (select count(*) from pg_namespace where nspname = '${SCHEMA}')::int as schemas`,
  );
  results.push({
    name: "nothing persisted after rollback",
    ok: leftover.rows[0].roles === 0 && leftover.rows[0].schemas === 0,
    detail: `roles left: ${leftover.rows[0].roles}, schemas left: ${leftover.rows[0].schemas}`,
  });
  return results;
}

async function main(): Promise<void> {
  const url = process.env["SUPABASE_DB_URL"];
  if (!url) {
    process.stderr.write("Set SUPABASE_DB_URL to a connection string for a throwaway Supabase project.\n");
    process.exit(2);
  }
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const results = await runProbe(client);
    for (const r of results) process.stdout.write(`${r.ok ? "PASS" : "FAIL"}  ${r.name}\n      ${r.detail}\n`);
    process.exit(results.every((r) => r.ok) ? 0 : 1);
  } finally {
    await client.end();
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  await main();
}
