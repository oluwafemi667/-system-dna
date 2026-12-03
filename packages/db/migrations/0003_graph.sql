-- 0003: graph persistence (nodes, edges, evidence) per snapshot.
-- Same model as 0002: worker has NO table privileges and writes only through SECURITY DEFINER functions that verify
-- the lease and pin the project; FORCE RLS everywhere; rows are immutable once the snapshot is complete.
-- Additive: 0001 and 0002 are untouched except that two worker functions are replaced with the same signature.

alter table public.snapshots
  add column graph_status text not null default 'none' check (graph_status in ('none', 'complete', 'partial')),
  add column node_count int not null default 0,
  add column edge_count int not null default 0,
  add column analysis_partial jsonb not null default '[]'::jsonb check (jsonb_typeof(analysis_partial) = 'array' and octet_length(analysis_partial::text) <= 4000),
  add column analysis_stats jsonb not null default '{}'::jsonb check (jsonb_typeof(analysis_stats) = 'object' and octet_length(analysis_stats::text) <= 2000);

create table public.graph_nodes (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null,
  snapshot_id uuid not null,
  node_id text not null check (length(node_id) between 1 and 1200),
  kind text not null check (kind in ('file', 'function', 'class', 'interface', 'type', 'variable', 'enum', 'method', 'route', 'external')),
  name text not null check (length(name) between 1 and 512),
  qualified_name text not null check (length(qualified_name) between 1 and 1024),
  file_path text check (length(file_path) between 1 and 1024),
  start_line int check (start_line >= 1),
  end_line int check (end_line >= 1),
  exported boolean,
  attrs jsonb not null default '{}'::jsonb check (jsonb_typeof(attrs) = 'object' and octet_length(attrs::text) <= 1000),
  unique (snapshot_id, node_id),
  check (kind = 'external' or file_path is not null),
  check (end_line is null or start_line is null or end_line >= start_line),
  foreign key (project_id, snapshot_id) references public.snapshots (project_id, id) on delete cascade
);
create index graph_nodes_file on public.graph_nodes (snapshot_id, file_path);
create index graph_nodes_kind on public.graph_nodes (snapshot_id, kind);

create table public.graph_edges (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null,
  snapshot_id uuid not null,
  edge_id text not null check (length(edge_id) between 1 and 128),
  src text not null check (length(src) between 1 and 1200),
  dst text check (dst is null or length(dst) between 1 and 1200),
  relation text not null check (relation in ('calls', 'imports', 'reads', 'writes', 'handles', 'extends', 'references')),
  resolution text not null check (resolution in ('resolved', 'inferred', 'unresolved')),
  reason text check (reason is null or length(reason) between 1 and 400),
  unique (snapshot_id, edge_id),
  -- spec 9: a resolved edge has a destination; an inferred or unresolved edge states why
  check (resolution <> 'resolved' or dst is not null),
  check (resolution = 'resolved' or reason is not null),
  foreign key (project_id, snapshot_id) references public.snapshots (project_id, id) on delete cascade
);
create index graph_edges_src on public.graph_edges (snapshot_id, src);
create index graph_edges_dst on public.graph_edges (snapshot_id, dst);

-- Evidence: where in the source a node or edge comes from. A hash and a line range, never source text.
create table public.evidence (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null,
  snapshot_id uuid not null,
  owner_kind text not null check (owner_kind in ('node', 'edge')),
  owner_id text not null check (length(owner_id) between 1 and 1200),
  file_path text not null check (length(file_path) between 1 and 1024),
  start_line int not null check (start_line >= 1),
  end_line int not null check (end_line >= start_line),
  snippet_hash text not null check (snippet_hash ~ '^[0-9a-f]{16,64}$'),
  analyzer text not null check (length(analyzer) between 1 and 64),
  analyzer_version text not null check (length(analyzer_version) between 1 and 64),
  rule text not null check (rule ~ '^[a-z0-9_-]{1,64}$'),
  foreign key (project_id, snapshot_id) references public.snapshots (project_id, id) on delete cascade
);
create index evidence_owner on public.evidence (snapshot_id, owner_kind, owner_id);

