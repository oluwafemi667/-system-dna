-- M0 authorization spike: layers L3, L4 and L5 of spec section 7 on a real Postgres engine.
-- This is a minimal slice of the real schema: just enough tables to prove the pattern.
-- Supabase specifics (the `auth` schema and the `authenticated` role) are simulated and must be
-- confirmed on a real Supabase project with packages/db/src/supabase-verify.ts.

-- ---------------------------------------------------------------------------
-- Roles
-- ---------------------------------------------------------------------------
-- sd_definer: owns the tables and the SECURITY DEFINER functions. NOT a superuser, NOT BYPASSRLS,
--             and every tenant table has FORCE ROW LEVEL SECURITY, so RLS applies to it too (L5).
-- sd_worker : the role the control worker connects as. It holds EXECUTE on worker_* functions only.
-- authenticated: stand-in for Supabase's end-user role (RLS by project membership).
create role sd_definer nologin nobypassrls;
create role sd_worker login nobypassrls nocreatedb nocreaterole noinherit;
create role authenticated nologin nobypassrls;

-- Stand-in for the Supabase auth schema. The worker must never be able to read it.
create schema auth;
create table auth.users (id uuid primary key, email text not null);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table public.projects (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  repo_id bigint not null
);

create table public.project_members (
  project_id uuid not null references public.projects(id) on delete cascade,
  user_id uuid not null,
  role text not null check (role in ('owner', 'member', 'viewer')),
  primary key (project_id, user_id)
);

create table public.jobs (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  status text not null default 'queued' check (status in ('queued', 'claimed', 'ready', 'failed')),
  claimed_by text,
  lease_hash text,
  lease_expires_at timestamptz
);

create table public.nodes (
  id text not null,
  project_id uuid not null references public.projects(id) on delete cascade,
  job_id uuid not null references public.jobs(id) on delete cascade,
  kind text not null,
  name text not null,
  primary key (project_id, id)
);

alter table public.projects owner to sd_definer;
alter table public.project_members owner to sd_definer;
alter table public.jobs owner to sd_definer;
alter table public.nodes owner to sd_definer;

-- ---------------------------------------------------------------------------
-- Lock everything down first, then grant the minimum
-- ---------------------------------------------------------------------------
revoke all on schema public from public;
grant usage on schema public to sd_worker, authenticated, sd_definer;
revoke all on all tables in schema public from public;
revoke all on schema auth from public;
-- Functions are executable by PUBLIC by default. A schema-scoped ALTER DEFAULT PRIVILEGES cannot
-- remove that, so this one is global to the creating role. Each function below also gets an
-- explicit revoke, so correctness does not depend on this line alone.
alter default privileges revoke execute on functions from public;

alter table public.projects enable row level security;
alter table public.project_members enable row level security;
alter table public.jobs enable row level security;
alter table public.nodes enable row level security;
alter table public.projects force row level security;
alter table public.project_members force row level security;
alter table public.jobs force row level security;
alter table public.nodes force row level security;

-- ---------------------------------------------------------------------------
-- RLS policies
-- ---------------------------------------------------------------------------
-- End users: read only what their membership grants.
grant select on public.projects, public.project_members, public.nodes to authenticated;

create policy members_read_own_memberships on public.project_members
  for select to authenticated using (user_id = auth.uid());

create policy members_read_projects on public.projects
  for select to authenticated
  using (exists (select 1 from public.project_members m where m.project_id = projects.id and m.user_id = auth.uid()));

create policy members_read_nodes on public.nodes
  for select to authenticated
  using (exists (select 1 from public.project_members m where m.project_id = nodes.project_id and m.user_id = auth.uid()));

-- Definer role (L5): may touch exactly one job per transaction (app.job_id), and may only write
-- nodes belonging to the project that job belongs to (app.job_project_id). Both settings are
-- transaction-local and are set by the worker_* functions from the job row, never from payloads.
create policy definer_one_job on public.jobs
  for all to sd_definer
  using (id = nullif(current_setting('app.job_id', true), '')::uuid)
  with check (id = nullif(current_setting('app.job_id', true), '')::uuid);

create policy definer_job_project_nodes on public.nodes
  for all to sd_definer
  using (project_id = nullif(current_setting('app.job_project_id', true), '')::uuid)
  with check (project_id = nullif(current_setting('app.job_project_id', true), '')::uuid);

