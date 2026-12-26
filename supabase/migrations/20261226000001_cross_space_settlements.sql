begin;

create table app_private.cross_space_settlements (
  id uuid primary key default gen_random_uuid(),
  payer_id uuid not null references app_private.accounts(id),
  receiver_id uuid not null references app_private.accounts(id),
  currency text not null check (currency in ('PEN','USD')),
  amount_minor numeric not null check(amount_minor>0 and amount_minor=trunc(amount_minor)),
  allocations jsonb not null,
  idempotency_key uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  unique(receiver_id,idempotency_key),
  check(payer_id<>receiver_id)
);
alter table app_private.cross_space_settlements enable row level security;
-- Applications of a cross-space transfer are ledger movements, not cash
-- payments. The external transfer is represented once, in the parent receipt.
create table app_private.cross_space_effects (
  receipt_id uuid not null references app_private.cross_space_settlements(id),
  trip_id uuid not null references app_private.trip(id),
  ledger_version bigint not null,
  applications jsonb not null check(jsonb_typeof(applications)='array'),
  primary key(receipt_id,trip_id),
  unique(trip_id,ledger_version)
);
alter table app_private.cross_space_effects enable row level security;
create function app_private.protect_cross_space_rates() returns trigger
language plpgsql set search_path='' as $$
begin
 if (old.settlement_mode,old.rate_numerator,old.rate_denominator) is distinct from
    (new.settlement_mode,new.rate_numerator,new.rate_denominator)
    and exists(select 1 from app_private.cross_space_effects where trip_id=old.id)
   then raise exception using errcode='55000',message='configuration_locked'; end if;
 return new;
end $$;
create trigger protect_cross_space_rates before update on app_private.trip
for each row execute function app_private.protect_cross_space_rates();

create function app_private.cross_space_pair(p_actor uuid,p_other uuid)
returns table(space_id uuid,space_name text,version bigint,configured boolean,
  actor_link uuid,actor_participant uuid,other_participant uuid)
language sql stable set search_path='' as $$
  select t.id,t.name,t.ledger_version,t.configuration_chosen_by is not null,
    l.id,l.participant_id,r.participant_id
  from app_private.space_members m
  join app_private.space_members o on o.trip_id=m.trip_id and o.account_id=p_other
  join app_private.trip t on t.id=m.trip_id and t.space_kind='shared'
  join app_private.access_links l on l.id=m.link_id
  join app_private.access_links r on r.id=o.link_id
  join app_private.participants lp on lp.id=l.participant_id and lp.active
  join app_private.participants rp on rp.id=r.participant_id and rp.active
  where m.account_id=p_actor and p_actor<>p_other
    and l.revoked_at is null and r.revoked_at is null
    and (l.expires_at is null or l.expires_at>statement_timestamp())
    and (r.expires_at is null or r.expires_at>statement_timestamp());
$$;

