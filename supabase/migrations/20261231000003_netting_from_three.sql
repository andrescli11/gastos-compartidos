begin;
-- ADR043: netting needs somebody to net with. Between two people both types owe
-- the same, so «Consolidado» exists only from three participants on. People are
-- never taken out of a space, so a netted one cannot fall back to two.
do $patch$
declare source text; old_text text:='  update app_private.trip set balance_type=p_type where id=p_space;';
begin
  source:=pg_get_functiondef('app_api.space_balance_type(text,uuid,text)'::regprocedure);
  if (length(source)-length(replace(source,old_text,'')))/length(old_text)<>1 then
    raise exception 'Unexpected definition of space_balance_type';
  end if;
  execute replace(source,old_text,'  if p_type=''group'' and (select count(*) from app_private.participants where trip_id=p_space)<3 then
    raise exception using errcode=''22023'',message=''netting_needs_three''; end if;
'||old_text);
end $patch$;
update app_private.trip t set balance_type='pair'
  where t.balance_type='group' and (select count(*) from app_private.participants p where p.trip_id=t.id)<3;
commit;
