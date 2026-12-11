-- Explicit group consolidation: actual cash and immutable reviewed sources.
-- Existing expenses, payments and bilateral history are not rewritten.
begin;
create table app_private.group_events (
 id uuid primary key default gen_random_uuid(), trip_id uuid not null references app_private.trip(id),
 kind text not null check(kind in ('payment','consolidation','pair')),
 payment_id uuid unique, sender_id uuid, receiver_id uuid,
 currency text not null check(currency in ('PEN','USD')),
 amount_minor bigint not null check(amount_minor between 0 and 99999999999999),
 paid_on date not null check(paid_on between date '2000-01-01' and date '2100-12-31'),
 state text not null default 'confirmed' check(state in ('confirmed','rejected')),
 version integer not null default 1 check(version>0),
 created_by uuid not null, actor_participant_id uuid, rejected_by uuid,
 created_ledger_version bigint not null check(created_ledger_version>0),
 created_at timestamptz not null default clock_timestamp(), rejected_at timestamptz,
 sources jsonb not null check(jsonb_typeof(sources)='array' and jsonb_array_length(sources)<=20000),
 allocations jsonb not null check(jsonb_typeof(allocations)='array'),
 involved_participants uuid[] not null check(cardinality(involved_participants)>0),
 pair_participants uuid[],
 unique(trip_id,id), unique(trip_id,created_ledger_version),
 foreign key(trip_id,payment_id) references app_private.payments(trip_id,id) deferrable initially deferred,
 foreign key(trip_id,sender_id) references app_private.participants(trip_id,id),
 foreign key(trip_id,receiver_id) references app_private.participants(trip_id,id),
 foreign key(trip_id,actor_participant_id) references app_private.participants(trip_id,id),
 foreign key(trip_id,created_by) references app_private.access_links(trip_id,id),
 foreign key(trip_id,rejected_by) references app_private.access_links(trip_id,id),
 check((amount_minor>0 and payment_id is not null and sender_id is not null and receiver_id is not null and sender_id<>receiver_id)
  or (amount_minor=0 and kind<>'payment' and payment_id is null and sender_id is null and receiver_id is null)),
 check((kind='pair' and cardinality(pair_participants)=2) or (kind<>'pair' and pair_participants is null)),
 check((state='confirmed' and rejected_by is null and rejected_at is null) or (state='rejected' and rejected_by is not null and rejected_at is not null))
);
create index group_events_trip_idx on app_private.group_events(trip_id,state,created_ledger_version);
create index group_events_actor_idx on app_private.group_events(created_by);
create index group_events_rejector_idx on app_private.group_events(rejected_by);
create index group_events_sender_idx on app_private.group_events(sender_id);
create index group_events_receiver_idx on app_private.group_events(receiver_id);
create index group_events_actor_participant_idx on app_private.group_events(actor_participant_id);
alter table app_private.group_events enable row level security;
alter table app_private.payments add column group_event_id uuid unique references app_private.group_events(id);
alter table app_private.payments add constraint payment_single_settlement_event check(group_event_id is null or bilateral_event_id is null);
create table app_private.group_audit_events (
 id uuid primary key default gen_random_uuid(), trip_id uuid not null references app_private.trip(id),
 event_id uuid not null references app_private.group_events(id), actor_link_id uuid not null references app_private.access_links(id),
 action text not null check(action in ('group.settle','group.consolidate','group.deny','group.pair')),
 ledger_version bigint not null check(ledger_version>0), created_at timestamptz not null default clock_timestamp()
);
create index group_audit_trip_idx on app_private.group_audit_events(trip_id,created_at);
create index group_audit_event_idx on app_private.group_audit_events(event_id);
create index group_audit_actor_idx on app_private.group_audit_events(actor_link_id);
alter table app_private.group_audit_events enable row level security;

create or replace function app_private.settlement_positions_json_v1(p_trip uuid) returns jsonb
language plpgsql stable set search_path='' as $$
declare
 rows_json jsonb:='[]'::jsonb; warnings_json jsonb:='[]'::jsonb;
 item record; payment app_private.payments; allocation jsonb; pos jsonb;
 idx integer; found_idx integer; field_name text; allocated numeric; amount numeric;
 left_minor numeric; free_minor numeric; take_minor numeric; covered numeric;
