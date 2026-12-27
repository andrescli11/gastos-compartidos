begin;

-- ADR038: a one-off expense only needs how many people share it. The unnamed
-- ones are called «Persona 2», «Persona 3»… One with a pending balance is never
-- offered again, so debts of different expenses do not mix; settled ones are.
create function app_api.loose_unnamed(p_hash text,p_count integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare spot uuid; found_ids uuid[]; number integer:=1; label text;
begin
  if p_count is null or p_count not between 1 and 49
    then raise exception using errcode='22023',message='invalid_person'; end if;
  -- Authorizes, creates the ledger the first time and locks it.
  spot:=(app_api.loose_people(p_hash,'{}')->>'space')::uuid;
  with owing as materialized (
    select sender_id,receiver_id from app_private.space_balance_edges(spot) where amount<>0
  )
  select coalesce(array_agg(id),'{}') into found_ids from (
    select p.id from app_private.participants p
    where p.trip_id=spot and p.active and p.display_name ~ '^Persona [0-9]{1,6}$'
      and not exists(select 1 from owing o where p.id in (o.sender_id,o.receiver_id))
    order by substr(p.display_name,9)::integer limit p_count
  ) available;
  while cardinality(found_ids)<p_count loop
    number:=number+1;
    label:='Persona '||number;
    if not exists(select 1 from app_private.participants where trip_id=spot and lower(btrim(display_name))=lower(label)) then
      found_ids:=found_ids||(app_api.loose_people(p_hash,array[label])->'people'->>0)::uuid;
    end if;
  end loop;
  return jsonb_build_object('space',spot,'people',(select jsonb_agg(p.id order by substr(p.display_name,9)::integer)
    from app_private.participants p where p.id=any(found_ids)));
end $$;
revoke all on function app_api.loose_unnamed(text,integer) from public;
grant execute on function app_api.loose_unnamed(text,integer) to cusco_bff;

-- «Persona 3» says little by itself: its balance shows the expense it comes from.
do $patch$
declare source text:=pg_get_functiondef('app_api.space_dashboard(text,date)'::regprocedure);
  old_text constant text:='''spaceName'',space_name)';
begin
  if (length(source)-length(replace(source,old_text,'')))/length(old_text)<>1 then
    raise exception 'Unexpected definition of space_dashboard';
  end if;
  execute replace(source,old_text,'''spaceName'',coalesce(case when display_name ~ ''^Persona [0-9]+$'' then (
          select e.description from app_private.trip t
          join app_private.space_members m on m.trip_id=t.id and m.account_id=balance.account_id
          join app_private.access_links l on l.id=m.link_id
          join app_private.expense_splits s on s.trip_id=t.id and s.participant_id=l.participant_id
          join app_private.expenses e on e.id=s.expense_id and e.state=''active''
          where t.loose and t.owner_account_id=account.id order by e.created_at desc,e.id limit 1) end,space_name))');
end $patch$;
commit;
