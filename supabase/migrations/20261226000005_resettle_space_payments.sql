begin;

-- Owner decision: the rule of the previous migration also covers payments made
-- inside one space, Adiós Yacolino included. The excess of a confirmed payment
-- is an ordinary balance in the opposite direction; pending payments still block.
-- No payment, event or expense is rewritten. Each replacement must match the
-- expected number of times or everything is rolled back.

-- Readers get the credits of group payments as before. Any other credit travels
-- in reconciliationRequired with its creditId, so the previous app version keeps
-- showing it as a payment to review instead of failing.
create function app_private.published_snapshot(p_snapshot jsonb) returns jsonb
language sql stable set search_path='' as $$
  with credits as (
    select value,exists(select 1 from app_private.group_events where id=(value->>'eventId')::uuid) as from_group
    from jsonb_array_elements(p_snapshot->'groupCredits')
  )
  select (p_snapshot-'edges')||jsonb_build_object(
    'groupCredits',(select coalesce(jsonb_agg(value order by value->>'eventId',value->>'senderId') filter(where from_group),'[]'::jsonb) from credits),
    'reconciliationRequired',(p_snapshot->'reconciliationRequired')||(select coalesce(jsonb_agg(jsonb_build_object(
      'creditId',value->>'eventId','senderId',value->>'receiverId','receiverId',value->>'senderId',
      'currency',value->>'currency','amountMinor',value->>'amountMinor') order by value->>'eventId',value->>'senderId')
      filter(where not from_group),'[]'::jsonb) from credits));
$$;

-- A group payment only uses the balances from corrections that existed when it
-- was registered. Otherwise a later correction between two people could be
-- absorbed by an older payment and redirect the debts of a third person.
alter table app_private.group_events add column reviewed_credits jsonb;

