-- M3b: ingestion state machine, snapshots, files, secret findings, job events.
-- Additive to 0001. Same model: worker writes ONLY through SECURITY DEFINER functions that derive the project
-- from the job row, every tenant table has FORCE RLS, the definer role is pinned to one job per transaction.
-- Verified on local PostgreSQL only. NOT verified on Supabase (see docs/supabase-probe.md).
--
-- Job state (what the UI shows) is derived from (status, stage):
--   queued                      status = queued
--   fetching|extracting|analyzing|persisting   status = claimed, stage = that stage
--   complete                    status = ready          (snapshot status = complete)
--   failed | cancelled | poison status = that value
-- Stage order is enforced here: fetching -> extracting -> analyzing -> persisting. A stage may be re-run
-- (retry from an earlier stage) but never skipped.

-- ---------------------------------------------------------------------------
-- Constraints on 0001 tables (additive)
-- ---------------------------------------------------------------------------
alter table public.projects add constraint projects_id_repo_unique unique (id, repo_id);

create table public.repository_sources (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  -- Private ingestion is a product cut. The CHECKs make a private or non-GitHub source unrepresentable.
  provider text not null default 'github' check (provider = 'github'),
  visibility text not null default 'public' check (visibility = 'public'),
  owner text not null check (owner ~ '^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$'),
  repo text not null check (repo ~ '^[A-Za-z0-9._-]{1,100}$' and repo not in ('.', '..')),
  repo_id bigint not null check (repo_id > 0),
  -- A source is pinned to ONE immutable commit. Branch names, tags and short shas are unrepresentable.
  pinned_sha text not null check (pinned_sha ~ '^[0-9a-f]{40}$'),
  created_at timestamptz not null default now(),
  unique (project_id, id),
  unique (project_id, owner, repo, pinned_sha),
  -- The source must point at the repo the project is bound to (L7).
  foreign key (project_id, repo_id) references public.projects (id, repo_id)
);

alter table public.jobs drop constraint jobs_status_check;
alter table public.jobs add constraint jobs_status_check
  check (status in ('queued', 'claimed', 'ready', 'failed', 'cancelled', 'poison'));
alter table public.jobs
  add column source_id uuid,
  add column stage text check (stage in ('fetching', 'extracting', 'analyzing', 'persisting')),
  add column last_completed_stage text check (last_completed_stage in ('fetching', 'extracting', 'analyzing', 'persisting')),
  add column attempt int not null default 0,
  add column cancel_requested boolean not null default false,
  add column reason_code text check (reason_code ~ '^[a-z0-9_]{3,48}$'),
  add column failed_stage text,
  add column stage_failures jsonb not null default '{}'::jsonb,
  add column heartbeat_at timestamptz,
  add column created_at timestamptz not null default now(),
  add column finished_at timestamptz;
alter table public.jobs add constraint jobs_source_fk
  foreign key (project_id, source_id) references public.repository_sources (project_id, id);
-- At most one live job per source: enqueue is idempotent.
create unique index jobs_one_active_per_source on public.jobs (source_id) where status in ('queued', 'claimed');

create table public.snapshots (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  source_id uuid not null,
  job_id uuid not null unique references public.jobs(id) on delete cascade,
  commit_sha text not null check (commit_sha ~ '^[0-9a-f]{40}$'),
  status text not null default 'building' check (status in ('building', 'complete', 'failed')),
  file_count int not null default 0,
  finding_count int not null default 0,
  extractor_version text not null check (length(extractor_version) between 1 and 64),
  analyzer_version text not null check (length(analyzer_version) between 1 and 64),
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  unique (project_id, id),
  foreign key (project_id, source_id) references public.repository_sources (project_id, id)
);

create table public.files (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null,
  snapshot_id uuid not null,
  path text not null check (length(path) between 1 and 1024),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes bigint not null check (size_bytes between 0 and 5242880),
  language text check (language ~ '^[a-z0-9+#._-]{1,32}$'),
  redacted boolean not null default false,
  unique (snapshot_id, path),
  foreign key (project_id, snapshot_id) references public.snapshots (project_id, id) on delete cascade
);

-- Findings carry location and type only. There is deliberately no column that could hold a value.
create table public.secret_findings (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null,
  snapshot_id uuid not null,
  file_path text not null check (length(file_path) between 1 and 1024),
  finding_type text not null check (finding_type ~ '^[a-z0-9_]{2,40}$'),
  start_line int check (start_line >= 1),
  end_line int check (end_line >= 1),
  foreign key (project_id, snapshot_id) references public.snapshots (project_id, id) on delete cascade
);
create index secret_findings_snapshot on public.secret_findings (snapshot_id);