alter table public.graph_nodes owner to sd_definer;
alter table public.graph_edges owner to sd_definer;
alter table public.evidence owner to sd_definer;
alter table public.graph_nodes enable row level security;
alter table public.graph_edges enable row level security;
alter table public.evidence enable row level security;
alter table public.graph_nodes force row level security;
alter table public.graph_edges force row level security;
alter table public.evidence force row level security;
revoke all on public.graph_nodes, public.graph_edges, public.evidence from public;

grant select on public.graph_nodes, public.graph_edges, public.evidence to authenticated;
create policy members_read_graph_nodes on public.graph_nodes for select to authenticated
  using (exists (select 1 from public.snapshots s join public.project_members m on m.project_id = s.project_id
    where s.id = graph_nodes.snapshot_id and s.status = 'complete' and m.user_id = auth.uid()));
create policy members_read_graph_edges on public.graph_edges for select to authenticated
  using (exists (select 1 from public.snapshots s join public.project_members m on m.project_id = s.project_id
    where s.id = graph_edges.snapshot_id and s.status = 'complete' and m.user_id = auth.uid()));
create policy members_read_evidence on public.evidence for select to authenticated
  using (exists (select 1 from public.snapshots s join public.project_members m on m.project_id = s.project_id
    where s.id = evidence.snapshot_id and s.status = 'complete' and m.user_id = auth.uid()));

grant select, insert, delete on public.graph_nodes, public.graph_edges, public.evidence to sd_definer;
create policy definer_graph_nodes_select on public.graph_nodes for select to sd_definer
  using (project_id = nullif(current_setting('app.job_project_id', true), '')::uuid);
create policy definer_graph_nodes_insert on public.graph_nodes for insert to sd_definer
  with check (project_id = nullif(current_setting('app.job_project_id', true), '')::uuid
    and exists (select 1 from public.snapshots s where s.id = graph_nodes.snapshot_id and s.status = 'building'));
create policy definer_graph_nodes_delete on public.graph_nodes for delete to sd_definer
  using (project_id = nullif(current_setting('app.job_project_id', true), '')::uuid
    and exists (select 1 from public.snapshots s where s.id = graph_nodes.snapshot_id and s.status = 'building'));
create policy definer_graph_edges_select on public.graph_edges for select to sd_definer
  using (project_id = nullif(current_setting('app.job_project_id', true), '')::uuid);
create policy definer_graph_edges_insert on public.graph_edges for insert to sd_definer
  with check (project_id = nullif(current_setting('app.job_project_id', true), '')::uuid
    and exists (select 1 from public.snapshots s where s.id = graph_edges.snapshot_id and s.status = 'building'));
create policy definer_graph_edges_delete on public.graph_edges for delete to sd_definer
  using (project_id = nullif(current_setting('app.job_project_id', true), '')::uuid
    and exists (select 1 from public.snapshots s where s.id = graph_edges.snapshot_id and s.status = 'building'));
create policy definer_evidence_select on public.evidence for select to sd_definer
  using (project_id = nullif(current_setting('app.job_project_id', true), '')::uuid);
create policy definer_evidence_insert on public.evidence for insert to sd_definer
  with check (project_id = nullif(current_setting('app.job_project_id', true), '')::uuid
    and exists (select 1 from public.snapshots s where s.id = evidence.snapshot_id and s.status = 'building'));
create policy definer_evidence_delete on public.evidence for delete to sd_definer
  using (project_id = nullif(current_setting('app.job_project_id', true), '')::uuid
    and exists (select 1 from public.snapshots s where s.id = evidence.snapshot_id and s.status = 'building'));

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
-- attrs may hold only strings, numbers and booleans (never nested data, never arrays).
create function public._valid_attrs(p jsonb) returns boolean
language sql immutable set search_path = pg_temp as $$
  select p is null or (jsonb_typeof(p) = 'object' and not exists (
    select 1 from jsonb_each(p) e where jsonb_typeof(e.value) not in ('string', 'number', 'boolean')))
$$;

-- Inserts the evidence entries of one node or edge. At least one, at most p_max, every key allowlisted.
create function public._insert_evidence(p_project uuid, p_snapshot uuid, p_kind text, p_owner text, p_evidence jsonb, p_max int)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_ev jsonb;
  v_bad text;