begin
 for item in
  with totals as (
   select e.*,case when t.settlement_mode='consolidated' and e.currency='USD'
     then floor((2*e.amount_minor::numeric*t.rate_numerator+t.rate_denominator)/(2*t.rate_denominator::numeric))
     else e.amount_minor::numeric end as converted_total,
     case when t.settlement_mode='consolidated' then 'PEN' else e.currency end as settled_currency
   from app_private.expenses e join app_private.trip t on t.id=e.trip_id
   where e.trip_id=p_trip and e.state='active'
  ), parts as (
   select e.id,e.payer_id,e.description,e.spent_on,e.settled_currency,e.converted_total,s.participant_id,
    floor(e.converted_total*s.amount_minor/e.amount_minor) as base,
    mod(e.converted_total*s.amount_minor,e.amount_minor) as remainder
   from totals e join app_private.expense_splits s on s.expense_id=e.id
  ), ranked as (
   select *, row_number() over(partition by id order by remainder desc,participant_id) as rank,
    converted_total-sum(base) over(partition by id) as residual from parts
  )
  select *,base+case when rank<=residual then 1 else 0 end as share from ranked
  where participant_id<>payer_id and base+case when rank<=residual then 1 else 0 end>0
  order by spent_on,id,participant_id
 loop
  rows_json:=rows_json||jsonb_build_array(jsonb_build_object(
   'expenseId',item.id,'senderId',item.participant_id,'receiverId',item.payer_id,
   'currency',item.settled_currency,'amountMinor',item.share::text,
   'description',item.description,'spentOn',item.spent_on,
   'confirmedMinor','0','pendingMinor','0','remainingMinor',item.share::text));
 end loop;
 -- Confirmed payments take precedence over reservations. A reservation never
 -- changes the financial balance, but prevents a second pending collection.
 for payment in select * from app_private.payments
  where trip_id=p_trip and state in ('confirmed','pending') and group_event_id is null
  order by case state when 'confirmed' then 0 else 1 end,created_at,id
 loop
  field_name:=case when payment.state='confirmed' then 'confirmedMinor' else 'pendingMinor' end;
  covered:=0;
  for allocation in select value from jsonb_array_elements(payment.expense_allocations)
  loop
   amount:=(allocation->>'amountMinor')::numeric;
   covered:=covered+amount;
   found_idx:=-1;
   for idx in 0..jsonb_array_length(rows_json)-1 loop
    pos:=rows_json->idx;
    if pos->>'expenseId'=allocation->>'expenseId'
      and pos->>'senderId'=payment.sender_id::text and pos->>'receiverId'=payment.receiver_id::text
      and pos->>'currency'=payment.currency then found_idx:=idx; exit; end if;
   end loop;
   if found_idx>=0 then
    pos:=rows_json->found_idx;
    free_minor:=greatest(0,(pos->>'amountMinor')::numeric-(pos->>'confirmedMinor')::numeric-(pos->>'pendingMinor')::numeric);
    allocated:=(pos->>field_name)::numeric+amount;
    rows_json:=jsonb_set(rows_json,array[found_idx::text,field_name],to_jsonb(allocated::text));
    -- Edited/reassigned/voided expenses must not silently re-create a paid debt.
    if amount>free_minor then
     warnings_json:=warnings_json||jsonb_build_array(jsonb_build_object('senderId',payment.sender_id,'receiverId',payment.receiver_id,'currency',payment.currency,'amountMinor',(amount-free_minor)::text));
    end if;
   else
    warnings_json:=warnings_json||jsonb_build_array(jsonb_build_object('senderId',payment.sender_id,'receiverId',payment.receiver_id,'currency',payment.currency,'amountMinor',amount::text));
   end if;
  end loop;
  -- Legacy/general payments have no explicit expense attribution. Consume their
  -- remaining credit against the same pair/currency in stable oldest-first order.
  -- Unmatched credit remains visible and blocks new attributed payments for
  -- either endpoint until reviewed; it is never discarded or invented as debt.
  left_minor:=payment.amount_minor-covered;
  for idx in 0..jsonb_array_length(rows_json)-1 loop
   exit when left_minor<=0;
   pos:=rows_json->idx;
   if pos->>'senderId'=payment.sender_id::text and pos->>'receiverId'=payment.receiver_id::text and pos->>'currency'=payment.currency then
    free_minor:=greatest(0,(pos->>'amountMinor')::numeric-(pos->>'confirmedMinor')::numeric-(pos->>'pendingMinor')::numeric);
    take_minor:=least(left_minor,free_minor);
    if take_minor>0 then
     allocated:=(pos->>field_name)::numeric+take_minor;
     rows_json:=jsonb_set(rows_json,array[idx::text,field_name],to_jsonb(allocated::text));
     left_minor:=left_minor-take_minor;
    end if;
   end if;
  end loop;
  if left_minor>0 then
   warnings_json:=warnings_json||jsonb_build_array(jsonb_build_object('senderId',payment.sender_id,'receiverId',payment.receiver_id,'currency',payment.currency,'amountMinor',left_minor::text));
  end if;
 end loop;
 for idx in 0..jsonb_array_length(rows_json)-1 loop
  pos:=rows_json->idx;
  rows_json:=jsonb_set(rows_json,array[idx::text,'remainingMinor'],to_jsonb(greatest(0,(pos->>'amountMinor')::numeric-(pos->>'confirmedMinor')::numeric)::text));
 end loop;
 return jsonb_build_object('positions',rows_json,'reconciliationRequired',warnings_json);
end $$;


-- Find one shortest directed cycle through an authorized start. Parallel expense
-- lines are aggregated to node pairs before BFS; the queue visits each node once.
create function app_private.group_cycle(p_edges jsonb,p_sources jsonb,p_currency text,p_starts uuid[],p_pair uuid[])
returns integer[] language plpgsql immutable set search_path='' as $$
declare starts uuid[]; start_id uuid; queue uuid[]; visited uuid[]; previous jsonb; node uuid; target uuid;
 arcs jsonb; source_map jsonb; arc jsonb; node_path uuid[]; indices integer[]; edge_index integer; cursor_id uuid;