do $patch$
declare item record; source text;
begin
  for item in select * from (values
    ('app_private.settlement_positions_json_v1(uuid)',3,'jsonb_build_object(''senderId'',payment.sender_id,',
     'jsonb_build_object(''sourceId'',payment.id,''state'',payment.state,''senderId'',payment.sender_id,'),
    ('app_private.settlement_positions_json_bilateral(uuid)',2,'jsonb_build_object(''senderId'',effect.sender_id,',
     'jsonb_build_object(''sourceId'',effect.event_id,''state'',''confirmed'',''senderId'',effect.sender_id,'),
    -- A pending reservation is not part of the excess of a confirmed offset.
    ('app_private.settlement_positions_json_bilateral(uuid)',1,'-(pos->>''confirmedMinor'')::numeric-(pos->>''pendingMinor'')::numeric);','-(pos->>''confirmedMinor'')::numeric);'),
    ('app_private.group_snapshot_json(uuid)',1,' for event in
  select g.id,g.kind,',' for edge in
  select jsonb_build_object(''kind'',''credit'',''late'',true,''eventId'',w->>''sourceId'',''senderId'',w->>''receiverId'',''receiverId'',w->>''senderId'',
    ''currency'',w->>''currency'',''remaining'',sum((w->>''amountMinor'')::numeric)::text)
  from jsonb_array_elements(base->''reconciliationRequired'') w where w->>''state''=''confirmed''
  group by w->>''sourceId'',w->>''senderId'',w->>''receiverId'',w->>''currency''
  order by w->>''sourceId'',w->>''senderId'',w->>''receiverId''
 loop
  edges:=edges||jsonb_build_array(edge);
 end loop;
 base:=jsonb_set(base,''{reconciliationRequired}'',(select coalesce(jsonb_agg(w-''sourceId''-''state''),''[]''::jsonb)
  from jsonb_array_elements(base->''reconciliationRequired'') w where w->>''state''<>''confirmed''));
 for event in
  select g.id,g.kind,'),
    ('app_private.group_snapshot_json(uuid)',1,'jsonb_build_object(''kind'',''credit'',''eventId'',event.id,''senderId'',cross_app->>''receiverId'',',
     'jsonb_build_object(''kind'',''credit'',''late'',true,''eventId'',event.id,''senderId'',cross_app->>''receiverId'','),
    ('app_private.group_snapshot_json(uuid)',1,'g.created_ledger_version,null::jsonb as cross_legs','g.created_ledger_version,null::jsonb as cross_legs,g.reviewed_credits'),
    ('app_private.group_snapshot_json(uuid)',1,'null,ledger_version,applications','null,ledger_version,applications,null::jsonb'),
    ('app_private.group_snapshot_json(uuid)',1,'  reduced:=app_private.group_reduce(edges,event.sources,','  for idx in 0..jsonb_array_length(edges)-1 loop
   edge:=edges->idx;
   continue when not(edge ? ''late'');
   left_minor:=(edge->>''remaining'')::numeric;
   select least(left_minor,coalesce(sum((c->>''remaining'')::numeric),0)) into applied
    from jsonb_array_elements(coalesce(event.reviewed_credits,''[]''::jsonb)) c
    where c->>''eventId''=edge->>''eventId'' and c->>''senderId''=edge->>''senderId'' and c->>''receiverId''=edge->>''receiverId'' and c->>''currency''=edge->>''currency'';
   edges:=jsonb_set(edges,array[idx::text],edge||jsonb_build_object(''remaining'',applied::text,''held'',(left_minor-applied)::text));
  end loop;
  reduced:=app_private.group_reduce(edges,event.sources,'),
    ('app_private.group_snapshot_json(uuid)',1,'edges:=reduced->''edges''; apps:=apps||(reduced->''applications'');','edges:=reduced->''edges''; apps:=apps||(reduced->''applications'');
  for idx in 0..jsonb_array_length(edges)-1 loop
   edge:=edges->idx;
   continue when not(edge ? ''held'');
   edges:=jsonb_set(edges,array[idx::text],(edge-''held'')||jsonb_build_object(''remaining'',((edge->>''remaining'')::numeric+(edge->>''held'')::numeric)::text));
  end loop;'),
    ('app_private.mutate_group_core(text,uuid,jsonb,text)',1,'involved_participants,pair_participants)','involved_participants,pair_participants,reviewed_credits)'),
    ('app_private.mutate_group_core(text,uuid,jsonb,text)',1,'reduced->''applications'',involved,pair_ids)','reduced->''applications'',involved,pair_ids,
    (select jsonb_agg(c) from jsonb_array_elements(snapshot->''edges'') c where c ? ''late'' and c->>''currency''=v_currency and (c->>''remaining'')::numeric>0))'),
    ('app_private.payment_ledger_json(uuid,boolean)',1,'(snapshot-''edges'')','app_private.published_snapshot(snapshot)'),
    ('app_private.space_balance_edges(uuid)',1,'left join app_private.cross_space_settlements r on r.id=(j->>''eventId'')::uuid',
     'left join app_private.cross_space_settlements r on r.id=(j->>''eventId'')::uuid
    left join app_private.payments y on y.id=(j->>''eventId'')::uuid
    left join app_private.bilateral_events b on b.id=(j->>''eventId'')::uuid'),
    ('app_private.space_balance_edges(uuid)',1,'coalesce(g.created_at,r.created_at)','coalesce(g.created_at,r.created_at,y.updated_at,b.created_at)')
  ) as patches(target,expected,old_text,new_text)
  loop
    source:=pg_get_functiondef(item.target::regprocedure);
    if (length(source)-length(replace(source,item.old_text,'')))/length(item.old_text)<>item.expected then
      raise exception 'Unexpected definition of % (%)',item.target,left(item.old_text,60);
    end if;
    execute replace(source,item.old_text,item.new_text);
  end loop;
end $patch$;

revoke all on function app_private.published_snapshot(jsonb) from public,cusco_bff;
commit;