begin
  if jsonb_typeof(p_evidence) is distinct from 'array' or jsonb_array_length(p_evidence) < 1 then
    raise exception '% % requires at least one evidence entry', p_kind, p_owner using errcode = '23514';
  end if;
  if jsonb_array_length(p_evidence) > p_max then
    raise exception 'too many evidence entries' using errcode = '54000';
  end if;
  for v_ev in select * from jsonb_array_elements(p_evidence) loop
    select k into v_bad from jsonb_object_keys(v_ev) k
     where k <> all (array['file', 'startLine', 'endLine', 'snippetHash', 'analyzer', 'analyzerVersion', 'rule']) limit 1;
    if v_bad is not null then
      raise exception 'unexpected key % in evidence', v_bad using errcode = '42501';
    end if;
    if not public._valid_path(v_ev ->> 'file') then
      raise exception 'invalid evidence path' using errcode = '22023';
    end if;
    insert into public.evidence (project_id, snapshot_id, owner_kind, owner_id, file_path, start_line, end_line, snippet_hash, analyzer, analyzer_version, rule)
    values (p_project, p_snapshot, p_kind, p_owner, v_ev ->> 'file', (v_ev ->> 'startLine')::int, (v_ev ->> 'endLine')::int,
            v_ev ->> 'snippetHash', v_ev ->> 'analyzer', v_ev ->> 'analyzerVersion', v_ev ->> 'rule');
  end loop;
end $$;

alter function public._valid_attrs(jsonb) owner to sd_definer;
alter function public._insert_evidence(uuid, uuid, text, text, jsonb, int) owner to sd_definer;
revoke execute on function public._valid_attrs(jsonb) from public;
revoke execute on function public._insert_evidence(uuid, uuid, text, text, jsonb, int) from public;

-- ---------------------------------------------------------------------------
-- Worker functions
-- ---------------------------------------------------------------------------
create function public.worker_record_nodes(p_job_id uuid, p_lease text, p_batch jsonb)
returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_job public.jobs%rowtype;
  v_snap uuid;
  v_n jsonb;
  v_bad text;
  v_count int := 0;
  v_total int;
begin
  if jsonb_typeof(p_batch) is distinct from 'array' then
    raise exception 'batch must be an array' using errcode = '22023';
  end if;
  if jsonb_array_length(p_batch) > 2000 then
    raise exception 'batch too large' using errcode = '54000';
  end if;
  v_job := public._lease_job(p_job_id, p_lease);
  select id into v_snap from public.snapshots where job_id = p_job_id and status = 'building';
  if v_snap is null or v_job.stage is distinct from 'persisting' then
    raise exception 'no building snapshot' using errcode = '55000';
  end if;
  for v_n in select * from jsonb_array_elements(p_batch) loop
    select k into v_bad from jsonb_object_keys(v_n) k
     where k <> all (array['id', 'kind', 'name', 'qualifiedName', 'file', 'startLine', 'endLine', 'exported', 'attrs', 'evidence']) limit 1;
    if v_bad is not null then
      raise exception 'unexpected key % in node', v_bad using errcode = '42501';
    end if;
    if v_n ->> 'file' is not null and not public._valid_path(v_n ->> 'file') then
      raise exception 'invalid node path' using errcode = '22023';
    end if;
    if not public._valid_attrs(v_n -> 'attrs') then
      raise exception 'invalid attrs' using errcode = '22023';
    end if;
    insert into public.graph_nodes (project_id, snapshot_id, node_id, kind, name, qualified_name, file_path, start_line, end_line, exported, attrs)
    values (v_job.project_id, v_snap, v_n ->> 'id', v_n ->> 'kind', v_n ->> 'name', v_n ->> 'qualifiedName', v_n ->> 'file',
            (v_n ->> 'startLine')::int, (v_n ->> 'endLine')::int, (v_n ->> 'exported')::boolean, coalesce(v_n -> 'attrs', '{}'::jsonb));
    perform public._insert_evidence(v_job.project_id, v_snap, 'node', v_n ->> 'id', v_n -> 'evidence', 5);
    v_count := v_count + 1;
  end loop;
  select count(*) into v_total from public.graph_nodes where snapshot_id = v_snap;
  if v_total > 600000 then
    raise exception 'too many nodes in snapshot' using errcode = '54000';
  end if;
  return v_count;
end $$;

