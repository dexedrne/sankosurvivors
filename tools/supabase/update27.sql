-- Apply after update26 before the Winter Cave release.
begin;
do $migration$
declare
  target regprocedure;
  definition text;
  before_map constant text := $maps$'oasis','tutorial','world'$maps$;
  after_map constant text := $maps$'oasis','winter-cave','tutorial','world'$maps$;
begin
  foreach target in array array[
    'public.sqs_submit_score(text,text,text,integer,integer,integer,text,boolean,boolean,text,text,boolean,boolean)'::regprocedure,
    'public.sqs_run_stats_valid(jsonb)'::regprocedure
  ] loop
    definition := pg_catalog.pg_get_functiondef(target);
    if position(after_map in definition) > 0 then continue; end if;
    if length(definition) - length(replace(definition, before_map, '')) <> length(before_map) then
      raise exception 'Expected one map allowlist in %', target;
    end if;
    execute replace(definition, before_map, after_map);
  end loop;
end
$migration$;
commit;
