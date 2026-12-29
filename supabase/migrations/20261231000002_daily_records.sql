begin;
-- ADR049: every saved expense is a record, so 20 a day per space stopped normal use.
-- Changes one number of mutate_import; no table or row is touched.
do $patch$
declare
  source text:=pg_get_functiondef('app_api.mutate_import(text,uuid,jsonb)'::regprocedure);
  old_text text:='created_by_link_id=a.id)))>=20 then';
begin
  if (length(source)-length(replace(source,old_text,'')))/length(old_text)<>1 then
    raise exception 'Unexpected definition of mutate_import';
  end if;
  execute replace(source,old_text,'created_by_link_id=a.id)))>=200 then');
end $patch$;
commit;