create function public.worker_record_edges(p_job_id uuid, p_lease text, p_batch jsonb)
returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_job public.jobs%rowtype;
  v_snap uuid;
  v_e jsonb;
  v_bad text;
  v_count int := 0;
  v_total int;
begin
  if jsonb_typeof(p_batch) is distinct from 'array' then
    raise exception 'batch must be an array' using errcode = '22023';
  end if;
  if jsonb_array_length(p_batch) > 2000 then
    raise exception 'batch too large' using errcode = '54000';
  end if;
  v_job := public._lease_job(p_job_id, p_lease);
  select id into v_snap from public.snapshots where job_id = p_job_id and status = 'building';
  if v_snap is null or v_job.stage is distinct from 'persisting' then
    raise exception 'no building snapshot' using errcode = '55000';
  end if;
  for v_e in select * from jsonb_array_elements(p_batch) loop
    select k into v_bad from jsonb_object_keys(v_e) k
     where k <> all (array['id', 'src', 'dst', 'relation', 'resolution', 'reason', 'evidence']) limit 1;
    if v_bad is not null then
      raise exception 'unexpected key % in edge', v_bad using errcode = '42501';
    end if;
    insert into public.graph_edges (project_id, snapshot_id, edge_id, src, dst, relation, resolution, reason)
    values (v_job.project_id, v_snap, v_e ->> 'id', v_e ->> 'src', v_e ->> 'dst', v_e ->> 'relation', v_e ->> 'resolution', v_e ->> 'reason');
    perform public._insert_evidence(v_job.project_id, v_snap, 'edge', v_e ->> 'id', v_e -> 'evidence', 5);
    v_count := v_count + 1;
  end loop;
  select count(*) into v_total from public.graph_edges where snapshot_id = v_snap;
  if v_total > 2500000 then
    raise exception 'too many edges in snapshot' using errcode = '54000';
  end if;
  return v_count;
end $$;

-- Records completeness. Counts must match the rows, so a lost batch is an error and not a quiet gap.
create function public.worker_set_graph_meta(p_job_id uuid, p_lease text, p_complete boolean, p_partial jsonb, p_stats jsonb, p_expect_nodes int, p_expect_edges int)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_job public.jobs%rowtype;
  v_snap uuid;
  v_nodes int;
  v_edges int;
  v_el jsonb;
  v_bad text;
begin
  v_job := public._lease_job(p_job_id, p_lease);
  select id into v_snap from public.snapshots where job_id = p_job_id and status = 'building';
  if v_snap is null or v_job.stage is distinct from 'persisting' then
    raise exception 'no building snapshot' using errcode = '55000';
  end if;
  if jsonb_typeof(p_partial) is distinct from 'array' or jsonb_array_length(p_partial) > 20 then
    raise exception 'partial must be a short array' using errcode = '22023';
  end if;
  for v_el in select * from jsonb_array_elements(p_partial) loop
    select k into v_bad from jsonb_object_keys(v_el) k where k <> all (array['reason', 'detail']) limit 1;
    if v_bad is not null or (v_el ->> 'reason') !~ '^[a-z_]{2,32}$' or length(coalesce(v_el ->> 'detail', '')) > 300 then
      raise exception 'invalid partial marker' using errcode = '22023';
    end if;
  end loop;
  if jsonb_typeof(p_stats) is distinct from 'object' or exists (select 1 from jsonb_each(p_stats) e where jsonb_typeof(e.value) <> 'number') then
    raise exception 'stats must be an object of numbers' using errcode = '22023';
  end if;
  if p_complete and jsonb_array_length(p_partial) > 0 then
    raise exception 'a complete analysis cannot carry partial markers' using errcode = '22023';
  end if;
  select count(*) into v_nodes from public.graph_nodes where snapshot_id = v_snap;
  select count(*) into v_edges from public.graph_edges where snapshot_id = v_snap;
  if v_nodes <> p_expect_nodes or v_edges <> p_expect_edges then
    raise exception 'graph row counts do not match (nodes %/%, edges %/%)', v_nodes, p_expect_nodes, v_edges, p_expect_edges using errcode = '55000';
  end if;
  update public.snapshots
     set graph_status = case when p_complete then 'complete' else 'partial' end,
         node_count = v_nodes, edge_count = v_edges, analysis_partial = p_partial, analysis_stats = p_stats
   where id = v_snap;