begin
 select coalesce(jsonb_object_agg(x->>'expenseId',x->>'version'),'{}'::jsonb) into source_map from jsonb_array_elements(p_sources) x;
 select coalesce(jsonb_agg(jsonb_build_object('sender',s,'receiver',r,'idx',idx) order by s,r),'[]'::jsonb) into arcs from (
  select distinct on (x.value->>'senderId',x.value->>'receiverId') x.value->>'senderId' s,x.value->>'receiverId' r,(x.ordinality-1)::integer idx
  from jsonb_array_elements(p_edges) with ordinality x(value,ordinality)
  where x.value->>'currency'=p_currency and (x.value->>'remaining')::numeric>0
   and (x.value->>'kind'='credit' or source_map->>(x.value->>'expenseId')=x.value->>'version')
   and (p_pair is null or ((x.value->>'senderId')::uuid=any(p_pair) and (x.value->>'receiverId')::uuid=any(p_pair)))
  order by x.value->>'senderId',x.value->>'receiverId',x.ordinality
 ) pairs;
 if p_starts is null then select array_agg(distinct (x->>'sender')::uuid order by (x->>'sender')::uuid) into starts from jsonb_array_elements(arcs) x;
 else starts:=p_starts; end if;
 foreach start_id in array coalesce(starts,'{}'::uuid[]) loop
  queue:=array[start_id]; visited:=array[start_id]; previous:='{}'::jsonb;
  while cardinality(queue)>0 loop
   node:=queue[1]; queue:=queue[2:];
   for arc in select value from jsonb_array_elements(arcs) where value->>'sender'=node::text order by value->>'receiver' loop
    target:=(arc->>'receiver')::uuid;
    if target=start_id and node<>start_id then
     indices:=array[(arc->>'idx')::integer]; cursor_id:=node;
     while cursor_id<>start_id loop
      indices:=array[(previous->cursor_id::text->>'idx')::integer]||indices;
      cursor_id:=(previous->cursor_id::text->>'sender')::uuid;
     end loop;
     return indices;
    elsif not(target=any(visited)) then
     visited:=visited||target; queue:=queue||target; previous:=jsonb_set(previous,array[target::text],arc);
    end if;
   end loop;
  end loop;
 end loop;
 return '{}'::integer[];
end $$;

create function app_private.group_reduce(p_edges jsonb,p_sources jsonb,p_currency text,p_starts uuid[],p_pair uuid[],p_event uuid)
returns jsonb language plpgsql immutable set search_path='' as $$
declare edges jsonb:=p_edges; apps jsonb:='[]'::jsonb; involved uuid[]:='{}'::uuid[]; cycle integer[]; idx integer; edge jsonb; take numeric; step integer:=0; cycle_participants uuid[]; cycle_list jsonb:='[]'::jsonb;
begin
 loop
  cycle:=app_private.group_cycle(edges,p_sources,p_currency,p_starts,p_pair);
  exit when cardinality(cycle)=0;
  take:=null; cycle_participants:='{}'::uuid[];
  foreach idx in array cycle loop take:=least(take,(edges->idx->>'remaining')::numeric); end loop;
  if take is null or take<=0 then raise exception using errcode='23514',message='invalid_group_cycle'; end if;
  foreach idx in array cycle loop
   edge:=edges->idx;
   edges:=jsonb_set(edges,array[idx::text,'remaining'],to_jsonb(((edge->>'remaining')::numeric-take)::text));
   involved:=involved||array[(edge->>'senderId')::uuid,(edge->>'receiverId')::uuid];
   cycle_participants:=cycle_participants||(edge->>'senderId')::uuid;
   if edge->>'kind'='expense' then apps:=apps||jsonb_build_array(jsonb_build_object('eventId',p_event,'expenseId',edge->>'expenseId','senderId',edge->>'senderId','receiverId',edge->>'receiverId','currency',p_currency,'amountMinor',take::text)); end if;
  end loop;
  select array_agg(distinct x order by x) into cycle_participants from unnest(cycle_participants) x;
  if not(cycle_list @> jsonb_build_array(to_jsonb(cycle_participants))) then cycle_list:=cycle_list||jsonb_build_array(to_jsonb(cycle_participants)); end if;
  step:=step+1;
  if step>jsonb_array_length(p_edges) then raise exception using errcode='23514',message='invalid_group_cycle'; end if;
 end loop;
 select coalesce(array_agg(distinct x order by x),'{}'::uuid[]) into involved from unnest(involved) x;
 select coalesce(jsonb_agg(jsonb_build_object('eventId',p_event,'expenseId',expense,'senderId',sender,'receiverId',receiver,'currency',p_currency,'amountMinor',amount::text) order by expense,sender,receiver),'[]'::jsonb) into apps
 from (select x->>'expenseId' expense,x->>'senderId' sender,x->>'receiverId' receiver,sum((x->>'amountMinor')::numeric) amount from jsonb_array_elements(apps) x group by 1,2,3) a;
 return jsonb_build_object('edges',edges,'applications',apps,'participants',to_jsonb(involved),'cycles',cycle_list);
end $$;

