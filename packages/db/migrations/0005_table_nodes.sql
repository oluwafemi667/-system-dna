-- Data access detection adds `table` nodes. Like `external` nodes they live outside the analyzed source files, so they carry
-- evidence (the first query) but no file path. Replaces the kind check and the file-path check from 0003.
do $$
declare c record;
begin
  for c in
    select conname from pg_constraint
     where conrelid = 'public.graph_nodes'::regclass and contype = 'c'
       and (pg_get_constraintdef(oid) like '%''external''%')
  loop
    execute format('alter table public.graph_nodes drop constraint %I', c.conname);
  end loop;
end $$;

alter table public.graph_nodes
  add constraint graph_nodes_kind_check check (kind in ('file', 'function', 'class', 'interface', 'type', 'variable', 'enum', 'method', 'route', 'external', 'table')),
  add constraint graph_nodes_file_required check (kind in ('external', 'table') or file_path is not null);
