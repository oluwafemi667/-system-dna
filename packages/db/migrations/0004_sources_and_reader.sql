-- 0004: redacted source storage and a restricted read-only role for the web app.
-- Additive. Source text is the extractor's OUTPUT (already redacted, files that matched a credential rule are excluded
-- or quarantined), stored per snapshot so the workbench can show code and so answers can quote evidence.

alter table public.projects add column public_demo boolean not null default false;
comment on column public.projects.public_demo is 'Only an operator (superuser) sets this. Only public repositories may be flagged. The web reader role sees nothing else.';

create table public.file_sources (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null,
  snapshot_id uuid not null,
  path text not null check (length(path) between 1 and 1024),
  content text not null check (length(content) <= 262144),
  line_count int not null check (line_count >= 0),
  unique (snapshot_id, path),
  foreign key (project_id, snapshot_id) references public.snapshots (project_id, id) on delete cascade,
  foreign key (snapshot_id, path) references public.files (snapshot_id, path) on delete cascade
);
alter table public.file_sources owner to sd_definer;
alter table public.file_sources enable row level security;
alter table public.file_sources force row level security;
revoke all on public.file_sources from public;

-- the FK above needs a unique key on files (snapshot_id, path): it exists from 0002 (unique (snapshot_id, path)).

grant select on public.file_sources to authenticated;
create policy members_read_sources on public.file_sources for select to authenticated
  using (exists (select 1 from public.snapshots s join public.project_members m on m.project_id = s.project_id
    where s.id = file_sources.snapshot_id and s.status = 'complete' and m.user_id = auth.uid()));

grant select, insert, delete on public.file_sources to sd_definer;
create policy definer_sources_select on public.file_sources for select to sd_definer
  using (project_id = nullif(current_setting('app.job_project_id', true), '')::uuid);
create policy definer_sources_insert on public.file_sources for insert to sd_definer
  with check (project_id = nullif(current_setting('app.job_project_id', true), '')::uuid
    and exists (select 1 from public.snapshots s where s.id = file_sources.snapshot_id and s.status = 'building'));
create policy definer_sources_delete on public.file_sources for delete to sd_definer
  using (project_id = nullif(current_setting('app.job_project_id', true), '')::uuid
    and exists (select 1 from public.snapshots s where s.id = file_sources.snapshot_id and s.status = 'building'));

create function public.worker_record_sources(p_job_id uuid, p_lease text, p_batch jsonb)
returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_job public.jobs%rowtype;
  v_snap uuid;
  v_el jsonb;
  v_bad text;
  v_count int := 0;
  v_total bigint;
begin
  if jsonb_typeof(p_batch) is distinct from 'array' then
    raise exception 'batch must be an array' using errcode = '22023';
  end if;
  if jsonb_array_length(p_batch) > 200 then
    raise exception 'batch too large' using errcode = '54000';
  end if;
  v_job := public._lease_job(p_job_id, p_lease);
  select id into v_snap from public.snapshots where job_id = p_job_id and status = 'building';
  if v_snap is null or v_job.stage is distinct from 'persisting' then
    raise exception 'no building snapshot' using errcode = '55000';
  end if;
  for v_el in select * from jsonb_array_elements(p_batch) loop
    select k into v_bad from jsonb_object_keys(v_el) k where k <> all (array['path', 'content']) limit 1;
    if v_bad is not null then
      raise exception 'unexpected key % in source record', v_bad using errcode = '42501';
    end if;
    if not public._valid_path(v_el ->> 'path') then
      raise exception 'invalid path' using errcode = '22023';
    end if;
    insert into public.file_sources (project_id, snapshot_id, path, content, line_count)
    values (v_job.project_id, v_snap, v_el ->> 'path', v_el ->> 'content',
            case when (v_el ->> 'content') = '' then 0 else length(v_el ->> 'content') - length(replace(v_el ->> 'content', E'\n', '')) + 1 end);
    v_count := v_count + 1;
  end loop;
  select coalesce(sum(length(content)), 0) into v_total from public.file_sources where snapshot_id = v_snap;
  if v_total > 60000000 then
    raise exception 'too much source text in snapshot' using errcode = '54000';
  end if;
  return v_count;
end $$;

alter function public.worker_record_sources(uuid, text, jsonb) owner to sd_definer;
revoke execute on function public.worker_record_sources(uuid, text, jsonb) from public;
grant execute on function public.worker_record_sources(uuid, text, jsonb) to sd_worker;