alter function app_private.settlement_positions_json(uuid) rename to settlement_positions_json_bilateral;
create function app_private.group_snapshot_json(p_trip uuid) returns jsonb
language plpgsql stable set search_path='' as $$
declare base jsonb; edges jsonb:='[]'::jsonb; apps jsonb:='[]'::jsonb; credits jsonb:='[]'::jsonb; cycles jsonb:='[]'::jsonb;
 pos jsonb; event app_private.group_events; idx integer; source_version integer; reduced jsonb; sources jsonb; current_sources jsonb; currency text; effect numeric; starts uuid[]; detected_cycle jsonb;
begin
 base:=app_private.settlement_positions_json_bilateral(p_trip);
 select coalesce(jsonb_agg(jsonb_build_object('expenseId',e.id,'version',e.version) order by e.id),'[]'::jsonb) into current_sources from app_private.expenses e where e.trip_id=p_trip and e.state='active';
 for idx in 0..jsonb_array_length(base->'positions')-1 loop
  pos:=base->'positions'->idx;
  select e.version into source_version from app_private.expenses e where e.id=(pos->>'expenseId')::uuid;
  edges:=edges||jsonb_build_array(pos||jsonb_build_object('kind','expense','version',source_version::text,'positionIndex',idx,'remaining',greatest(0,(pos->>'remainingMinor')::numeric-(pos->>'pendingMinor')::numeric)::text));
 end loop;
 for event in select * from app_private.group_events where trip_id=p_trip and state='confirmed' order by created_ledger_version,id loop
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
  select coalesce(sum((a->>'amountMinor')::numeric),0) into effect from jsonb_array_elements(apps) a where a->>'expenseId'=pos->>'expenseId' and a->>'senderId'=pos->>'senderId' and a->>'receiverId'=pos->>'receiverId' and a->>'currency'=pos->>'currency';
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
create function app_private.settlement_positions_json(p_trip uuid) returns jsonb language sql stable set search_path='' as $$
 select app_private.group_snapshot_json(p_trip)-'groupApplications'-'groupCredits'-'groupCycles'-'edges';
$$;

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
 return (base-'payments')||(snapshot-'edges')||jsonb_build_object('payments',payments,'bilateralEvents',bilateral,'groupEvents',events);
end $$;

create function app_private.mutate_group_core(p_session_hash text,p_key uuid,p_command jsonb,p_scope text)
returns jsonb language plpgsql set search_path='' as $$
declare actor app_private.access_links; v_trip app_private.trip; saved app_private.idempotency_keys; event app_private.group_events;
 op text; v_currency text; allowed text[]; snapshot jsonb; edges jsonb; sources jsonb; reduced jsonb; result jsonb;
 sender uuid; receiver uuid; participant uuid; counterparty uuid; pair_ids uuid[]; starts uuid[]; involved uuid[];
 amount numeric:=0; sender_balance numeric; receiver_balance numeric; pair_net numeric;
 event_id uuid:=gen_random_uuid(); payment_id uuid; paid_on date; v_action text;