create table public.job_checkpoints (
  job_id uuid not null references public.jobs(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  stage text not null check (stage in ('fetching', 'extracting', 'analyzing', 'persisting')),
  -- Counts and hashes only. Never file content, paths or secrets.
  artifact jsonb not null default '{}'::jsonb check (octet_length(artifact::text) <= 8192),
  completed_at timestamptz not null default now(),
  primary key (job_id, stage)
);

create table public.job_events (
  id bigint generated always as identity primary key,
  job_id uuid not null references public.jobs(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  attempt int not null,
  stage text,
  event text not null check (event ~ '^[a-z0-9_]{2,40}$'),
  code text check (code ~ '^[a-z0-9_]{3,48}$'),
  counts jsonb not null default '{}'::jsonb check (octet_length(counts::text) <= 4096),
  at timestamptz not null default now()
);
-- Append-only: no role holds UPDATE or DELETE, and this trigger blocks UPDATE even for the owner.
create function public._job_events_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'job_events is append-only' using errcode = '55000';
end $$;
create trigger job_events_no_update before update on public.job_events
  for each row execute function public._job_events_append_only();

alter table public.repository_sources owner to sd_definer;
alter table public.snapshots owner to sd_definer;
alter table public.files owner to sd_definer;
alter table public.secret_findings owner to sd_definer;
alter table public.job_checkpoints owner to sd_definer;
alter table public.job_events owner to sd_definer;
alter function public._job_events_append_only() owner to sd_definer;
revoke execute on function public._job_events_append_only() from public;

revoke all on all tables in schema public from public;

alter table public.repository_sources enable row level security;
alter table public.snapshots enable row level security;
alter table public.files enable row level security;
alter table public.secret_findings enable row level security;
alter table public.job_checkpoints enable row level security;
alter table public.job_events enable row level security;
alter table public.repository_sources force row level security;
alter table public.snapshots force row level security;
alter table public.files force row level security;
alter table public.secret_findings force row level security;
alter table public.job_checkpoints force row level security;
alter table public.job_events force row level security;

-- ---------------------------------------------------------------------------
-- End users (RLS by membership)
-- ---------------------------------------------------------------------------
-- Column-level grant: lease_hash, claimed_by, lease_expires_at and stage_failures are not readable by users.
grant select (id, project_id, source_id, status, stage, last_completed_stage, attempt, cancel_requested,
              reason_code, failed_stage, heartbeat_at, created_at, finished_at)
  on public.jobs to authenticated;
grant insert (id, project_id, source_id) on public.jobs to authenticated;
grant update (cancel_requested) on public.jobs to authenticated;
grant select, insert on public.repository_sources to authenticated;
grant select on public.snapshots, public.files, public.secret_findings, public.job_events to authenticated;

create policy members_read_jobs on public.jobs for select to authenticated
  using (exists (select 1 from public.project_members m where m.project_id = jobs.project_id and m.user_id = auth.uid()));
create policy members_enqueue_jobs on public.jobs for insert to authenticated
  with check (status = 'queued' and exists (select 1 from public.project_members m
    where m.project_id = jobs.project_id and m.user_id = auth.uid() and m.role in ('owner', 'member')));
create policy members_cancel_jobs on public.jobs for update to authenticated
  using (exists (select 1 from public.project_members m
    where m.project_id = jobs.project_id and m.user_id = auth.uid() and m.role in ('owner', 'member')))
  with check (cancel_requested = true);

create policy members_read_sources on public.repository_sources for select to authenticated
  using (exists (select 1 from public.project_members m where m.project_id = repository_sources.project_id and m.user_id = auth.uid()));
create policy owners_add_sources on public.repository_sources for insert to authenticated
  with check (exists (select 1 from public.project_members m
    where m.project_id = repository_sources.project_id and m.user_id = auth.uid() and m.role = 'owner'));

-- Snapshots and their rows become visible to members only when the snapshot is complete.
create policy members_read_snapshots on public.snapshots for select to authenticated
  using (status = 'complete' and exists (select 1 from public.project_members m
    where m.project_id = snapshots.project_id and m.user_id = auth.uid()));
create policy members_read_files on public.files for select to authenticated
  using (exists (select 1 from public.snapshots s join public.project_members m on m.project_id = s.project_id
    where s.id = files.snapshot_id and s.status = 'complete' and m.user_id = auth.uid()));
create policy members_read_findings on public.secret_findings for select to authenticated
  using (exists (select 1 from public.snapshots s join public.project_members m on m.project_id = s.project_id
    where s.id = secret_findings.snapshot_id and s.status = 'complete' and m.user_id = auth.uid()));
create policy members_read_events on public.job_events for select to authenticated
  using (exists (select 1 from public.project_members m where m.project_id = job_events.project_id and m.user_id = auth.uid()));

-- ---------------------------------------------------------------------------
-- Definer role (L5): every row is pinned to the job's project, set from the job row by the functions
-- ---------------------------------------------------------------------------
grant select on public.projects to sd_definer;
create policy definer_job_project on public.projects for select to sd_definer
  using (id = nullif(current_setting('app.job_project_id', true), '')::uuid);

grant select on public.repository_sources to sd_definer;
create policy definer_job_project_sources on public.repository_sources for select to sd_definer
  using (project_id = nullif(current_setting('app.job_project_id', true), '')::uuid);

grant select, insert, update on public.snapshots to sd_definer;
create policy definer_snapshots_select on public.snapshots for select to sd_definer
  using (project_id = nullif(current_setting('app.job_project_id', true), '')::uuid);
create policy definer_snapshots_insert on public.snapshots for insert to sd_definer
  with check (project_id = nullif(current_setting('app.job_project_id', true), '')::uuid
              and job_id = nullif(current_setting('app.job_id', true), '')::uuid and status = 'building');
-- A snapshot can be updated only while building. Once complete it is immutable, for every role.
create policy definer_snapshots_update on public.snapshots for update to sd_definer
  using (project_id = nullif(current_setting('app.job_project_id', true), '')::uuid and status = 'building')
  with check (project_id = nullif(current_setting('app.job_project_id', true), '')::uuid);

grant select, insert, delete on public.files to sd_definer;
grant select, insert, delete on public.secret_findings to sd_definer;
create policy definer_files_select on public.files for select to sd_definer
  using (project_id = nullif(current_setting('app.job_project_id', true), '')::uuid);
create policy definer_files_insert on public.files for insert to sd_definer
  with check (project_id = nullif(current_setting('app.job_project_id', true), '')::uuid
    and exists (select 1 from public.snapshots s where s.id = files.snapshot_id and s.status = 'building'));
create policy definer_files_delete on public.files for delete to sd_definer
  using (project_id = nullif(current_setting('app.job_project_id', true), '')::uuid
    and exists (select 1 from public.snapshots s where s.id = files.snapshot_id and s.status = 'building'));
create policy definer_findings_select on public.secret_findings for select to sd_definer
  using (project_id = nullif(current_setting('app.job_project_id', true), '')::uuid);
create policy definer_findings_insert on public.secret_findings for insert to sd_definer
  with check (project_id = nullif(current_setting('app.job_project_id', true), '')::uuid
    and exists (select 1 from public.snapshots s where s.id = secret_findings.snapshot_id and s.status = 'building'));
create policy definer_findings_delete on public.secret_findings for delete to sd_definer
  using (project_id = nullif(current_setting('app.job_project_id', true), '')::uuid
    and exists (select 1 from public.snapshots s where s.id = secret_findings.snapshot_id and s.status = 'building'));

grant select, insert, update on public.job_checkpoints to sd_definer;
create policy definer_checkpoints on public.job_checkpoints for all to sd_definer
  using (job_id = nullif(current_setting('app.job_id', true), '')::uuid
         and project_id = nullif(current_setting('app.job_project_id', true), '')::uuid)
  with check (job_id = nullif(current_setting('app.job_id', true), '')::uuid
              and project_id = nullif(current_setting('app.job_project_id', true), '')::uuid);

grant select, insert on public.job_events to sd_definer;
create policy definer_events_select on public.job_events for select to sd_definer
  using (job_id = nullif(current_setting('app.job_id', true), '')::uuid);
create policy definer_events_insert on public.job_events for insert to sd_definer
  with check (job_id = nullif(current_setting('app.job_id', true), '')::uuid
              and project_id = nullif(current_setting('app.job_project_id', true), '')::uuid);

-- ---------------------------------------------------------------------------
-- Internal helpers (executable by nobody except the definer)
-- ---------------------------------------------------------------------------
create function public._stage_idx(p_stage text) returns int
language sql immutable set search_path = pg_temp as $$
  select case p_stage when 'fetching' then 1 when 'extracting' then 2 when 'analyzing' then 3 when 'persisting' then 4 end
$$;

create function public._stage_name(p_idx int) returns text
language sql immutable set search_path = pg_temp as $$
  select case p_idx when 1 then 'fetching' when 2 then 'extracting' when 3 then 'analyzing' when 4 then 'persisting' end
$$;

create function public._event(p_job public.jobs, p_stage text, p_event text, p_code text, p_counts jsonb)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.job_events (job_id, project_id, attempt, stage, event, code, counts)
  values (p_job.id, p_job.project_id, p_job.attempt, p_stage, p_event, p_code, coalesce(p_counts, '{}'::jsonb));
end $$;

-- Verifies the lease, pins the transaction to the job's project and returns the locked job row.
create function public._lease_job(p_job_id uuid, p_lease text)
returns public.jobs
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_project uuid;
  v_job public.jobs%rowtype;
begin
  v_project := public._assert_lease(p_job_id, p_lease);
  perform set_config('app.job_project_id', v_project::text, true);
  select * into v_job from public.jobs where id = p_job_id for update;
  return v_job;
end $$;

-- Paths are validated again here with the same rules as the extractor (defence in depth).
-- (A NUL cannot occur in PostgreSQL text, and chr(0) itself raises, so there is no NUL test here.)
create function public._valid_path(p text) returns boolean
language sql immutable set search_path = pg_temp as $$
  select p is not null
     and length(p) between 1 and 1024
     and p !~ '^/' and p !~ '\\'
     and p !~ '(^|/)\.\.?(/|$)' and p !~ '//' and p !~ '[\x01-\x1f\x7f]'
$$;

alter function public._stage_idx(text) owner to sd_definer;
alter function public._stage_name(int) owner to sd_definer;
alter function public._event(public.jobs, text, text, text, jsonb) owner to sd_definer;
alter function public._lease_job(uuid, text) owner to sd_definer;
alter function public._valid_path(text) owner to sd_definer;
revoke execute on function public._stage_idx(text) from public;
revoke execute on function public._stage_name(int) from public;
revoke execute on function public._event(public.jobs, text, text, text, jsonb) from public;
revoke execute on function public._lease_job(uuid, text) from public;
revoke execute on function public._valid_path(text) from public;

-- ---------------------------------------------------------------------------
-- Single claim path. Replaces the 0001 function with the same signature (ACL and owner are preserved).
-- Returns the lease token, or NULL when the job ended during this call (cancelled or poisoned).
-- Raises 'job_terminal' or 'lease_held' (both SQLSTATE 55000) so callers can tell the cases apart.
-- ---------------------------------------------------------------------------
create or replace function public.worker_claim_job(p_job_id uuid, p_worker text, p_lease_seconds int default 900)
returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_job public.jobs%rowtype;
  v_token text;
  v_failures jsonb;
  v_key text;
begin
  perform set_config('app.job_id', p_job_id::text, true);
  select * into v_job from public.jobs where id = p_job_id for update;
  if not found then
    raise exception 'job not found' using errcode = 'P0002';
  end if;
  if v_job.status in ('ready', 'failed', 'cancelled', 'poison') then
    raise exception 'job_terminal: job is not claimable' using errcode = '55000';
  end if;
  if v_job.status = 'claimed' and v_job.lease_expires_at >= now() then
    raise exception 'lease_held: job is not claimable' using errcode = '55000';
  end if;
  perform set_config('app.job_project_id', v_job.project_id::text, true);

  -- A job whose lease expired while a stage was running counts as a failure of that stage.
  v_failures := v_job.stage_failures;
  if v_job.status = 'claimed' then
    v_key := coalesce(v_job.stage, 'none');
    v_failures := jsonb_set(v_failures, array[v_key], to_jsonb(coalesce((v_failures ->> v_key)::int, 0) + 1));
    update public.jobs set stage_failures = v_failures where id = p_job_id;
    perform public._event(v_job, v_job.stage, 'lease_expired', 'lease_expired', null);
  end if;

  if v_job.cancel_requested then
    update public.jobs set status = 'cancelled', reason_code = 'cancelled', lease_hash = null, lease_expires_at = null,
           finished_at = now() where id = p_job_id;
    perform public._event(v_job, v_job.stage, 'cancelled', 'cancelled', null);
    return null;
  end if;
  if coalesce((v_failures ->> coalesce(v_job.stage, 'none'))::int, 0) >= 2 or v_job.attempt >= 5 then
    update public.jobs set status = 'poison', reason_code = case when v_job.attempt >= 5 then 'max_attempts' else 'repeated_stage_failure' end,
           failed_stage = v_job.stage, lease_hash = null, lease_expires_at = null, finished_at = now() where id = p_job_id;
    update public.snapshots set status = 'failed' where job_id = p_job_id and status = 'building';
    perform public._event(v_job, v_job.stage, 'poisoned', 'repeated_stage_failure', null);
    return null;
  end if;

  v_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  update public.jobs
     set status = 'claimed', claimed_by = p_worker, attempt = attempt + 1, heartbeat_at = now(),
         lease_hash = encode(sha256(convert_to(v_token, 'utf8')), 'hex'),
         lease_expires_at = now() + make_interval(secs => p_lease_seconds)
   where id = p_job_id;
  select * into v_job from public.jobs where id = p_job_id;
  perform public._event(v_job, v_job.stage, 'claimed', null, null);
  return v_token;
end $$;

-- Source-bound jobs finish only through worker_finish_job (snapshot counts verified). The 0001 spike path
-- (jobs with no source) is unchanged.
create or replace function public.worker_complete_job(p_job_id uuid, p_lease text)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_job public.jobs%rowtype;
begin
  perform public._assert_lease(p_job_id, p_lease);
  select * into v_job from public.jobs where id = p_job_id;
  if v_job.source_id is not null then
    raise exception 'ingestion jobs must finish through worker_finish_job' using errcode = '55000';
  end if;
  update public.jobs set status = 'ready', lease_hash = null, lease_expires_at = null where id = p_job_id;
end $$;

-- ---------------------------------------------------------------------------
-- Worker functions
-- ---------------------------------------------------------------------------
create function public.worker_get_job_context(p_job_id uuid, p_lease text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_job public.jobs%rowtype;
  v_src public.repository_sources%rowtype;
  v_done int;
begin
  v_job := public._lease_job(p_job_id, p_lease);
  if v_job.source_id is null then
    raise exception 'job has no repository source' using errcode = '55000';
  end if;
  select * into v_src from public.repository_sources where id = v_job.source_id;
  v_done := coalesce(public._stage_idx(v_job.last_completed_stage), 0);
  return jsonb_build_object(
    'projectId', v_job.project_id, 'repoId', v_src.repo_id, 'owner', v_src.owner, 'repo', v_src.repo,
    'sha', v_src.pinned_sha, 'attempt', v_job.attempt, 'stage', v_job.stage,
    'lastCompletedStage', v_job.last_completed_stage,
    'completedStages', coalesce((select jsonb_agg(public._stage_name(i) order by i) from generate_series(1, v_done) i), '[]'::jsonb),
    'cancelRequested', v_job.cancel_requested);
end $$;

create function public.worker_heartbeat(p_job_id uuid, p_lease text, p_extend_seconds int default 900)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_job public.jobs%rowtype;
begin
  v_job := public._lease_job(p_job_id, p_lease);
  update public.jobs set heartbeat_at = now(),
         lease_expires_at = now() + make_interval(secs => greatest(1, least(coalesce(p_extend_seconds, 900), 3600)))
   where id = p_job_id;
  return jsonb_build_object('cancelRequested', v_job.cancel_requested);
end $$;

create function public.worker_begin_stage(p_job_id uuid, p_lease text, p_stage text)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_job public.jobs%rowtype;
  v_new int;
  v_done int;
begin
  v_new := public._stage_idx(p_stage);
  if v_new is null then
    raise exception 'unknown stage' using errcode = '22023';
  end if;
  v_job := public._lease_job(p_job_id, p_lease);
  if v_job.cancel_requested then
    raise exception 'cancel_requested: job was cancelled' using errcode = '55000';
  end if;
  v_done := coalesce(public._stage_idx(v_job.last_completed_stage), 0);
  if v_new > v_done + 1 then
    raise exception 'illegal stage transition: % after %', p_stage, coalesce(v_job.last_completed_stage, 'queued') using errcode = '55000';
  end if;
  update public.jobs
     set stage = p_stage, last_completed_stage = public._stage_name(v_new - 1), heartbeat_at = now()
   where id = p_job_id;
  perform public._event(v_job, p_stage, 'stage_started', null, null);
end $$;

create function public.worker_complete_stage(p_job_id uuid, p_lease text, p_stage text, p_artifact jsonb default '{}'::jsonb)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_job public.jobs%rowtype;
begin
  v_job := public._lease_job(p_job_id, p_lease);
  if p_stage = 'persisting' then
    raise exception 'persisting is completed by worker_finish_job' using errcode = '55000';
  end if;
  if public._stage_idx(p_stage) is null then
    raise exception 'unknown stage' using errcode = '22023';
  end if;
  if v_job.stage is distinct from p_stage then
    raise exception 'stage % is not the running stage', p_stage using errcode = '55000';
  end if;
  if jsonb_typeof(p_artifact) is distinct from 'object' or octet_length(p_artifact::text) > 8192 then
    raise exception 'artifact must be a small object' using errcode = '22023';
  end if;
  insert into public.job_checkpoints (job_id, project_id, stage, artifact)
  values (p_job_id, v_job.project_id, p_stage, p_artifact)
  on conflict (job_id, stage) do update set artifact = excluded.artifact, completed_at = now();
  update public.jobs set last_completed_stage = p_stage where id = p_job_id;
  perform public._event(v_job, p_stage, 'stage_completed', null, p_artifact);
end $$;

create function public.worker_open_snapshot(p_job_id uuid, p_lease text, p_extractor_version text, p_analyzer_version text)
returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_job public.jobs%rowtype;
  v_src public.repository_sources%rowtype;
  v_snap public.snapshots%rowtype;
begin
  v_job := public._lease_job(p_job_id, p_lease);
  if v_job.stage is distinct from 'persisting' then
    raise exception 'snapshot can only be opened in the persisting stage' using errcode = '55000';
  end if;
  select * into v_snap from public.snapshots where job_id = p_job_id;
  if found then
    if v_snap.status <> 'building' then
      raise exception 'snapshot is immutable' using errcode = '55000';
    end if;
    -- Retry of the persisting stage: start from an empty snapshot so stale rows cannot survive.
    delete from public.files where snapshot_id = v_snap.id;
    delete from public.secret_findings where snapshot_id = v_snap.id;
    update public.snapshots set extractor_version = p_extractor_version, analyzer_version = p_analyzer_version where id = v_snap.id;
    return v_snap.id;
  end if;
  select * into v_src from public.repository_sources where id = v_job.source_id;
  insert into public.snapshots (project_id, source_id, job_id, commit_sha, extractor_version, analyzer_version)
  values (v_job.project_id, v_job.source_id, p_job_id, v_src.pinned_sha, p_extractor_version, p_analyzer_version)
  returning id into v_snap.id;
  return v_snap.id;
end $$;

create function public.worker_record_files(p_job_id uuid, p_lease text, p_batch jsonb)
returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_job public.jobs%rowtype;
  v_snap uuid;
  v_elem jsonb;
  v_bad text;
  v_count int := 0;
  v_total int;
begin
  if jsonb_typeof(p_batch) is distinct from 'array' then
    raise exception 'batch must be an array' using errcode = '22023';
  end if;
  if jsonb_array_length(p_batch) > 5000 then
    raise exception 'batch too large' using errcode = '54000';
  end if;
  v_job := public._lease_job(p_job_id, p_lease);
  select id into v_snap from public.snapshots where job_id = p_job_id and status = 'building';
  if v_snap is null or v_job.stage is distinct from 'persisting' then
    raise exception 'no building snapshot' using errcode = '55000';
  end if;
  for v_elem in select * from jsonb_array_elements(p_batch) loop
    select k into v_bad from jsonb_object_keys(v_elem) k
     where k <> all (array['path', 'sha256', 'sizeBytes', 'language', 'redacted']) limit 1;
    if v_bad is not null then
      raise exception 'unexpected key % in file record', v_bad using errcode = '42501';
    end if;
    if not public._valid_path(v_elem ->> 'path') then
      raise exception 'invalid path' using errcode = '22023';
    end if;
    insert into public.files (project_id, snapshot_id, path, sha256, size_bytes, language, redacted)
    values (v_job.project_id, v_snap, v_elem ->> 'path', v_elem ->> 'sha256', (v_elem ->> 'sizeBytes')::bigint,
            v_elem ->> 'language', coalesce((v_elem ->> 'redacted')::boolean, false))
    on conflict (snapshot_id, path) do nothing;
    v_count := v_count + 1;
  end loop;
  select count(*) into v_total from public.files where snapshot_id = v_snap;
  if v_total > 200000 then
    raise exception 'too many files in snapshot' using errcode = '54000';
  end if;
  return v_count;
end $$;

create function public.worker_record_findings(p_job_id uuid, p_lease text, p_batch jsonb)
returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_job public.jobs%rowtype;
  v_snap uuid;
  v_elem jsonb;
  v_bad text;
  v_count int := 0;
begin
  if jsonb_typeof(p_batch) is distinct from 'array' then
    raise exception 'batch must be an array' using errcode = '22023';
  end if;
  if jsonb_array_length(p_batch) > 5000 then
    raise exception 'batch too large' using errcode = '54000';
  end if;
  v_job := public._lease_job(p_job_id, p_lease);
  select id into v_snap from public.snapshots where job_id = p_job_id and status = 'building';
  if v_snap is null or v_job.stage is distinct from 'persisting' then
    raise exception 'no building snapshot' using errcode = '55000';
  end if;
  for v_elem in select * from jsonb_array_elements(p_batch) loop
    -- Only location and type. Any other key (a value, a snippet, a match) is refused outright.
    select k into v_bad from jsonb_object_keys(v_elem) k
     where k <> all (array['file', 'type', 'startLine', 'endLine']) limit 1;
    if v_bad is not null then
      raise exception 'unexpected key % in finding', v_bad using errcode = '42501';
    end if;
    if not public._valid_path(v_elem ->> 'file') then
      raise exception 'invalid path' using errcode = '22023';
    end if;
    insert into public.secret_findings (project_id, snapshot_id, file_path, finding_type, start_line, end_line)
    values (v_job.project_id, v_snap, v_elem ->> 'file', v_elem ->> 'type',
            (v_elem ->> 'startLine')::int, (v_elem ->> 'endLine')::int);
    v_count := v_count + 1;
  end loop;
  return v_count;
end $$;

create function public.worker_finish_job(p_job_id uuid, p_lease text, p_expect_files int, p_expect_findings int)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_job public.jobs%rowtype;
  v_snap public.snapshots%rowtype;
  v_files int;
  v_findings int;
begin
  v_job := public._lease_job(p_job_id, p_lease);
  if v_job.stage is distinct from 'persisting' or v_job.last_completed_stage is distinct from 'analyzing' then
    raise exception 'job is not ready to finish' using errcode = '55000';
  end if;
  select * into v_snap from public.snapshots where job_id = p_job_id and status = 'building';
  if not found then
    raise exception 'no building snapshot' using errcode = '55000';
  end if;
  -- Counts come from the rows, and must match what the worker believes it wrote. A lost batch is an error.
  select count(*) into v_files from public.files where snapshot_id = v_snap.id;
  select count(*) into v_findings from public.secret_findings where snapshot_id = v_snap.id;
  if v_files <> p_expect_files or v_findings <> p_expect_findings then
    raise exception 'snapshot row counts do not match (files %/%, findings %/%)', v_files, p_expect_files, v_findings, p_expect_findings
      using errcode = '55000';
  end if;
  update public.snapshots set status = 'complete', file_count = v_files, finding_count = v_findings, completed_at = now()
   where id = v_snap.id;
  update public.jobs set status = 'ready', last_completed_stage = 'persisting', lease_hash = null, lease_expires_at = null,
         reason_code = null, finished_at = now() where id = p_job_id;
  perform public._event(v_job, 'persisting', 'complete', null, jsonb_build_object('files', v_files, 'findings', v_findings));
end $$;

-- Records a failure. Retryable failures go back to queued, except that the same stage failing twice is poison.
create function public.worker_fail_job(p_job_id uuid, p_lease text, p_stage text, p_code text, p_retryable boolean)
returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_job public.jobs%rowtype;
  v_key text;
  v_failures jsonb;
  v_n int;
  v_status text;
  v_reason text := p_code;
begin
  if p_code is null or p_code !~ '^[a-z0-9_]{3,48}$' then
    raise exception 'invalid reason code' using errcode = '22023';
  end if;
  v_job := public._lease_job(p_job_id, p_lease);
  v_key := coalesce(p_stage, v_job.stage, 'none');
  v_failures := v_job.stage_failures;
  v_n := coalesce((v_failures ->> v_key)::int, 0) + 1;
  v_failures := jsonb_set(v_failures, array[v_key], to_jsonb(v_n));
  if not coalesce(p_retryable, false) then
    v_status := 'failed';
  elsif v_n >= 2 then
    v_status := 'poison';
    v_reason := 'repeated_stage_failure';
  else
    v_status := 'queued';
  end if;
  update public.jobs
     set status = v_status, reason_code = v_reason, failed_stage = v_key, stage_failures = v_failures,
         lease_hash = null, lease_expires_at = null,
         finished_at = case when v_status = 'queued' then null else now() end
   where id = p_job_id;
  if v_status <> 'queued' then
    update public.snapshots set status = 'failed' where job_id = p_job_id and status = 'building';
  end if;
  perform public._event(v_job, v_key, case v_status when 'queued' then 'retry_scheduled' else 'failed' end, p_code,
                        jsonb_build_object('failures', v_n));
  return v_status;
end $$;

create function public.worker_ack_cancel(p_job_id uuid, p_lease text)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_job public.jobs%rowtype;
begin
  v_job := public._lease_job(p_job_id, p_lease);
  if not v_job.cancel_requested then
    raise exception 'cancel was not requested' using errcode = '55000';
  end if;
  update public.jobs set status = 'cancelled', reason_code = 'cancelled', lease_hash = null, lease_expires_at = null,
         finished_at = now() where id = p_job_id;
  update public.snapshots set status = 'failed' where job_id = p_job_id and status = 'building';
  perform public._event(v_job, v_job.stage, 'cancelled', 'cancelled', null);
end $$;

-- ---------------------------------------------------------------------------
-- End-user functions. SECURITY INVOKER: they run as the user, so RLS decides everything.
-- ---------------------------------------------------------------------------
create function public.create_ingestion_job(p_source_id uuid)
returns jsonb
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  v_project uuid;
  v_id uuid;
begin
  select project_id into v_project from public.repository_sources where id = p_source_id;
  if not found then
    raise exception 'source not found' using errcode = '42501';
  end if;
  -- Already ingested at this pinned sha: snapshots are immutable, so there is nothing to redo.
  select id into v_id from public.jobs where source_id = p_source_id and status = 'ready' order by created_at desc limit 1;
  if v_id is not null then
    return jsonb_build_object('jobId', v_id, 'projectId', v_project, 'state', 'complete');
  end if;
  insert into public.jobs (project_id, source_id) values (v_project, p_source_id)
  on conflict (source_id) where status in ('queued', 'claimed') do nothing
  returning id into v_id;
  if v_id is not null then
    return jsonb_build_object('jobId', v_id, 'projectId', v_project, 'state', 'created');
  end if;
  select id into v_id from public.jobs where source_id = p_source_id and status in ('queued', 'claimed');
  return jsonb_build_object('jobId', v_id, 'projectId', v_project, 'state', 'active');
end $$;

create function public.request_cancel_job(p_job_id uuid)
returns boolean
language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  update public.jobs set cancel_requested = true where id = p_job_id and status in ('queued', 'claimed');
  return found;
end $$;

-- ---------------------------------------------------------------------------
-- Ownership and ACL. Every function is revoked from PUBLIC explicitly, then granted to exactly one audience.
-- ---------------------------------------------------------------------------
alter function public.worker_get_job_context(uuid, text) owner to sd_definer;
alter function public.worker_heartbeat(uuid, text, int) owner to sd_definer;
alter function public.worker_begin_stage(uuid, text, text) owner to sd_definer;
alter function public.worker_complete_stage(uuid, text, text, jsonb) owner to sd_definer;
alter function public.worker_open_snapshot(uuid, text, text, text) owner to sd_definer;
alter function public.worker_record_files(uuid, text, jsonb) owner to sd_definer;
alter function public.worker_record_findings(uuid, text, jsonb) owner to sd_definer;
alter function public.worker_finish_job(uuid, text, int, int) owner to sd_definer;
alter function public.worker_fail_job(uuid, text, text, text, boolean) owner to sd_definer;
alter function public.worker_ack_cancel(uuid, text) owner to sd_definer;
alter function public.create_ingestion_job(uuid) owner to sd_definer;
alter function public.request_cancel_job(uuid) owner to sd_definer;

revoke execute on function public.worker_get_job_context(uuid, text) from public;
revoke execute on function public.worker_heartbeat(uuid, text, int) from public;
revoke execute on function public.worker_begin_stage(uuid, text, text) from public;
revoke execute on function public.worker_complete_stage(uuid, text, text, jsonb) from public;
revoke execute on function public.worker_open_snapshot(uuid, text, text, text) from public;
revoke execute on function public.worker_record_files(uuid, text, jsonb) from public;
revoke execute on function public.worker_record_findings(uuid, text, jsonb) from public;
revoke execute on function public.worker_finish_job(uuid, text, int, int) from public;
revoke execute on function public.worker_fail_job(uuid, text, text, text, boolean) from public;
revoke execute on function public.worker_ack_cancel(uuid, text) from public;
revoke execute on function public.create_ingestion_job(uuid) from public;
revoke execute on function public.request_cancel_job(uuid) from public;

grant execute on function public.worker_get_job_context(uuid, text) to sd_worker;
grant execute on function public.worker_heartbeat(uuid, text, int) to sd_worker;
grant execute on function public.worker_begin_stage(uuid, text, text) to sd_worker;
grant execute on function public.worker_complete_stage(uuid, text, text, jsonb) to sd_worker;
grant execute on function public.worker_open_snapshot(uuid, text, text, text) to sd_worker;
grant execute on function public.worker_record_files(uuid, text, jsonb) to sd_worker;
grant execute on function public.worker_record_findings(uuid, text, jsonb) to sd_worker;
grant execute on function public.worker_finish_job(uuid, text, int, int) to sd_worker;
grant execute on function public.worker_fail_job(uuid, text, text, text, boolean) to sd_worker;
grant execute on function public.worker_ack_cancel(uuid, text) to sd_worker;
grant execute on function public.create_ingestion_job(uuid) to authenticated;
grant execute on function public.request_cancel_job(uuid) to authenticated;