end $$;

-- A retry of the persisting stage starts from an empty snapshot (replaces the 0002 body, same signature and ACL).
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

-- Finishing now also verifies graph integrity inside the database: every node and edge has evidence, and every edge
-- points at nodes that exist. (Replaces the 0002 body, same signature and ACL.)
create or replace function public.worker_finish_job(p_job_id uuid, p_lease text, p_expect_files int, p_expect_findings int)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_job public.jobs%rowtype;
  v_snap public.snapshots%rowtype;
  v_files int;
  v_findings int;
  v_bad int;
begin
  v_job := public._lease_job(p_job_id, p_lease);
  if v_job.stage is distinct from 'persisting' or v_job.last_completed_stage is distinct from 'analyzing' then
    raise exception 'job is not ready to finish' using errcode = '55000';
  end if;
  select * into v_snap from public.snapshots where job_id = p_job_id and status = 'building';
  if not found then
    raise exception 'no building snapshot' using errcode = '55000';
  end if;
  select count(*) into v_files from public.files where snapshot_id = v_snap.id;
  select count(*) into v_findings from public.secret_findings where snapshot_id = v_snap.id;
  if v_files <> p_expect_files or v_findings <> p_expect_findings then
    raise exception 'snapshot row counts do not match (files %/%, findings %/%)', v_files, p_expect_files, v_findings, p_expect_findings
      using errcode = '55000';
  end if;
  if v_snap.graph_status <> 'none' then
    select count(*) into v_bad from public.graph_nodes n
     where n.snapshot_id = v_snap.id and not exists (select 1 from public.evidence e where e.snapshot_id = n.snapshot_id and e.owner_kind = 'node' and e.owner_id = n.node_id);
    if v_bad > 0 then raise exception 'graph integrity: % node(s) without evidence', v_bad using errcode = '23514'; end if;
    select count(*) into v_bad from public.graph_edges g
     where g.snapshot_id = v_snap.id and not exists (select 1 from public.evidence e where e.snapshot_id = g.snapshot_id and e.owner_kind = 'edge' and e.owner_id = g.edge_id);
    if v_bad > 0 then raise exception 'graph integrity: % edge(s) without evidence', v_bad using errcode = '23514'; end if;
    select count(*) into v_bad from public.graph_edges g
     where g.snapshot_id = v_snap.id
       and (not exists (select 1 from public.graph_nodes n where n.snapshot_id = g.snapshot_id and n.node_id = g.src)
         or (g.dst is not null and not exists (select 1 from public.graph_nodes n where n.snapshot_id = g.snapshot_id and n.node_id = g.dst)));
    if v_bad > 0 then raise exception 'graph integrity: % edge(s) point at a missing node', v_bad using errcode = '23514'; end if;
  end if;
  update public.snapshots set status = 'complete', file_count = v_files, finding_count = v_findings, completed_at = now()
   where id = v_snap.id;
  update public.jobs set status = 'ready', last_completed_stage = 'persisting', lease_hash = null, lease_expires_at = null,
         reason_code = null, finished_at = now() where id = p_job_id;
  perform public._event(v_job, 'persisting', 'complete', null, jsonb_build_object('files', v_files, 'findings', v_findings, 'nodes', v_snap.node_count, 'edges', v_snap.edge_count));
end $$;

alter function public.worker_record_nodes(uuid, text, jsonb) owner to sd_definer;
alter function public.worker_record_edges(uuid, text, jsonb) owner to sd_definer;
alter function public.worker_set_graph_meta(uuid, text, boolean, jsonb, jsonb, int, int) owner to sd_definer;
revoke execute on function public.worker_record_nodes(uuid, text, jsonb) from public;
revoke execute on function public.worker_record_edges(uuid, text, jsonb) from public;
revoke execute on function public.worker_set_graph_meta(uuid, text, boolean, jsonb, jsonb, int, int) from public;
grant execute on function public.worker_record_nodes(uuid, text, jsonb) to sd_worker;
grant execute on function public.worker_record_edges(uuid, text, jsonb) to sd_worker;
grant execute on function public.worker_set_graph_meta(uuid, text, boolean, jsonb, jsonb, int, int) to sd_worker;