create function app_private.cross_space_plan(p_actor uuid,p_other uuid,p_currency text) returns jsonb
language sql stable set search_path='' as $$
  with pair as materialized (
    select p.*,app_private.group_snapshot_json(p.space_id) as ledger
    from app_private.cross_space_pair(p_actor,p_other) p
  ), parts as (
    select p.space_id,p.space_name,p.version,p.actor_link,p.configured,v,
      trunc((v->>'remainingMinor')::numeric) as amount,
      trunc((v->>'pendingMinor')::numeric) as reserved,
      v->>'receiverId'=p.actor_participant::text as receivable
    from pair p cross join lateral jsonb_array_elements(p.ledger->'positions') v
    where v->>'currency'=p_currency and (v->>'remainingMinor')::numeric>0 and (
      (v->>'senderId'=p.other_participant::text and v->>'receiverId'=p.actor_participant::text)
      or (v->>'receiverId'=p.other_participant::text and v->>'senderId'=p.actor_participant::text)
    )
  ), totals as (
    select p.space_id,p.space_name,trunc(sum(e.amount * case when e.receiver_id=p.actor_participant then 1 else -1 end)) as amount
    from pair p cross join lateral app_private.space_balance_edges(p.space_id) e
    where e.currency=p_currency and (
      (e.sender_id=p.other_participant and e.receiver_id=p.actor_participant)
      or (e.receiver_id=p.other_participant and e.sender_id=p.actor_participant)
    )
    group by p.space_id,p.space_name having sum(e.amount * case when e.receiver_id=p.actor_participant then 1 else -1 end)<>0
  ), warnings as (
    select exists (select 1 from pair p cross join lateral jsonb_array_elements((p.ledger->'reconciliationRequired')||(p.ledger->'groupCredits')) v
      where v->>'currency'=p_currency and (
        (v->>'senderId'=p.other_participant::text and v->>'receiverId'=p.actor_participant::text)
        or (v->>'receiverId'=p.other_participant::text and v->>'senderId'=p.actor_participant::text)
      )) as reconcile
  )
  select jsonb_build_object('currency',p_currency,'otherId',p_other,
    'netMinor',(select coalesce(sum(amount),0)::text from totals),
    'spaces',(select coalesce(jsonb_agg(jsonb_build_object('id',space_id,'name',space_name,'amountMinor',amount::text)
      order by space_name,space_id),'[]'::jsonb) from totals),
    'blocked',coalesce(bool_or(reserved>0 or not configured),false) or (select reconcile from warnings),
    'parts',coalesce(jsonb_agg(jsonb_build_object('spaceId',space_id,'spaceName',space_name,'version',version,
      'expenseId',v->>'expenseId','currency',p_currency,'senderId',v->>'senderId','receiverId',v->>'receiverId',
      'amountMinor',amount::text,'receivable',receivable)
      order by space_id,v->>'expenseId',v->>'senderId'),'[]'::jsonb))
  from parts;
$$;

-- Only the totals and version-bound review reference travel to the browser.
create function app_private.cross_space_overview(p_plan jsonb) returns jsonb
language sql immutable set search_path='' as $$
  select (p_plan-'parts') || jsonb_build_object('revision',encode(sha256(convert_to(p_plan::text,'UTF8')),'hex'));
$$;

