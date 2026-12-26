begin;

-- Owner decision (ADR033): when an expense covered by a joint settlement is
-- corrected or voided, the excess is an ordinary balance in the opposite
-- direction. It can be settled again like any other and blocks nobody.
-- As before, each replacement must match once or everything is rolled back.
do $patch$
declare item record; source text;
begin
  for item in select * from (values
    ('app_private.group_snapshot_json(uuid)','cross_apps jsonb:=''[]''::jsonb; idx integer;','cross_apps jsonb:=''[]''::jsonb; credit_idx integer; idx integer;'),
    ('app_private.group_snapshot_json(uuid)','if edge->>''kind''=''expense'' and edge->>''expenseId''=cross_app->>''expenseId''',
     'if ((edge->>''kind''=''expense'' and edge->>''expenseId''=cross_app->>''expenseId'')
         or (edge->>''kind''=''credit'' and edge->>''eventId''=cross_app->>''creditId''))'),
    ('app_private.group_snapshot_json(uuid)',
     'base:=jsonb_set(base,''{reconciliationRequired}'',(base->''reconciliationRequired'')||
       jsonb_build_array(jsonb_build_object(''senderId'',cross_app->>''senderId'',''receiverId'',cross_app->>''receiverId'',
         ''currency'',cross_app->>''currency'',''amountMinor'',left_minor::text)));',
     'credit_idx:=null;
     select (e.ordinality-1)::integer into credit_idx from jsonb_array_elements(edges) with ordinality e(value,ordinality)
      where e.value->>''kind''=''credit'' and e.value->>''eventId''=event.id::text and e.value->>''currency''=cross_app->>''currency''
       and e.value->>''senderId''=cross_app->>''receiverId'' and e.value->>''receiverId''=cross_app->>''senderId'';
     if credit_idx is null then
      edges:=edges||jsonb_build_array(jsonb_build_object(''kind'',''credit'',''eventId'',event.id,''senderId'',cross_app->>''receiverId'',
        ''receiverId'',cross_app->>''senderId'',''currency'',cross_app->>''currency'',''remaining'',left_minor::text));
     else
      edges:=jsonb_set(edges,array[credit_idx::text,''remaining''],to_jsonb(((edges->credit_idx->>''remaining'')::numeric+left_minor)::text));
     end if;'),
    ('app_private.group_snapshot_json(uuid)','order by x->>''eventId'')','order by x->>''eventId'',x->>''senderId'')'),
    ('app_private.space_balance_edges(uuid)','join app_private.group_events g on g.id=(j->>''eventId'')::uuid',
     'left join app_private.group_events g on g.id=(j->>''eventId'')::uuid
    left join app_private.cross_space_settlements r on r.id=(j->>''eventId'')::uuid'),
    ('app_private.space_balance_edges(uuid)','(j->>''amountMinor'')::numeric,g.created_at','(j->>''amountMinor'')::numeric,coalesce(g.created_at,r.created_at)'),
    -- Credits are settled together with the expenses instead of blocking them.
    ('app_private.cross_space_plan(uuid,uuid,text)','jsonb_array_elements((p.ledger->''reconciliationRequired'')||(p.ledger->''groupCredits'')) v','jsonb_array_elements(p.ledger->''reconciliationRequired'') v'),
    ('app_private.cross_space_plan(uuid,uuid,text)','cross join lateral jsonb_array_elements(p.ledger->''positions'') v
    where','cross join lateral (
      select value from jsonb_array_elements(p.ledger->''positions'')
      union all
      select value||jsonb_build_object(''creditId'',value->>''eventId'',''remainingMinor'',value->>''amountMinor'',''pendingMinor'',''0'')
      from jsonb_array_elements(p.ledger->''groupCredits'')
    ) entries(v)
    where'),
    ('app_private.cross_space_plan(uuid,uuid,text)','''expenseId'',v->>''expenseId'',','''expenseId'',v->>''expenseId'',''creditId'',v->>''creditId'','),
    ('app_private.cross_space_plan(uuid,uuid,text)','order by space_id,v->>''expenseId'',v->>''senderId'')','order by space_id,v->>''expenseId'',v->>''creditId'',v->>''senderId'')'),
    -- The original bilateral settlement only knows expenses; credits need the group core.
    ('app_api.mutate_bilateral_payment(text,uuid,jsonb)',
     'and exists(select 1 from app_private.group_events e where e.trip_id=actor.trip_id and e.state=''confirmed'' and e.currency=p_command->>''currency'') then return',
     'and (exists(select 1 from app_private.group_events e where e.trip_id=actor.trip_id and e.state=''confirmed'' and e.currency=p_command->>''currency'')
   or exists(select 1 from jsonb_array_elements(app_private.group_snapshot_json(actor.trip_id)->''groupCredits'') c where c->>''currency''=p_command->>''currency'')) then return')
  ) as patches(target,old_text,new_text)
  loop
    source:=pg_get_functiondef(item.target::regprocedure);
    if (length(source)-length(replace(source,item.old_text,'')))/length(item.old_text)<>1 then
      raise exception 'Unexpected definition of % (%)',item.target,left(item.old_text,60);
    end if;
    execute replace(source,item.old_text,item.new_text);
  end loop;
end $patch$;
commit;