-- A retried persisting stage must also clear stored sources. (Replaces the 0003 body, same signature and ACL.)
create or replace function public.worker_open_snapshot(p_job_id uuid, p_lease text, p_extractor_version text, p_analyzer_version text)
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
    delete from public.file_sources where snapshot_id = v_snap.id;
    delete from public.evidence where snapshot_id = v_snap.id;
    delete from public.graph_edges where snapshot_id = v_snap.id;
    delete from public.graph_nodes where snapshot_id = v_snap.id;
    delete from public.files where snapshot_id = v_snap.id;
    delete from public.secret_findings where snapshot_id = v_snap.id;
    update public.snapshots set extractor_version = p_extractor_version, analyzer_version = p_analyzer_version,
           graph_status = 'none', node_count = 0, edge_count = 0, analysis_partial = '[]'::jsonb, analysis_stats = '{}'::jsonb
     where id = v_snap.id;
    return v_snap.id;
  end if;
  select * into v_src from public.repository_sources where id = v_job.source_id;
  insert into public.snapshots (project_id, source_id, job_id, commit_sha, extractor_version, analyzer_version)
  values (v_job.project_id, v_job.source_id, p_job_id, v_src.pinned_sha, p_extractor_version, p_analyzer_version)
  returning id into v_snap.id;
  return v_snap.id;
end $$;

-- ---------------------------------------------------------------------------
-- Web reader role: read-only, and only for projects an operator flagged public_demo, only complete snapshots.
-- Nothing is visible by default. It cannot read job state, leases, findings text (there is none), or any other project.
-- ---------------------------------------------------------------------------
create role sd_web_reader login nobypassrls nocreatedb nocreaterole noinherit;

grant usage on schema public to sd_web_reader;
grant select (id, name, repo_id, public_demo) on public.projects to sd_web_reader;
grant select (id, project_id, owner, repo, pinned_sha) on public.repository_sources to sd_web_reader;
grant select on public.snapshots, public.files, public.graph_nodes, public.graph_edges, public.evidence, public.file_sources to sd_web_reader;
grant select (id, project_id, snapshot_id, file_path, finding_type, start_line, end_line) on public.secret_findings to sd_web_reader;

create policy reader_projects on public.projects for select to sd_web_reader using (public_demo);
create policy reader_sources on public.repository_sources for select to sd_web_reader using (exists (select 1 from public.projects pp where pp.id = project_id and pp.public_demo));
create policy reader_snapshots on public.snapshots for select to sd_web_reader
  using (status = 'complete' and exists (select 1 from public.projects pp where pp.id = project_id and pp.public_demo));
create policy reader_files on public.files for select to sd_web_reader
  using (exists (select 1 from public.projects pp where pp.id = project_id and pp.public_demo) and exists (select 1 from public.snapshots s where s.id = files.snapshot_id and s.status = 'complete'));
create policy reader_graph_nodes on public.graph_nodes for select to sd_web_reader
  using (exists (select 1 from public.projects pp where pp.id = project_id and pp.public_demo) and exists (select 1 from public.snapshots s where s.id = graph_nodes.snapshot_id and s.status = 'complete'));
create policy reader_graph_edges on public.graph_edges for select to sd_web_reader
  using (exists (select 1 from public.projects pp where pp.id = project_id and pp.public_demo) and exists (select 1 from public.snapshots s where s.id = graph_edges.snapshot_id and s.status = 'complete'));
create policy reader_evidence on public.evidence for select to sd_web_reader
  using (exists (select 1 from public.projects pp where pp.id = project_id and pp.public_demo) and exists (select 1 from public.snapshots s where s.id = evidence.snapshot_id and s.status = 'complete'));
create policy reader_file_sources on public.file_sources for select to sd_web_reader
  using (exists (select 1 from public.projects pp where pp.id = project_id and pp.public_demo) and exists (select 1 from public.snapshots s where s.id = file_sources.snapshot_id and s.status = 'complete'));
create policy reader_findings on public.secret_findings for select to sd_web_reader
  using (exists (select 1 from public.projects pp where pp.id = project_id and pp.public_demo) and exists (select 1 from public.snapshots s where s.id = secret_findings.snapshot_id and s.status = 'complete'));
