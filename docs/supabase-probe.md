# Supabase probe

Purpose: confirm on a real Supabase project the capabilities the authorization design depends on (spec section 7). Local PostgreSQL 18.7 passes every check below. A pass on Supabase is what closes the "Supabase spike" exit criterion. Nothing here has been run on Supabase yet.

## How to run
Requirements: Node 22.12 or newer, then `pnpm install` at the repo root.

macOS or Linux:
```
cd packages/db
SUPABASE_DB_URL='<session pooler connection string, port 5432>' pnpm probe
```
Windows PowerShell:
```
cd packages\db
$env:SUPABASE_DB_URL='<session pooler connection string, port 5432>'
pnpm probe
$env:SUPABASE_DB_URL=$null
```
`pnpm probe` runs `node --experimental-strip-types src/supabase-verify.ts`. On Node 22.12 the flag is required: without it Node fails with ERR_UNKNOWN_FILE_EXTENSION (checked on Node 22.12.0). Newer Node releases strip types by default (verified without the flag on 22.23.5) and still accept the flag. A one-line "ExperimentalWarning: Type Stripping" is expected and harmless.

Run it once with the session pooler string. If your network reaches IPv6, run it again with the direct string. Do not use the transaction pooler (port 6543): the first check will fail on purpose, because the queue and worker need session state.

The output contains check names, PASS or FAIL and details. It never prints the connection string. Paste the full output back. If the connection itself fails, the error text can include the host name, so check it before pasting.

Afterwards delete the throwaway project, or reset its database password.

## What each check proves
Everything runs in one transaction that is rolled back, so nothing is created permanently. The last check confirms that.

| Check | What it demonstrates | Evidence type |
|---|---|---|
| session state persists | Connection keeps session state (not a transaction-mode pooler) | behavior |
| connected role and server version | Which role and PostgreSQL version Supabase gives us | information |
| can create a restricted role | The connecting role may create roles, and on PostgreSQL 16 and later may assume them (GRANT ... WITH SET) | behavior |
| schema, FORCE RLS, policy | Supabase allows FORCE ROW LEVEL SECURITY and policies on our own tables | catalog flags |
| PUBLIC execute revoked | A new function is executable by PUBLIC (control), the revoke removes it, read from the function's ACL with `aclexplode` (grantee 0 is PUBLIC) and not from a privilege function with the name 'public' | ACL inspection with negative control |
| assume restricted role, direct read denied | SET ROLE works and a direct table read fails with 42501 | behavior |
| prerequisite: not superuser, not BYPASSRLS | A superuser or BYPASSRLS connection would make results meaningless | role flags, stated as a prerequisite only |
| function-owner setup | A non-superuser NOBYPASSRLS role owns two tables and two SECURITY DEFINER functions, PUBLIC execute is revoked, only the worker role can execute them | catalog facts |
| RLS under FORCE, in scope | The worker role calls the definer function. It inserts for project 1 and reads back 2 of 3 rows, so the other project's row is hidden from the table owner | behavior |
| RLS under FORCE, cross project | The same function writing a row for project 2 while scoped to project 1 fails with 42501, even though its owner owns the table | behavior |
| control: no FORCE | An identical table without FORCE lets the owner write across projects and see all 3 rows. This shows the two checks above would catch a missing FORCE | behavior (negative control) |
| nothing persisted | No role or schema is left | behavior |

Limits of this probe, stated plainly:
- It tests a minimal stand-in, not the full migration. The real migration is applied and tested in M3b.
- It does not test Supabase's `auth` schema, the real `authenticated` role, the PostgREST API or Realtime exposure of our tables. M2 and M3b must check that tables in `public` are not exposed through the Data API without RLS.
- It does not test pg-boss on Supabase, or reaching Supabase from Fly.

## Local verification (not Supabase)
- 12 probe checks pass on PostgreSQL 18.7 as a non-superuser CREATEROLE role. Run through the real command on Node 22.12.0.
- Mutation check: with FORCE skipped on the "forced" table, the in-scope and cross-project checks both fail (test: "detects a missing FORCE").
- ACL helper tests: new function reports PUBLIC execute, revoked reports none, a grant to an ordinary role is not mistaken for PUBLIC, a grant to PUBLIC is detected.
- On this PostgreSQL 18.7 server `has_function_privilege('public', ...)` returned true for an unrevoked function and false for a revoked one, so it does work here. The probe still reads the ACL, because that is the documented representation of PUBLIC and does not depend on server behavior.