create function app_api.cross_space_review(p_hash text,p_other uuid,p_currency text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare account app_private.accounts;
begin
  account:=app_private.require_account(p_hash);
  if p_currency is null or p_currency not in ('PEN','USD') or p_other is null or p_other=account.id
    then raise exception using errcode='22023',message='invalid_settlement'; end if;
  if not exists(select 1 from app_private.cross_space_pair(account.id,p_other))
    then raise exception using errcode='42501',message='settlement_forbidden'; end if;
  return app_private.cross_space_overview(app_private.cross_space_plan(account.id,p_other,p_currency));
end $$;

create function app_api.cross_space_confirm(p_hash text,p_other uuid,p_currency text,p_key uuid,p_review jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare account app_private.accounts; previous app_private.cross_space_settlements; reviewed jsonb;
  receipt uuid; v_version bigint; spot uuid; locked_spaces uuid[];
begin
  account:=app_private.require_account(p_hash);
  if p_key is null or p_review is null or p_other is null or p_other=account.id
    or p_currency is null or p_currency not in ('PEN','USD')
    then raise exception using errcode='22023',message='invalid_settlement'; end if;
  -- Serialize retries and lock affected ledgers in deterministic order.
  perform 1 from app_private.accounts where id=account.id for update;
  select * into previous from app_private.cross_space_settlements
    where receiver_id=account.id and idempotency_key=p_key;
  if found then
    if previous.payer_id<>p_other or previous.currency<>p_currency or app_private.cross_space_overview(previous.allocations)<>p_review
      then raise exception using errcode='23505',message='idempotency_conflict'; end if;
    return jsonb_build_object('id',previous.id);
  end if;
  select array_agg(id) into locked_spaces from (select t.id from app_private.trip t
    where t.id in (select space_id from app_private.cross_space_pair(account.id,p_other))
    order by t.id for update) locked;
  if locked_spaces is null then raise exception using errcode='42501',message='settlement_forbidden'; end if;
  reviewed:=app_private.cross_space_plan(account.id,p_other,p_currency);
  if app_private.cross_space_overview(reviewed) is distinct from p_review or exists (select 1 from jsonb_array_elements(reviewed->'parts') v
    where not ((v->>'spaceId')::uuid=any(locked_spaces)))
    then raise exception using errcode='40001',message='ledger_version_conflict'; end if;
  if (reviewed->>'netMinor')::numeric<=0 or (reviewed->>'blocked')::boolean or
    (reviewed->>'netMinor')::numeric is distinct from
    (select sum((leg->>'amountMinor')::numeric * case when (leg->>'receivable')::boolean then 1 else -1 end)
      from jsonb_array_elements(reviewed->'parts') leg)
    then raise exception using errcode='42501',message='settlement_forbidden'; end if;
  insert into app_private.cross_space_settlements(payer_id,receiver_id,currency,amount_minor,allocations,idempotency_key)
    values(p_other,account.id,p_currency,(reviewed->>'netMinor')::numeric,reviewed,p_key) returning id into receipt;

  for spot in select distinct (v->>'spaceId')::uuid from jsonb_array_elements(reviewed->'parts') v
  loop
    update app_private.trip set ledger_version=ledger_version+1 where id=spot returning ledger_version into v_version;
    insert into app_private.cross_space_effects(receipt_id,trip_id,ledger_version,applications)
      select receipt,spot,v_version,jsonb_agg(value order by ordinality)
      from jsonb_array_elements(reviewed->'parts') with ordinality
      where (value->>'spaceId')::uuid=spot;
  end loop;
  return jsonb_build_object('id',receipt);
end $$;

create or replace function app_private.group_snapshot_json(p_trip uuid) returns jsonb
language plpgsql stable set search_path='' as $$
declare base jsonb; edges jsonb:='[]'::jsonb; apps jsonb:='[]'::jsonb; credits jsonb:='[]'::jsonb; cycles jsonb:='[]'::jsonb;
 pos jsonb; event record; cross_app jsonb; edge jsonb; left_minor numeric; applied numeric; cross_apps jsonb:='[]'::jsonb; idx integer; source_version integer; reduced jsonb; sources jsonb; current_sources jsonb; currency text; effect numeric; starts uuid[]; detected_cycle jsonb;
begin
 base:=app_private.settlement_positions_json_bilateral(p_trip);
 select coalesce(jsonb_agg(jsonb_build_object('expenseId',e.id,'version',e.version) order by e.id),'[]'::jsonb) into current_sources from app_private.expenses e where e.trip_id=p_trip and e.state='active';
 for idx in 0..jsonb_array_length(base->'positions')-1 loop
  pos:=base->'positions'->idx;
  select e.version into source_version from app_private.expenses e where e.id=(pos->>'expenseId')::uuid;
  edges:=edges||jsonb_build_array(pos||jsonb_build_object('kind','expense','version',source_version::text,'positionIndex',idx,'remaining',greatest(0,(pos->>'remainingMinor')::numeric-(pos->>'pendingMinor')::numeric)::text));
 end loop;
 for event in
  select g.id,g.kind,g.amount_minor,g.sender_id,g.receiver_id,g.currency,g.actor_participant_id,g.pair_participants,g.sources,
    g.created_ledger_version,null::jsonb as cross_legs
  from app_private.group_events g where g.trip_id=p_trip and g.state='confirmed'
  union all
  select receipt_id,'cross',0,null,null,null,null,null,null,ledger_version,applications
  from app_private.cross_space_effects where trip_id=p_trip
  order by created_ledger_version,id
 loop
  if event.kind='cross' then
   for cross_app in select value from jsonb_array_elements(event.cross_legs) loop
    left_minor:=(cross_app->>'amountMinor')::numeric;
    for idx in 0..jsonb_array_length(edges)-1 loop
     edge:=edges->idx;
     if edge->>'kind'='expense' and edge->>'expenseId'=cross_app->>'expenseId'
       and edge->>'senderId'=cross_app->>'senderId' and edge->>'receiverId'=cross_app->>'receiverId'
       and edge->>'currency'=cross_app->>'currency' then
      applied:=least(left_minor,(edge->>'remaining')::numeric);
      edges:=jsonb_set(edges,array[idx::text,'remaining'],to_jsonb(((edge->>'remaining')::numeric-applied)::text));
      left_minor:=left_minor-applied;
      if applied>0 then cross_apps:=cross_apps||jsonb_build_array(cross_app||jsonb_build_object('amountMinor',applied::text)); end if;
      exit;
     end if;
    end loop;
    if left_minor>0 then
     base:=jsonb_set(base,'{reconciliationRequired}',(base->'reconciliationRequired')||
       jsonb_build_array(jsonb_build_object('senderId',cross_app->>'senderId','receiverId',cross_app->>'receiverId',
         'currency',cross_app->>'currency','amountMinor',left_minor::text)));
    end if;
   end loop;
   continue;
  end if;
  if event.amount_minor>0 then
   edges:=edges||jsonb_build_array(jsonb_build_object('kind','credit','eventId',event.id,'senderId',event.receiver_id,'receiverId',event.sender_id,'currency',event.currency,'remaining',event.amount_minor::text));
  end if;
  starts:=case when event.kind='pair' then event.pair_participants when event.kind='payment' then
   case when event.actor_participant_id is not null then array[event.actor_participant_id] else array[event.sender_id,event.receiver_id] end
   when event.actor_participant_id is not null then array[event.actor_participant_id] else null end;
  reduced:=app_private.group_reduce(edges,event.sources,event.currency,starts,event.pair_participants,event.id);
  edges:=reduced->'edges'; apps:=apps||(reduced->'applications');
 end loop;
 for idx in 0..jsonb_array_length(base->'positions')-1 loop
  pos:=base->'positions'->idx;
  select coalesce(sum((a->>'amountMinor')::numeric),0) into effect from jsonb_array_elements(apps||cross_apps) a where a->>'expenseId'=pos->>'expenseId' and a->>'senderId'=pos->>'senderId' and a->>'receiverId'=pos->>'receiverId' and a->>'currency'=pos->>'currency';
  base:=jsonb_set(base,array['positions',idx::text,'confirmedMinor'],to_jsonb(((pos->>'confirmedMinor')::numeric+effect)::text));
  base:=jsonb_set(base,array['positions',idx::text,'remainingMinor'],to_jsonb(greatest(0,(pos->>'remainingMinor')::numeric-effect)::text));
 end loop;
 select coalesce(jsonb_agg(jsonb_build_object('eventId',x->>'eventId','senderId',x->>'senderId','receiverId',x->>'receiverId','currency',x->>'currency','amountMinor',x->>'remaining') order by x->>'eventId'),'[]'::jsonb) into credits from jsonb_array_elements(edges) x where x->>'kind'='credit' and (x->>'remaining')::numeric>0;
 foreach currency in array array['PEN','USD'] loop
  reduced:=app_private.group_reduce(edges,current_sources,currency,null,null,'00000000-0000-4000-8000-000000000000'::uuid);
  for detected_cycle in select value from jsonb_array_elements(reduced->'cycles') loop cycles:=cycles||jsonb_build_array(jsonb_build_object('currency',currency,'participantIds',detected_cycle)); end loop;
 end loop;
 return base||jsonb_build_object('groupApplications',apps,'groupCredits',credits,'groupCycles',cycles,'edges',edges);
end $$;
-- Extend the production ledger in place, retaining all established fields.
create or replace function app_private.payment_ledger_json(p_trip uuid,p_admin boolean) returns jsonb
language plpgsql stable set search_path='' as $$
declare base jsonb; snapshot jsonb; payments jsonb; bilateral jsonb; events jsonb;
begin
 base:=app_private.payment_ledger_json_v1(p_trip,p_admin); snapshot:=app_private.group_snapshot_json(p_trip);
 select coalesce(jsonb_agg(item.value||jsonb_build_object('expenseAllocations',p.expense_allocations,'bilateralEventId',p.bilateral_event_id,'groupEventId',p.group_event_id,
  'paidOn',coalesce(g.paid_on,b.paid_on,(p.created_at at time zone 'America/Lima')::date),'createdAt',p.created_at,
  'confirmedBy',case when p.state='rejected' then null else p.confirmed_by end,
  'originalConfirmedBy',case when p.state='rejected' then p.confirmed_by else null end,
  'originalConfirmedAt',case when p.state='rejected' then p.confirmed_at else null end) order by item.ordinality),'[]'::jsonb) into payments
 from jsonb_array_elements(base->'payments') with ordinality item(value,ordinality)
 join app_private.payments p on p.id=(item.value->>'id')::uuid and p.trip_id=p_trip
 left join app_private.group_events g on g.id=p.group_event_id left join app_private.bilateral_events b on b.id=p.bilateral_event_id;
 select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'paymentId',e.payment_id,'participantId',e.participant_id,'counterpartyId',e.counterparty_id,'currency',e.currency,'kind',e.kind,'expenseId',e.expense_id,'state',e.state,'version',e.version,'paidOn',e.paid_on,'createdAt',e.created_at,'senderId',e.sender_id,'receiverId',e.receiver_id,'amountMinor',e.amount_minor::text,'offsetMinor',e.offset_minor::text,
  'allocations',(select coalesce(jsonb_agg(jsonb_build_object('expenseId',a.expense_id,'senderId',a.sender_id,'receiverId',a.receiver_id,'amountMinor',a.total::text) order by a.expense_id,a.sender_id,a.receiver_id),'[]'::jsonb) from (select expense_id,sender_id,receiver_id,sum(amount_minor) total from app_private.bilateral_allocations where event_id=e.id group by 1,2,3) a)) order by e.created_at,e.id),'[]'::jsonb) into bilateral from app_private.bilateral_events e where trip_id=p_trip;
 select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'paymentId',e.payment_id,'kind',e.kind,'senderId',e.sender_id,'receiverId',e.receiver_id,'currency',e.currency,'amountMinor',e.amount_minor::text,'state',e.state,'version',e.version,'paidOn',e.paid_on,'createdAt',e.created_at,'actorParticipantId',e.actor_participant_id,'involvedParticipants',to_jsonb(e.involved_participants),'allocations',e.allocations,'sources',e.sources) order by e.created_ledger_version,e.id),'[]'::jsonb) into events from app_private.group_events e where e.trip_id=p_trip;
 return (base-'payments')||(snapshot-'edges')||jsonb_build_object('payments',payments,'bilateralEvents',bilateral,'groupEvents',events,
  'crossSpaceMovements',coalesce((
    select jsonb_agg(jsonb_build_object('receiptId',receipt_id,'senderId',sender,'receiverId',receiver,
      'currency',ccy,'amountMinor',minor::text,'appliedOn',applied_on)
      order by version,ccy,sender,receiver)
    from (
      select movement.receipt_id,movement.ledger_version as version,leg->>'senderId' as sender,
        leg->>'receiverId' as receiver,leg->>'currency' as ccy,
        (receipt.created_at at time zone 'America/Lima')::date as applied_on,
        sum((leg->>'amountMinor')::numeric) as minor
      from app_private.cross_space_effects movement
      join app_private.cross_space_settlements receipt on receipt.id=movement.receipt_id
      cross join lateral jsonb_array_elements(movement.applications) leg where movement.trip_id=p_trip
      group by 1,2,3,4,5,6
    ) local_movements
  ),'[]'::jsonb));
end $$;

revoke all on app_private.cross_space_settlements,app_private.cross_space_effects from public,cusco_bff;
revoke all on function app_private.protect_cross_space_rates(),app_private.payment_ledger_json(uuid,boolean),app_private.cross_space_pair(uuid,uuid),
  app_private.cross_space_plan(uuid,uuid,text),app_private.cross_space_overview(jsonb) from public,cusco_bff;
revoke all on function app_api.cross_space_review(text,uuid,text),app_api.cross_space_confirm(text,uuid,text,uuid,jsonb) from public;
grant execute on function app_api.cross_space_review(text,uuid,text),app_api.cross_space_confirm(text,uuid,text,uuid,jsonb) to cusco_bff;
commit;