begin
 actor:=app_private.require_session(p_session_hash);
 select * into v_trip from app_private.trip where id=actor.trip_id for update;
 actor:=app_private.require_session(p_session_hash);
 if p_scope not in ('group','bilateral') or p_key is null or p_command is null or jsonb_typeof(p_command)<>'object' or octet_length(p_command::text)>4096 then raise exception using errcode='22023',message='invalid_payment_command'; end if;
 select * into saved from app_private.idempotency_keys where actor_link_id=actor.id and scope=p_scope and key=p_key;
 if found then
  if saved.request<>p_command then raise exception using errcode='23505',message='idempotency_conflict'; end if;
  return saved.result;
 end if;
 op:=p_command->>'operation';
 if jsonb_typeof(p_command->'operation') is distinct from 'string' or (p_scope='group' and op not in ('group-settle','group-consolidate','group-deny')) or (p_scope='bilateral' and (op<>'settle' or p_command->>'kind' is distinct from 'net')) then raise exception using errcode='22023',message='invalid_payment_command'; end if;
 allowed:=case op when 'group-settle' then array['operation','senderId','receiverId','currency','amountMinor','paidOn','expectedLedgerVersion']
  when 'group-consolidate' then array['operation','currency','expectedLedgerVersion']
  when 'group-deny' then array['operation','id','expectedPaymentVersion','expectedLedgerVersion']
  else array['operation','participantId','counterpartyId','kind','currency','paidOn','expectedLedgerVersion','expectedAmountMinor'] end;
 if exists(select 1 from jsonb_object_keys(p_command) k(key) where not(key=any(allowed))) or jsonb_typeof(p_command->'expectedLedgerVersion') is distinct from 'number'
  or (p_command->>'expectedLedgerVersion') !~ '^(0|[1-9][0-9]{0,15})$' or (p_command->>'expectedLedgerVersion')::numeric>9007199254740991 then raise exception using errcode='22023',message='invalid_payment_command'; end if;
 if (p_command->>'expectedLedgerVersion')::numeric<>v_trip.ledger_version or v_trip.ledger_version=9007199254740991 then raise exception using errcode='40001',message='ledger_version_conflict'; end if;
 if op='group-deny' then
  if jsonb_typeof(p_command->'id') is distinct from 'string' or (p_command->>'id') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
   or jsonb_typeof(p_command->'expectedPaymentVersion') is distinct from 'number' or (p_command->>'expectedPaymentVersion') !~ '^[1-9][0-9]{0,9}$' or (p_command->>'expectedPaymentVersion')::numeric>2147483647 then raise exception using errcode='22023',message='invalid_payment_command'; end if;
  select * into event from app_private.group_events where trip_id=v_trip.id and id=(p_command->>'id')::uuid for update;
  if not found then raise exception using errcode='22023',message='invalid_group_event'; end if;
  if actor.role<>'admin' and ((event.amount_minor>0 and actor.participant_id is distinct from event.receiver_id) or (event.amount_minor=0 and not(actor.participant_id=any(event.involved_participants)))) then raise exception using errcode='42501',message='payment_forbidden'; end if;
  if event.state<>'confirmed' or event.version=2147483647 or event.version<>(p_command->>'expectedPaymentVersion')::numeric then raise exception using errcode='40001',message='group_version_conflict'; end if;
  if event.payment_id is not null then
   update app_private.payments set state='rejected',version=version+1,rejected_by=actor.id,rejected_at=clock_timestamp(),updated_at=clock_timestamp() where id=event.payment_id and trip_id=v_trip.id and state='confirmed' and version<2147483647;
   if not found then raise exception using errcode='40001',message='group_version_conflict'; end if;
   insert into app_private.payment_audit_events(trip_id,actor_link_id,action,entity_id,ledger_version) values(v_trip.id,actor.id,'payment.reject',event.payment_id,v_trip.ledger_version+1);
  end if;
  update app_private.group_events set state='rejected',version=version+1,rejected_by=actor.id,rejected_at=clock_timestamp() where id=event.id;
  event_id:=event.id; v_action:='group.deny';
 else
  if jsonb_typeof(p_command->'currency') is distinct from 'string' or p_command->>'currency' not in ('PEN','USD') then raise exception using errcode='22023',message='invalid_payment_command'; end if;
  v_currency:=p_command->>'currency';
  if v_trip.configuration_chosen_by is null then raise exception using errcode='55000',message='configuration_required'; end if;
  if v_trip.settlement_mode='consolidated' and v_currency<>'PEN' then raise exception using errcode='22023',message='invalid_payment_command'; end if;
  if p_command ? 'paidOn' then
   if jsonb_typeof(p_command->'paidOn') is distinct from 'string' or p_command->>'paidOn' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception using errcode='22023',message='invalid_payment_date'; end if;
   paid_on:=(p_command->>'paidOn')::date;
   if paid_on<date '2000-01-01' or paid_on>date '2100-12-31' then raise exception using errcode='22023',message='invalid_payment_date'; end if;
  else paid_on:=(clock_timestamp() at time zone 'America/Lima')::date; end if;
  if op='settle' then
   if jsonb_typeof(p_command->'participantId') is distinct from 'string' or jsonb_typeof(p_command->'counterpartyId') is distinct from 'string'
    or (p_command->>'participantId') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' or (p_command->>'counterpartyId') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then raise exception using errcode='22023',message='invalid_payment_command'; end if;
   participant:=(p_command->>'participantId')::uuid; counterparty:=(p_command->>'counterpartyId')::uuid; pair_ids:=array[participant,counterparty];
   if actor.role<>'admin' and actor.participant_id is distinct from participant then raise exception using errcode='42501',message='payment_forbidden'; end if;
   if participant=counterparty or (select count(*) from app_private.participants p where p.trip_id=v_trip.id and p.id=any(pair_ids) and p.active)<>2 then raise exception using errcode='22023',message='invalid_payment_command'; end if;
  end if;
  snapshot:=app_private.group_snapshot_json(v_trip.id); edges:=snapshot->'edges';
  if exists(select 1 from jsonb_array_elements(snapshot->'reconciliationRequired') w where w->>'currency'=v_currency and (pair_ids is null or ((w->>'senderId')::uuid=any(pair_ids) and (w->>'receiverId')::uuid=any(pair_ids)))) then raise exception using errcode='22023',message='payment_reconciliation_required'; end if;
  if exists(select 1 from app_private.payments p where p.trip_id=v_trip.id and p.currency=v_currency and p.state='pending' and (pair_ids is null or (p.sender_id=any(pair_ids) and p.receiver_id=any(pair_ids)))) then raise exception using errcode='40001',message='group_positions_conflict'; end if;
  if op='group-settle' then
   if jsonb_typeof(p_command->'senderId') is distinct from 'string' or jsonb_typeof(p_command->'receiverId') is distinct from 'string'
    or (p_command->>'senderId') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' or (p_command->>'receiverId') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    or jsonb_typeof(p_command->'amountMinor') is distinct from 'string' or p_command->>'amountMinor' !~ '^[1-9][0-9]{0,13}$' then raise exception using errcode='22023',message='invalid_payment_command'; end if;
   sender:=(p_command->>'senderId')::uuid; receiver:=(p_command->>'receiverId')::uuid; amount:=(p_command->>'amountMinor')::numeric;
   if actor.role<>'admin' and actor.participant_id not in (sender,receiver) then raise exception using errcode='42501',message='payment_forbidden'; end if;
   if sender=receiver or (select count(*) from app_private.participants p where p.trip_id=v_trip.id and p.id in (sender,receiver) and p.active)<>2 then raise exception using errcode='22023',message='invalid_payment_command'; end if;
   select coalesce(sum(case when e->>'receiverId'=sender::text then (e->>'remaining')::numeric else 0 end-case when e->>'senderId'=sender::text then (e->>'remaining')::numeric else 0 end),0),coalesce(sum(case when e->>'receiverId'=receiver::text then (e->>'remaining')::numeric else 0 end-case when e->>'senderId'=receiver::text then (e->>'remaining')::numeric else 0 end),0) into sender_balance,receiver_balance from jsonb_array_elements(edges) e where e->>'currency'=v_currency;
   if sender_balance>=0 or receiver_balance<=0 or amount>least(-sender_balance,receiver_balance) then raise exception using errcode='40001',message='group_positions_conflict'; end if;
  elsif op='settle' then
   if (p_command ? 'expectedAmountMinor') and (jsonb_typeof(p_command->'expectedAmountMinor') is distinct from 'string' or p_command->>'expectedAmountMinor' !~ '^(0|[1-9][0-9]{0,13})$') then raise exception using errcode='22023',message='invalid_payment_command'; end if;
   if not(p_command ? 'expectedAmountMinor') and exists(select 1 from jsonb_array_elements(snapshot->'groupCredits') c where c->>'currency'=v_currency and (c->>'senderId')::uuid=any(pair_ids) and (c->>'receiverId')::uuid=any(pair_ids)) then raise exception using errcode='55000',message='group_event_required'; end if;
   select coalesce(sum(case when e->>'senderId'=participant::text then (e->>'remaining')::numeric else -(e->>'remaining')::numeric end),0) into pair_net from jsonb_array_elements(edges) e where e->>'currency'=v_currency and (e->>'senderId')::uuid=any(pair_ids) and (e->>'receiverId')::uuid=any(pair_ids);
   amount:=abs(pair_net);
   if p_command ? 'expectedAmountMinor' and (p_command->>'expectedAmountMinor')::numeric<>amount then raise exception using errcode='40001',message='group_positions_conflict'; end if;
   if amount>99999999999999 then raise exception using errcode='22023',message='invalid_payment'; end if;
   if amount>0 then sender:=case when pair_net>0 then participant else counterparty end; receiver:=case when pair_net>0 then counterparty else participant end; end if;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('expenseId',e.id,'version',e.version,'description',e.description,'spentOn',e.spent_on) order by e.id),'[]'::jsonb) into sources from app_private.expenses e where e.trip_id=v_trip.id and e.state='active' and exists(select 1 from jsonb_array_elements(edges) x where x->>'kind'='expense' and x->>'expenseId'=e.id::text and x->>'currency'=v_currency and (x->>'remaining')::numeric>0 and (pair_ids is null or ((x->>'senderId')::uuid=any(pair_ids) and (x->>'receiverId')::uuid=any(pair_ids))));
  if amount>0 then
   payment_id:=gen_random_uuid();
   edges:=edges||jsonb_build_array(jsonb_build_object('kind','credit','eventId',event_id,'senderId',receiver,'receiverId',sender,'currency',v_currency,'remaining',amount::text));
  end if;
  starts:=case when pair_ids is not null then pair_ids when actor.role='participant' then array[actor.participant_id] when amount>0 then array[sender,receiver] else null end;
  reduced:=app_private.group_reduce(edges,sources,v_currency,starts,pair_ids,event_id);
  select coalesce(array_agg(distinct x order by x),'{}'::uuid[]) into involved from (select value::uuid x from jsonb_array_elements_text(reduced->'participants') union select sender where sender is not null union select receiver where receiver is not null) v;
  if cardinality(involved)=0 then raise exception using errcode='40001',message='group_positions_conflict'; end if;
  insert into app_private.group_events(id,trip_id,kind,payment_id,sender_id,receiver_id,currency,amount_minor,paid_on,created_by,actor_participant_id,created_ledger_version,sources,allocations,involved_participants,pair_participants)
   values(event_id,v_trip.id,case op when 'group-settle' then 'payment' when 'settle' then 'pair' else 'consolidation' end,payment_id,sender,receiver,v_currency,amount::bigint,paid_on,actor.id,actor.participant_id,v_trip.ledger_version+1,sources,reduced->'applications',involved,pair_ids);
  if amount>0 then
   insert into app_private.payments(id,trip_id,sender_id,receiver_id,amount_minor,currency,state,version,created_by,confirmed_by,confirmed_at,group_event_id)
    values(payment_id,v_trip.id,sender,receiver,amount::bigint,v_currency,'confirmed',2,actor.id,actor.id,clock_timestamp(),event_id);
   insert into app_private.payment_audit_events(trip_id,actor_link_id,action,entity_id,ledger_version) values(v_trip.id,actor.id,'payment.register',payment_id,v_trip.ledger_version+1),(v_trip.id,actor.id,'payment.confirm',payment_id,v_trip.ledger_version+1);
  end if;
  v_action:=case op when 'group-settle' then 'group.settle' when 'settle' then 'group.pair' else 'group.consolidate' end;
 end if;
 update app_private.trip set ledger_version=ledger_version+1 where id=v_trip.id;
 insert into app_private.group_audit_events(trip_id,event_id,actor_link_id,action,ledger_version) values(v_trip.id,event_id,actor.id,v_action,v_trip.ledger_version+1);
 result:=app_private.payment_ledger_json(v_trip.id,actor.role='admin')||jsonb_build_object('actor',jsonb_build_object('id',actor.id,'role',actor.role,'participantId',actor.participant_id));
 insert into app_private.idempotency_keys(actor_link_id,scope,key,request,result) values(actor.id,p_scope,p_key,p_command,result);
 return result;