grant select, insert, update on public.jobs to sd_definer;
grant select, insert, update on public.nodes to sd_definer;
-- No policy on projects or project_members for sd_definer: with FORCE RLS it sees nothing there.

-- ---------------------------------------------------------------------------
-- Worker functions (L3 lease, L4 write only through functions)
-- ---------------------------------------------------------------------------
create function public.worker_claim_job(p_job_id uuid, p_worker text, p_lease_seconds int default 900)
returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_job public.jobs%rowtype;
  v_token text;
begin
  perform set_config('app.job_id', p_job_id::text, true);
  select * into v_job from public.jobs where id = p_job_id for update;
  if not found then
    raise exception 'job not found' using errcode = 'P0002';
  end if;
  if not (v_job.status = 'queued' or (v_job.status = 'claimed' and v_job.lease_expires_at < now())) then
    raise exception 'job is not claimable' using errcode = '55000';
  end if;
  -- Two random UUIDs: 244 random bits, unguessable. Only the hash is stored.
  v_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  update public.jobs
     set status = 'claimed',
         claimed_by = p_worker,
         lease_hash = encode(sha256(convert_to(v_token, 'utf8')), 'hex'),
         lease_expires_at = now() + make_interval(secs => p_lease_seconds)
   where id = p_job_id;
  return v_token;
end $$;

-- Internal: verifies the lease and returns the job's project. Not granted to anyone.
create function public._assert_lease(p_job_id uuid, p_lease text)
returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_job public.jobs%rowtype;
begin
  perform set_config('app.job_id', p_job_id::text, true);
  select * into v_job from public.jobs where id = p_job_id;
  if not found or v_job.status <> 'claimed' then
    raise exception 'no active lease' using errcode = '42501';
  end if;
  if v_job.lease_expires_at is null or v_job.lease_expires_at < now() then
    raise exception 'lease expired' using errcode = '42501';
  end if;
  if v_job.lease_hash is distinct from encode(sha256(convert_to(coalesce(p_lease, ''), 'utf8')), 'hex') then
    raise exception 'invalid lease token' using errcode = '42501';
  end if;
  return v_job.project_id;
end $$;

create function public.worker_write_nodes(p_job_id uuid, p_lease text, p_batch jsonb)
returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_project uuid;
  v_elem jsonb;
  v_count int := 0;
begin
  if jsonb_typeof(p_batch) is distinct from 'array' then
    raise exception 'batch must be an array' using errcode = '22023';
  end if;
  if jsonb_array_length(p_batch) > 5000 then
    raise exception 'batch too large' using errcode = '54000';
  end if;

  v_project := public._assert_lease(p_job_id, p_lease);
  -- project comes from the job row, never from the payload
  perform set_config('app.job_project_id', v_project::text, true);

  for v_elem in select * from jsonb_array_elements(p_batch) loop
    if v_elem ? 'project_id' then
      raise exception 'payload must not carry project_id' using errcode = '42501';
    end if;
    insert into public.nodes (id, project_id, job_id, kind, name)
    values (v_elem->>'id', v_project, p_job_id, v_elem->>'kind', v_elem->>'name');
    v_count := v_count + 1;
  end loop;
  return v_count;
end $$;

create function public.worker_complete_job(p_job_id uuid, p_lease text)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public._assert_lease(p_job_id, p_lease);
  update public.jobs set status = 'ready', lease_hash = null, lease_expires_at = null where id = p_job_id;
end $$;

alter function public.worker_claim_job(uuid, text, int) owner to sd_definer;
alter function public._assert_lease(uuid, text) owner to sd_definer;
alter function public.worker_write_nodes(uuid, text, jsonb) owner to sd_definer;
alter function public.worker_complete_job(uuid, text) owner to sd_definer;

revoke execute on function public.worker_claim_job(uuid, text, int) from public;
revoke execute on function public._assert_lease(uuid, text) from public;
revoke execute on function public.worker_write_nodes(uuid, text, jsonb) from public;
revoke execute on function public.worker_complete_job(uuid, text) from public;

grant execute on function public.worker_claim_job(uuid, text, int) to sd_worker;
grant execute on function public.worker_write_nodes(uuid, text, jsonb) to sd_worker;
grant execute on function public.worker_complete_job(uuid, text) to sd_worker;
grant execute on function public._assert_lease(uuid, text) to sd_definer;