end $$;
create function app_api.mutate_group_payment(p_session_hash text,p_key uuid,p_command jsonb) returns jsonb
language sql security definer set search_path='' as $$ select app_private.mutate_group_core(p_session_hash,p_key,p_command,'group'); $$;

-- Existing application versions must consume current residual claims. A linked
-- group cash record cannot be confirmed/rejected/voided apart from its event.
alter function app_api.mutate_payment(text,uuid,jsonb) set schema app_private;
alter function app_private.mutate_payment(text,uuid,jsonb) rename to mutate_payment_v3;
create function app_api.mutate_payment(p_session_hash text,p_key uuid,p_command jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor app_private.access_links; saved app_private.idempotency_keys; v_trip app_private.trip; snapshot jsonb; ids uuid[]; original jsonb:=p_command; v_result jsonb;
begin
 actor:=app_private.require_session(p_session_hash);
 select * into v_trip from app_private.trip where id=actor.trip_id for update;
 actor:=app_private.require_session(p_session_hash);
 if p_key is null or p_command is null or jsonb_typeof(p_command)<>'object' or octet_length(p_command::text)>16384 then raise exception using errcode='22023',message='invalid_payment_command'; end if;
 select * into saved from app_private.idempotency_keys where actor_link_id=actor.id and scope='payment' and key=p_key;
 if found then
  if saved.request<>p_command then raise exception using errcode='23505',message='idempotency_conflict'; end if;
  return saved.result;
 end if;
 if p_command->>'operation' in ('confirm','reject','void') and exists(select 1 from app_private.payments p where p.trip_id=actor.trip_id and p.id::text=p_command->>'id' and p.group_event_id is not null) then raise exception using errcode='55000',message='group_event_required'; end if;
 if p_command->>'operation'='configure' and exists(select 1 from app_private.group_events e where e.trip_id=actor.trip_id and e.state='confirmed') then
  if p_command->>'mode' is distinct from v_trip.settlement_mode or (v_trip.settlement_mode='consolidated' and (p_command->>'rateNumerator')::numeric*v_trip.rate_denominator is distinct from v_trip.rate_numerator::numeric*(p_command->>'rateDenominator')::numeric) then raise exception using errcode='55000',message='configuration_locked'; end if;
 end if;
 if p_command->>'operation'='register' and not(p_command ? 'expenseIds') and exists(select 1 from app_private.group_events e where e.trip_id=actor.trip_id and e.state='confirmed' and e.currency=p_command->>'currency') then
  snapshot:=app_private.settlement_positions_json(actor.trip_id);
  select coalesce(array_agg((x->>'expenseId')::uuid),'{}'::uuid[]) into ids from jsonb_array_elements(snapshot->'positions') x where x->>'senderId'=p_command->>'senderId' and x->>'receiverId'=p_command->>'receiverId' and x->>'currency'=p_command->>'currency' and (x->>'remainingMinor')::numeric>(x->>'pendingMinor')::numeric;
  if cardinality(ids)=0 or cardinality(ids)>200 then raise exception using errcode='40001',message='group_positions_conflict'; end if;
  p_command:=p_command||jsonb_build_object('expenseIds',to_jsonb(ids));
 end if;
 v_result:=app_private.mutate_payment_v3(p_session_hash,p_key,p_command);
 if original<>p_command then update app_private.idempotency_keys set request=original,result=v_result where actor_link_id=actor.id and scope='payment' and key=p_key; end if;
 return v_result;
end $$;
alter function app_api.mutate_bilateral_payment(text,uuid,jsonb) set schema app_private;
alter function app_private.mutate_bilateral_payment(text,uuid,jsonb) rename to mutate_bilateral_payment_v1;
create function app_api.mutate_bilateral_payment(p_session_hash text,p_key uuid,p_command jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor app_private.access_links; v_result jsonb; saved app_private.idempotency_keys; original jsonb:=p_command; snapshot jsonb; reviewed numeric;
begin
 actor:=app_private.require_session(p_session_hash);
 perform 1 from app_private.trip where id=actor.trip_id for update;
 actor:=app_private.require_session(p_session_hash);
 if p_key is null or p_command is null or jsonb_typeof(p_command)<>'object' or octet_length(p_command::text)>4096 then raise exception using errcode='22023',message='invalid_payment_command'; end if;
 select * into saved from app_private.idempotency_keys where actor_link_id=actor.id and scope='bilateral' and key=p_key;
 if found then
  if saved.request<>p_command then raise exception using errcode='23505',message='idempotency_conflict'; end if;
  return saved.result;
 end if;
 if p_command->>'operation'='deny' and exists(select 1 from app_private.payments p where p.trip_id=actor.trip_id and p.id::text=p_command->>'id' and p.group_event_id is not null) then raise exception using errcode='55000',message='group_event_required'; end if;
 if p_command->>'operation'='settle' and p_command->>'kind'='net' and exists(select 1 from app_private.group_events e where e.trip_id=actor.trip_id and e.state='confirmed' and e.currency=p_command->>'currency') then return app_private.mutate_group_core(p_session_hash,p_key,p_command,'bilateral'); end if;
 if p_command ? 'expectedAmountMinor' then
  if p_command->>'operation' is distinct from 'settle' or p_command->>'kind' is distinct from 'net' or jsonb_typeof(p_command->'expectedAmountMinor') is distinct from 'string' or p_command->>'expectedAmountMinor' !~ '^(0|[1-9][0-9]{0,13})$' then raise exception using errcode='22023',message='invalid_payment_command'; end if;
  snapshot:=app_private.settlement_positions_json(actor.trip_id);
  select abs(coalesce(sum(case when p->>'senderId'=p_command->>'participantId' then (p->>'remainingMinor')::numeric else -(p->>'remainingMinor')::numeric end),0)) into reviewed from jsonb_array_elements(snapshot->'positions') p where p->>'currency'=p_command->>'currency' and p->>'senderId' in (p_command->>'participantId',p_command->>'counterpartyId') and p->>'receiverId' in (p_command->>'participantId',p_command->>'counterpartyId');
  if reviewed<>(p_command->>'expectedAmountMinor')::numeric then raise exception using errcode='40001',message='group_positions_conflict'; end if;
  p_command:=p_command-'expectedAmountMinor';
 end if;
 v_result:=app_private.mutate_bilateral_payment_v1(p_session_hash,p_key,p_command);
 if original<>p_command then update app_private.idempotency_keys set request=original,result=v_result where actor_link_id=actor.id and scope='bilateral' and key=p_key; end if;
 return v_result;
end $$;

-- Immutable review payloads and durable one-to-one links are checked in the DB.
create function app_private.protect_group_event() returns trigger language plpgsql set search_path='' as $$
begin
 if (to_jsonb(new)-'state'-'version'-'rejected_by'-'rejected_at') is distinct from (to_jsonb(old)-'state'-'version'-'rejected_by'-'rejected_at') or old.state<>'confirmed' or new.state<>'rejected' or new.version<>old.version+1 then raise exception using errcode='23514',message='immutable_group_event'; end if;
 return new;
end $$;
create trigger group_review_immutable before update on app_private.group_events for each row execute function app_private.protect_group_event();
create function app_private.check_group_effects() returns trigger language plpgsql security definer set search_path='' as $$
declare event app_private.group_events; cash app_private.payments; event_id uuid;
begin
 if tg_table_name='group_events' then
  event_id:=coalesce(new.id,old.id);
 else
  event_id:=coalesce(new.group_event_id,old.group_event_id);
 end if;
 if event_id is null then return null; end if;
 select * into event from app_private.group_events where id=event_id;
 if not found then raise exception using errcode='23514',message='invalid_group_event_link'; end if;
 if event.amount_minor=0 then
  if exists(select 1 from app_private.payments where group_event_id=event.id) then raise exception using errcode='23514',message='invalid_group_cash'; end if;
 else
  select * into cash from app_private.payments where id=event.payment_id;
  if not found or cash.group_event_id is distinct from event.id or cash.trip_id<>event.trip_id or cash.sender_id<>event.sender_id or cash.receiver_id<>event.receiver_id or cash.amount_minor<>event.amount_minor or cash.currency<>event.currency or cash.state<>event.state or cash.expense_allocations<>'[]'::jsonb or cash.bilateral_event_id is not null then raise exception using errcode='23514',message='invalid_group_cash'; end if;
 end if;
 if exists(select 1 from unnest(event.involved_participants) as member(participant_id) where not exists(select 1 from app_private.participants p where p.trip_id=event.trip_id and p.id=member.participant_id)) then raise exception using errcode='23514',message='invalid_group_participant'; end if;
 return null;
end $$;
create constraint trigger group_event_effects after insert or update or delete on app_private.group_events deferrable initially deferred for each row execute function app_private.check_group_effects();
create constraint trigger group_payment_effects after insert or update or delete on app_private.payments deferrable initially deferred for each row execute function app_private.check_group_effects();
revoke all on app_private.group_events,app_private.group_audit_events from public,cusco_bff;
revoke all on function app_private.group_cycle(jsonb,jsonb,text,uuid[],uuid[]),app_private.group_reduce(jsonb,jsonb,text,uuid[],uuid[],uuid),app_private.group_snapshot_json(uuid),app_private.mutate_group_core(text,uuid,jsonb,text),app_private.protect_group_event(),app_private.check_group_effects(),app_private.settlement_positions_json_bilateral(uuid),app_private.settlement_positions_json(uuid),app_private.settlement_positions_json_v1(uuid),app_private.payment_ledger_json(uuid,boolean),app_private.mutate_payment_v3(text,uuid,jsonb),app_private.mutate_bilateral_payment_v1(text,uuid,jsonb) from public,cusco_bff;
revoke all on function app_api.mutate_group_payment(text,uuid,jsonb),app_api.mutate_payment(text,uuid,jsonb),app_api.mutate_bilateral_payment(text,uuid,jsonb) from public,cusco_bff;
grant execute on function app_api.mutate_group_payment(text,uuid,jsonb),app_api.mutate_payment(text,uuid,jsonb),app_api.mutate_bilateral_payment(text,uuid,jsonb) to cusco_bff;
commit;
