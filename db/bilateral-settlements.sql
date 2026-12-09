-- Bilateral settlements are an explicitly authorized transition from pending
-- receipts to immediate confirmed receipts plus auditable non-cash offsets.
-- Apply after settlements.sql. Existing payment rows remain unchanged.
begin;
create table app_private.bilateral_events (
 id uuid primary key default gen_random_uuid(),
 trip_id uuid not null references app_private.trip(id),
 participant_id uuid not null, counterparty_id uuid not null,
 currency text not null check(currency in ('PEN','USD')),
 kind text not null check(kind in ('expense','net')),
 expense_id uuid, payment_id uuid unique,
 sender_id uuid, receiver_id uuid,
 amount_minor bigint not null check(amount_minor between 0 and 99999999999999),
 offset_minor numeric(30,0) not null check(offset_minor>=0),
 paid_on date not null check(paid_on between date '2000-01-01' and date '2100-12-31'),
 state text not null default 'confirmed' check(state in ('confirmed','rejected')),
 version integer not null default 1 check(version>0),
 created_by uuid not null, rejected_by uuid,
 created_at timestamptz not null default clock_timestamp(), rejected_at timestamptz,
 foreign key(trip_id,participant_id) references app_private.participants(trip_id,id),
 foreign key(trip_id,counterparty_id) references app_private.participants(trip_id,id),
 foreign key(trip_id,sender_id) references app_private.participants(trip_id,id),
 foreign key(trip_id,receiver_id) references app_private.participants(trip_id,id),
 foreign key(trip_id,expense_id) references app_private.expenses(trip_id,id),
 foreign key(trip_id,payment_id) references app_private.payments(trip_id,id) deferrable initially deferred,
 foreign key(trip_id,created_by) references app_private.access_links(trip_id,id),
 foreign key(trip_id,rejected_by) references app_private.access_links(trip_id,id),
 unique(trip_id,id),
 check(participant_id<>counterparty_id),
 check(amount_minor=0 or ((sender_id=participant_id and receiver_id=counterparty_id) or (sender_id=counterparty_id and receiver_id=participant_id))),
 check(amount_minor>0 or offset_minor>0),
 check((kind='expense' and expense_id is not null and offset_minor=0) or (kind='net' and expense_id is null)),
 check((amount_minor=0 and payment_id is null and sender_id is null and receiver_id is null)
  or (amount_minor>0 and payment_id is not null and sender_id is not null and receiver_id is not null and sender_id<>receiver_id)),
 check((state='confirmed' and rejected_by is null and rejected_at is null)
  or (state='rejected' and rejected_by is not null and rejected_at is not null))
);
create index bilateral_events_trip_idx on app_private.bilateral_events(trip_id,state);
create index bilateral_events_actor_idx on app_private.bilateral_events(created_by);
create index bilateral_events_rejector_idx on app_private.bilateral_events(rejected_by);
create index bilateral_events_expense_idx on app_private.bilateral_events(expense_id);
alter table app_private.payments add column bilateral_event_id uuid unique
 references app_private.bilateral_events(id);
create table app_private.bilateral_allocations (
 event_id uuid not null references app_private.bilateral_events(id),
 trip_id uuid not null,
 expense_id uuid not null,
 sender_id uuid not null, receiver_id uuid not null,
 currency text not null check(currency in ('PEN','USD')),
 component text not null check(component in ('cash','offset')),
 amount_minor numeric(30,0) not null check(amount_minor>0),
 primary key(event_id,expense_id,sender_id,receiver_id,component),
 foreign key(trip_id,event_id) references app_private.bilateral_events(trip_id,id),
 foreign key(trip_id,expense_id) references app_private.expenses(trip_id,id),
 foreign key(trip_id,sender_id) references app_private.participants(trip_id,id),
 foreign key(trip_id,receiver_id) references app_private.participants(trip_id,id),
 check(sender_id<>receiver_id)
);
create index bilateral_allocations_expense_idx on app_private.bilateral_allocations(trip_id,expense_id);
create index bilateral_allocations_sender_idx on app_private.bilateral_allocations(trip_id,sender_id);
create index bilateral_allocations_receiver_idx on app_private.bilateral_allocations(trip_id,receiver_id);
create table app_private.bilateral_audit_events (
 id uuid primary key default gen_random_uuid(),
 trip_id uuid not null references app_private.trip(id),
 event_id uuid not null references app_private.bilateral_events(id),
 actor_link_id uuid not null references app_private.access_links(id),
 action text not null check(action in ('bilateral.settle','bilateral.deny')),
 ledger_version bigint not null check(ledger_version>0),
 created_at timestamptz not null default clock_timestamp()
);
create index bilateral_audit_trip_idx on app_private.bilateral_audit_events(trip_id,created_at);
create index bilateral_audit_event_idx on app_private.bilateral_audit_events(event_id);
create index bilateral_audit_actor_idx on app_private.bilateral_audit_events(actor_link_id);
alter table app_private.bilateral_events enable row level security;
alter table app_private.bilateral_allocations enable row level security;
alter table app_private.bilateral_audit_events enable row level security;

-- A rejection can now follow a confirmed receipt. Retain its confirmation
-- identity/time as history, while state='rejected' removes all financial effect.
-- Pending->rejected rows still have NULL confirmation metadata as before.
do $$ declare c record; begin
 for c in select conname from pg_constraint where conrelid='app_private.payments'::regclass
  and contype='c' and pg_get_constraintdef(oid) like '%state%' and pg_get_constraintdef(oid) like '%void_reason%' loop
  execute format('alter table app_private.payments drop constraint %I',c.conname);
 end loop;
end $$;
alter table app_private.payments add constraint payments_state_history_check check (
 (state='pending' and confirmed_by is null and rejected_by is null and voided_by is null and void_reason is null) or
 (state='confirmed' and confirmed_by is not null and rejected_by is null and voided_by is null and void_reason is null) or
 (state='rejected' and rejected_by is not null and voided_by is null and void_reason is null) or
 (state='voided' and confirmed_by is not null and rejected_by is null and voided_by is not null
  and void_reason is not null and length(btrim(void_reason)) between 1 and 500)
);

-- Preserve the cash-attribution implementation and overlay non-cash effects.
alter function app_private.settlement_positions_json(uuid) rename to settlement_positions_json_v1;
create function app_private.settlement_positions_json(p_trip uuid) returns jsonb
language plpgsql stable set search_path='' as $$
declare snapshot jsonb; positions jsonb; warnings jsonb; effect record; pos jsonb; idx integer; found_idx integer; free_minor numeric; confirmed numeric;
begin
 snapshot:=app_private.settlement_positions_json_v1(p_trip);
 positions:=snapshot->'positions'; warnings:=snapshot->'reconciliationRequired';
 for effect in select a.* from app_private.bilateral_allocations a
  join app_private.bilateral_events e on e.id=a.event_id
  where a.trip_id=p_trip and a.component='offset' and e.state='confirmed'
  order by e.created_at,e.id,a.expense_id,a.sender_id,a.receiver_id
 loop
  found_idx:=-1;
  for idx in 0..jsonb_array_length(positions)-1 loop
   pos:=positions->idx;
   if pos->>'expenseId'=effect.expense_id::text and pos->>'senderId'=effect.sender_id::text
    and pos->>'receiverId'=effect.receiver_id::text and pos->>'currency'=effect.currency then found_idx:=idx; exit; end if;
  end loop;
  if found_idx<0 then
   warnings:=warnings||jsonb_build_array(jsonb_build_object('senderId',effect.sender_id,'receiverId',effect.receiver_id,'currency',effect.currency,'amountMinor',effect.amount_minor::text));
  else
   pos:=positions->found_idx;
   free_minor:=greatest(0,(pos->>'amountMinor')::numeric-(pos->>'confirmedMinor')::numeric-(pos->>'pendingMinor')::numeric);
   confirmed:=(pos->>'confirmedMinor')::numeric+effect.amount_minor;
   positions:=jsonb_set(positions,array[found_idx::text,'confirmedMinor'],to_jsonb(confirmed::text));
   positions:=jsonb_set(positions,array[found_idx::text,'remainingMinor'],to_jsonb(greatest(0,(pos->>'amountMinor')::numeric-confirmed)::text));
   if effect.amount_minor>free_minor then
    warnings:=warnings||jsonb_build_array(jsonb_build_object('senderId',effect.sender_id,'receiverId',effect.receiver_id,'currency',effect.currency,'amountMinor',(effect.amount_minor-free_minor)::text));
   end if;
  end if;
 end loop;
 return jsonb_build_object('positions',positions,'reconciliationRequired',warnings);
end $$;

alter function app_private.payment_ledger_json(uuid,boolean) rename to payment_ledger_json_v2;
create function app_private.payment_ledger_json(p_trip uuid,p_admin boolean) returns jsonb
language sql stable set search_path='' as $$
 select (app_private.payment_ledger_json_v2(p_trip,p_admin)-'payments'-'positions'-'reconciliationRequired')
  || app_private.settlement_positions_json(p_trip)
  || jsonb_build_object('payments',(
   select coalesce(jsonb_agg(item.value||jsonb_build_object(
    'bilateralEventId',p.bilateral_event_id,
    'paidOn',coalesce(e.paid_on,(p.created_at at time zone 'America/Lima')::date),
    'createdAt',p.created_at,
    'confirmedBy',case when p.state='rejected' then null else p.confirmed_by end,
    'originalConfirmedBy',case when p.state='rejected' then p.confirmed_by else null end,
    'originalConfirmedAt',case when p.state='rejected' then p.confirmed_at else null end) order by item.ordinality),'[]'::jsonb)
   from jsonb_array_elements(app_private.payment_ledger_json_v2(p_trip,p_admin)->'payments') with ordinality as item(value,ordinality)
   join app_private.payments p on p.id=(item.value->>'id')::uuid and p.trip_id=p_trip
   left join app_private.bilateral_events e on e.id=p.bilateral_event_id),
   'bilateralEvents',(select coalesce(jsonb_agg(jsonb_build_object(
    'id',e.id,'paymentId',e.payment_id,'participantId',e.participant_id,'counterpartyId',e.counterparty_id,
    'currency',e.currency,'kind',e.kind,'expenseId',e.expense_id,'state',e.state,'version',e.version,
    'paidOn',e.paid_on,'createdAt',e.created_at,'senderId',e.sender_id,'receiverId',e.receiver_id,
    'amountMinor',e.amount_minor::text,'offsetMinor',e.offset_minor::text,
    'allocations',(select coalesce(jsonb_agg(jsonb_build_object('expenseId',a.expense_id,'senderId',a.sender_id,
     'receiverId',a.receiver_id,'amountMinor',a.total::text) order by a.expense_id,a.sender_id,a.receiver_id),'[]'::jsonb)
     from (select expense_id,sender_id,receiver_id,sum(amount_minor) as total
      from app_private.bilateral_allocations where event_id=e.id group by expense_id,sender_id,receiver_id) a)
   ) order by e.created_at,e.id),'[]'::jsonb) from app_private.bilateral_events e where e.trip_id=p_trip));
$$;
create or replace function app_api.payment_context(p_session_hash text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor app_private.access_links;
begin
 actor:=app_private.require_session(p_session_hash);
 perform 1 from app_private.trip where id=actor.trip_id for share;
 actor:=app_private.require_session(p_session_hash);
 return app_private.payment_ledger_json(actor.trip_id,actor.role='admin')
  || jsonb_build_object('actor',jsonb_build_object('id',actor.id,'role',actor.role,'participantId',actor.participant_id));
end $$;

create function app_api.mutate_bilateral_payment(p_session_hash text,p_key uuid,p_command jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 actor app_private.access_links; v_trip app_private.trip; saved app_private.idempotency_keys;
 event app_private.bilateral_events; payment app_private.payments;
 op text; kind text; currency text; participant uuid; counterparty uuid; expense uuid; target uuid;
 sender uuid; receiver uuid; cash numeric; common numeric; forward numeric:=0; reverse numeric:=0;
 allocation jsonb; allocations jsonb:='[]'::jsonb; cash_allocations jsonb:='[]'::jsonb;
 positions jsonb; snapshot jsonb; pos jsonb; amount numeric; take numeric; left_offset numeric;
 paid_on date; event_id uuid; payment_id uuid; result jsonb; allowed text[];
begin
 actor:=app_private.require_session(p_session_hash);
 select * into v_trip from app_private.trip where id=actor.trip_id for update;
 actor:=app_private.require_session(p_session_hash);
 if p_key is null or p_command is null or jsonb_typeof(p_command)<>'object' or octet_length(p_command::text)>4096 then
  raise exception using errcode='22023',message='invalid_payment_command';
 end if;
 select * into saved from app_private.idempotency_keys where actor_link_id=actor.id and scope='bilateral' and key=p_key;
 if found then
  if saved.request<>p_command then raise exception using errcode='23505',message='idempotency_conflict'; end if;
  return saved.result;
 end if;
 op:=p_command->>'operation';
 if jsonb_typeof(p_command->'operation') is distinct from 'string' or op not in ('settle','deny') then
  raise exception using errcode='22023',message='invalid_payment_command';
 end if;
 allowed:=case when op='settle' then array['operation','participantId','counterpartyId','currency','kind','expenseId','paidOn','expectedLedgerVersion']
  else array['operation','id','expectedPaymentVersion','expectedLedgerVersion'] end;
 if exists(select 1 from jsonb_object_keys(p_command) k(key) where not(key=any(allowed)))
  or jsonb_typeof(p_command->'expectedLedgerVersion') is distinct from 'number'
  or (p_command->>'expectedLedgerVersion') !~ '^(0|[1-9][0-9]{0,15})$'
  or (p_command->>'expectedLedgerVersion')::numeric>9007199254740991 then
  raise exception using errcode='22023',message='invalid_payment_command';
 end if;
 if (p_command->>'expectedLedgerVersion')::numeric<>v_trip.ledger_version or v_trip.ledger_version=9007199254740991 then
  raise exception using errcode='40001',message='ledger_version_conflict';
 end if;
 if op='settle' then
  if jsonb_typeof(p_command->'participantId') is distinct from 'string'
   or jsonb_typeof(p_command->'counterpartyId') is distinct from 'string'
   or (p_command->>'participantId') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
   or (p_command->>'counterpartyId') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
   or jsonb_typeof(p_command->'kind') is distinct from 'string' or p_command->>'kind' not in ('net','expense')
   or jsonb_typeof(p_command->'currency') is distinct from 'string' or p_command->>'currency' not in ('PEN','USD') then
   raise exception using errcode='22023',message='invalid_payment_command';
  end if;
  participant:=(p_command->>'participantId')::uuid; counterparty:=(p_command->>'counterpartyId')::uuid;
  kind:=p_command->>'kind'; currency:=p_command->>'currency';
  if actor.role<>'admin' and actor.participant_id is distinct from participant then
   raise exception using errcode='42501',message='payment_forbidden';
  end if;
  if participant=counterparty or (select count(*) from app_private.participants where trip_id=v_trip.id and id in (participant,counterparty) and active)<>2
   or (v_trip.settlement_mode='consolidated' and currency<>'PEN') then
   raise exception using errcode='22023',message='invalid_payment';
  end if;
  if v_trip.configuration_chosen_by is null then raise exception using errcode='55000',message='configuration_required'; end if;
  paid_on:=(clock_timestamp() at time zone 'America/Lima')::date;
  if p_command ? 'paidOn' then
   if jsonb_typeof(p_command->'paidOn') is distinct from 'string' or (p_command->>'paidOn') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    raise exception using errcode='22023',message='invalid_payment_date';
   end if;
   paid_on:=(p_command->>'paidOn')::date;
  end if;
  if paid_on not between date '2000-01-01' and date '2100-12-31' then raise exception using errcode='22023',message='invalid_payment_date'; end if;
  if kind='expense' then
   if jsonb_typeof(p_command->'expenseId') is distinct from 'string' or (p_command->>'expenseId') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
    raise exception using errcode='22023',message='invalid_payment_selection';
   end if;
   expense:=(p_command->>'expenseId')::uuid;
  elsif p_command ? 'expenseId' then raise exception using errcode='22023',message='invalid_payment_selection'; end if;
  snapshot:=app_private.settlement_positions_json(v_trip.id);
  if exists(select 1 from jsonb_array_elements(snapshot->'reconciliationRequired') warning
   where warning->>'currency'=currency and ((warning->>'senderId'=participant::text and warning->>'receiverId'=counterparty::text)
    or (warning->>'senderId'=counterparty::text and warning->>'receiverId'=participant::text))) then
   raise exception using errcode='22023',message='payment_reconciliation_required';
  end if;
  positions:='[]'::jsonb;
  for pos in select value from jsonb_array_elements(snapshot->'positions') loop
   if pos->>'currency'=currency and ((pos->>'senderId'=participant::text and pos->>'receiverId'=counterparty::text)
    or (pos->>'senderId'=counterparty::text and pos->>'receiverId'=participant::text))
    and (kind='net' or pos->>'expenseId'=expense::text) and (pos->>'remainingMinor')::numeric>0 then
    if (pos->>'pendingMinor')::numeric>0 then raise exception using errcode='40001',message='payment_positions_conflict'; end if;
    positions:=positions||jsonb_build_array(pos);
    if pos->>'senderId'=participant::text then forward:=forward+(pos->>'remainingMinor')::numeric;
    else reverse:=reverse+(pos->>'remainingMinor')::numeric; end if;
   end if;
  end loop;
  if forward+reverse=0 or (kind='expense' and jsonb_array_length(positions)<>1) then
   raise exception using errcode='40001',message='payment_positions_conflict';
  end if;
  common:=case when kind='net' then least(forward,reverse) else 0 end;
  cash:=abs(forward-reverse);
  if cash>99999999999999 then raise exception using errcode='22023',message='invalid_payment'; end if;
  if forward>reverse then sender:=participant; receiver:=counterparty;
  elsif reverse>forward then sender:=counterparty; receiver:=participant; end if;
  -- Allocate compensation oldest-first independently in each direction. The
  -- real cash payment covers only what remains on the net debtor side.
  for target in select unnest(array[participant,counterparty]) loop
   left_offset:=common;
   for pos in select value from jsonb_array_elements(positions) where value->>'senderId'=target::text loop
    amount:=(pos->>'remainingMinor')::numeric;
    take:=least(left_offset,amount); left_offset:=left_offset-take;
    if take>0 then allocations:=allocations||jsonb_build_array(jsonb_build_object('expenseId',pos->>'expenseId','senderId',pos->>'senderId','receiverId',pos->>'receiverId','component','offset','amountMinor',take::text)); end if;
    if amount>take then
     allocations:=allocations||jsonb_build_array(jsonb_build_object('expenseId',pos->>'expenseId','senderId',pos->>'senderId','receiverId',pos->>'receiverId','component','cash','amountMinor',(amount-take)::text));
     cash_allocations:=cash_allocations||jsonb_build_array(jsonb_build_object('expenseId',pos->>'expenseId','amountMinor',(amount-take)::text));
    end if;
   end loop;
  end loop;
  if jsonb_array_length(cash_allocations)>200 then raise exception using errcode='22023',message='invalid_payment_selection'; end if;
  event_id:=gen_random_uuid(); if cash>0 then payment_id:=gen_random_uuid(); end if;
  insert into app_private.bilateral_events(id,trip_id,participant_id,counterparty_id,currency,kind,expense_id,payment_id,sender_id,receiver_id,amount_minor,offset_minor,paid_on,created_by)
   values(event_id,v_trip.id,participant,counterparty,currency,kind,expense,payment_id,sender,receiver,cash::bigint,common,paid_on,actor.id);
  if cash>0 then
   insert into app_private.payments(id,trip_id,sender_id,receiver_id,amount_minor,currency,state,created_by,confirmed_by,confirmed_at,expense_allocations,bilateral_event_id)
    values(payment_id,v_trip.id,sender,receiver,cash::bigint,currency,'confirmed',actor.id,actor.id,clock_timestamp(),cash_allocations,event_id);
  end if;
  for allocation in select value from jsonb_array_elements(allocations) loop
   insert into app_private.bilateral_allocations(event_id,trip_id,expense_id,sender_id,receiver_id,currency,component,amount_minor)
    values(event_id,v_trip.id,(allocation->>'expenseId')::uuid,(allocation->>'senderId')::uuid,(allocation->>'receiverId')::uuid,currency,allocation->>'component',(allocation->>'amountMinor')::numeric);
  end loop;
 else
  if jsonb_typeof(p_command->'id') is distinct from 'string' or (p_command->>'id') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
   or jsonb_typeof(p_command->'expectedPaymentVersion') is distinct from 'number'
   or (p_command->>'expectedPaymentVersion') !~ '^[1-9][0-9]{0,9}$' then raise exception using errcode='22023',message='invalid_payment'; end if;
  target:=(p_command->>'id')::uuid;
  select e.* into event from app_private.bilateral_events e where e.trip_id=v_trip.id and (e.id=target or e.payment_id=target) for update;
  if found then
   event_id:=event.id; payment_id:=event.payment_id;
   if actor.role<>'admin' and ((event.amount_minor>0 and actor.participant_id is distinct from event.receiver_id)
    or (event.amount_minor=0 and actor.participant_id is distinct from event.participant_id and actor.participant_id is distinct from event.counterparty_id)) then
    raise exception using errcode='42501',message='payment_forbidden';
   end if;
   if event.state<>'confirmed' or event.version=2147483647 or event.version<>(p_command->>'expectedPaymentVersion')::bigint then
    raise exception using errcode='40001',message='payment_version_conflict';
   end if;
   update app_private.bilateral_events set state='rejected',version=version+1,rejected_by=actor.id,rejected_at=clock_timestamp() where id=event.id;
   if payment_id is not null then
    select * into payment from app_private.payments where id=payment_id and trip_id=v_trip.id for update;
    if not found or payment.state<>'confirmed' or payment.version=2147483647 then raise exception using errcode='40001',message='payment_version_conflict'; end if;
    update app_private.payments set state='rejected',version=version+1,rejected_by=actor.id,rejected_at=clock_timestamp(),updated_at=clock_timestamp() where id=payment.id;
   end if;
  else
   select * into payment from app_private.payments where trip_id=v_trip.id and id=target for update;
   if not found then raise exception using errcode='40001',message='payment_version_conflict'; end if;
   if actor.role<>'admin' and actor.participant_id is distinct from payment.receiver_id then raise exception using errcode='42501',message='payment_forbidden'; end if;
   if payment.state<>'confirmed' or payment.version=2147483647 or payment.version<>(p_command->>'expectedPaymentVersion')::bigint then
    raise exception using errcode='40001',message='payment_version_conflict';
   end if;
   payment_id:=payment.id;
   update app_private.payments set state='rejected',version=version+1,rejected_by=actor.id,rejected_at=clock_timestamp(),updated_at=clock_timestamp() where id=payment.id;
  end if;
 end if;
 update app_private.trip set ledger_version=ledger_version+1 where id=v_trip.id;
 if event_id is not null then
  insert into app_private.bilateral_audit_events(trip_id,event_id,actor_link_id,action,ledger_version)
   values(v_trip.id,event_id,actor.id,'bilateral.'||op,v_trip.ledger_version+1);
 end if;
 if payment_id is not null then
  insert into app_private.payment_audit_events(trip_id,actor_link_id,action,entity_id,ledger_version)
   values(v_trip.id,actor.id,case when op='settle' then 'payment.confirm' else 'payment.reject' end,payment_id,v_trip.ledger_version+1);
 end if;
 result:=app_private.payment_ledger_json(v_trip.id,actor.role='admin')||jsonb_build_object('actor',jsonb_build_object('id',actor.id,'role',actor.role,'participantId',actor.participant_id));
 insert into app_private.idempotency_keys(actor_link_id,scope,key,request,result) values(actor.id,'bilateral',p_key,p_command,result);
 return result;
end $$;

-- Keep the prior wrapper available privately for rollback inspection.
alter function app_api.mutate_payment(text,uuid,jsonb) set schema app_private;
alter function app_private.mutate_payment(text,uuid,jsonb) rename to mutate_payment_v2;
create or replace function app_api.mutate_payment(p_session_hash text,p_key uuid,p_command jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 actor app_private.access_links; saved app_private.idempotency_keys; snapshot jsonb; v_result jsonb;
 positions jsonb; pos jsonb; allocation_json jsonb:='[]'::jsonb; selected_ids uuid[];
 sender uuid; receiver uuid; requested numeric; left_minor numeric; take_minor numeric;
 payment_id uuid; old_ids uuid[]; has_selection boolean; is_receipt boolean;
 current_trip app_private.trip; original_command jsonb:=p_command; settings app_private.trip;
begin
 actor:=app_private.require_session(p_session_hash);
 select * into current_trip from app_private.trip where id=actor.trip_id for update;
 actor:=app_private.require_session(p_session_hash);
 if p_key is null or p_command is null or jsonb_typeof(p_command)<>'object' or octet_length(p_command::text)>16384 then
  raise exception using errcode='22023',message='invalid_payment_command';
 end if;
 select * into saved from app_private.idempotency_keys where actor_link_id=actor.id and scope='payment' and key=p_key;
 if found then
  if saved.request<>p_command then raise exception using errcode='23505',message='idempotency_conflict'; end if;
  return saved.result;
 end if;
 is_receipt:=p_command->>'operation'='receive';
 if is_receipt then
  if exists(select 1 from jsonb_object_keys(p_command) item(key) where key not in ('operation','senderId','receiverId','amountMinor','currency','expenseIds','expectedLedgerVersion')) then
   raise exception using errcode='22023',message='invalid_payment_command';
  end if;
  if not(p_command ? 'expenseIds') then raise exception using errcode='22023',message='invalid_payment_selection'; end if;
  if jsonb_typeof(p_command->'expectedLedgerVersion') is distinct from 'number'
    or (p_command->>'expectedLedgerVersion') !~ '^(0|[1-9][0-9]{0,15})$'
    or (p_command->>'expectedLedgerVersion')::numeric>9007199254740991 then
   raise exception using errcode='22023',message='invalid_ledger_version';
  end if;
 end if;
 -- A linked net payment cannot be reversed separately from its offset event.
 if p_command->>'operation' in ('confirm','reject','void') and exists(
  select 1 from app_private.payments p where p.trip_id=actor.trip_id
   and p.id::text=p_command->>'id' and p.bilateral_event_id is not null) then
  raise exception using errcode='55000',message='bilateral_event_required';
 end if;
 if p_command->>'operation'='configure' and exists(
  select 1 from app_private.bilateral_events e where e.trip_id=actor.trip_id and e.state='confirmed' and e.offset_minor>0) then
  select * into settings from app_private.trip where id=actor.trip_id;
  if p_command->>'mode' is distinct from settings.settlement_mode
   or (settings.settlement_mode='consolidated' and (
    (p_command->>'rateNumerator')::numeric*settings.rate_denominator
     is distinct from settings.rate_numerator::numeric*(p_command->>'rateDenominator')::numeric)) then
   raise exception using errcode='55000',message='configuration_locked';
  end if;
 end if;
 -- Old app versions may still register general payments. Once this pair has
 -- offsets, give those receipts explicit current attribution or fail closed;
 -- never fall back to oldest-first gross obligations already compensated.
 if p_command->>'operation'='register' and not(p_command ? 'expenseIds') and exists(
  select 1 from app_private.bilateral_events e where e.trip_id=actor.trip_id and e.state='confirmed'
   and e.currency=p_command->>'currency' and (
    (e.participant_id::text=p_command->>'senderId' and e.counterparty_id::text=p_command->>'receiverId')
    or (e.participant_id::text=p_command->>'receiverId' and e.counterparty_id::text=p_command->>'senderId'))) then
  snapshot:=app_private.settlement_positions_json(actor.trip_id);
  select coalesce(array_agg((entry.value->>'expenseId')::uuid),'{}'::uuid[]) into selected_ids
   from jsonb_array_elements(snapshot->'positions') as entry(value)
   where entry.value->>'senderId'=p_command->>'senderId' and entry.value->>'receiverId'=p_command->>'receiverId'
    and entry.value->>'currency'=p_command->>'currency'
    and (entry.value->>'remainingMinor')::numeric>(entry.value->>'pendingMinor')::numeric;
  if cardinality(selected_ids)=0 or cardinality(selected_ids)>200 then
   raise exception using errcode='40001',message='payment_positions_conflict';
  end if;
  p_command:=p_command||jsonb_build_object('expenseIds',to_jsonb(selected_ids));
 end if;
 has_selection:=p_command ? 'expenseIds';
 if has_selection then
  if p_command->>'operation' not in ('register','receive') or jsonb_typeof(p_command->'expenseIds') is distinct from 'array'
    or jsonb_array_length(p_command->'expenseIds') not between 1 and 200
    or exists(select 1 from jsonb_array_elements(p_command->'expenseIds') item where jsonb_typeof(item)<>'string' or (item#>>'{}') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$') then
   raise exception using errcode='22023',message='invalid_payment_selection';
  end if;
  select array_agg(value::uuid) into selected_ids from jsonb_array_elements_text(p_command->'expenseIds');
  if cardinality(selected_ids)<>(select count(distinct id) from unnest(selected_ids) id) then
   raise exception using errcode='22023',message='invalid_payment_selection';
  end if;
  if jsonb_typeof(p_command->'senderId') is distinct from 'string' or jsonb_typeof(p_command->'receiverId') is distinct from 'string'
    or (p_command->>'senderId') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    or (p_command->>'receiverId') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
   raise exception using errcode='22023',message='invalid_payment';
  end if;
  sender:=(p_command->>'senderId')::uuid; receiver:=(p_command->>'receiverId')::uuid;
  if actor.role<>'admin' and actor.participant_id is distinct from (case when is_receipt then receiver else sender end) then raise exception using errcode='42501',message='payment_forbidden'; end if;
  if is_receipt then
   if sender=receiver or jsonb_typeof(p_command->'currency') is distinct from 'string' or p_command->>'currency' not in ('PEN','USD')
     or (current_trip.settlement_mode='consolidated' and p_command->>'currency'<>'PEN')
     or (select count(*) from app_private.participants where trip_id=actor.trip_id and id in (sender,receiver) and active)<>2 then
    raise exception using errcode='22023',message='invalid_payment';
   end if;
   if current_trip.configuration_chosen_by is null then raise exception using errcode='55000',message='configuration_required'; end if;
   if (p_command->>'expectedLedgerVersion')::numeric<>current_trip.ledger_version or current_trip.ledger_version=9007199254740991 then
    raise exception using errcode='40001',message='ledger_version_conflict';
   end if;
  end if;
  if jsonb_typeof(p_command->'amountMinor') is distinct from 'string' or (p_command->>'amountMinor') !~ '^[1-9][0-9]{0,13}$' then
   raise exception using errcode='22023',message='invalid_payment';
  end if;
  requested:=(p_command->>'amountMinor')::numeric;
  snapshot:=app_private.settlement_positions_json(actor.trip_id);
  if exists(select 1 from jsonb_array_elements(snapshot->'reconciliationRequired') warning
    where warning->>'currency'=p_command->>'currency' and ((warning->>'senderId'=sender::text and warning->>'receiverId'=receiver::text)
     or (warning->>'senderId'=receiver::text and warning->>'receiverId'=sender::text))) then
   raise exception using errcode='22023',message='payment_reconciliation_required';
  end if;
  positions:=snapshot->'positions';
  if cardinality(selected_ids)<>(select count(*) from jsonb_array_elements(positions) position
    where (position->>'expenseId')::uuid=any(selected_ids) and position->>'senderId'=sender::text
      and position->>'receiverId'=receiver::text and position->>'currency'=p_command->>'currency') then
   raise exception using errcode='22023',message='invalid_payment_selection';
  end if;
  left_minor:=requested;
  for pos in select value from jsonb_array_elements(positions) where (value->>'expenseId')::uuid=any(selected_ids)
    and value->>'senderId'=sender::text and value->>'receiverId'=receiver::text and value->>'currency'=p_command->>'currency'
  loop
   take_minor:=least(left_minor,greatest(0,(pos->>'remainingMinor')::numeric-(pos->>'pendingMinor')::numeric));
   if take_minor>0 then allocation_json:=allocation_json||jsonb_build_array(jsonb_build_object('expenseId',pos->>'expenseId','amountMinor',take_minor::text)); end if;
   left_minor:=left_minor-take_minor;
  end loop;
  if left_minor<>0 then raise exception using errcode='40001',message='payment_positions_conflict'; end if;
 end if;
 if is_receipt then
  -- The actual receiver explicitly attests that the external money was already
  -- received. No sender identity is impersonated and no pending reservation is
  -- bypassed: the allocations above came only from unreserved current debt.
  insert into app_private.payments(trip_id,sender_id,receiver_id,amount_minor,currency,state,version,created_by,confirmed_by,confirmed_at,expense_allocations)
   values(actor.trip_id,sender,receiver,requested::bigint,p_command->>'currency','confirmed',2,actor.id,actor.id,clock_timestamp(),allocation_json)
   returning id into payment_id;
  update app_private.trip set ledger_version=ledger_version+1 where id=actor.trip_id;
  insert into app_private.payment_audit_events(trip_id,actor_link_id,action,entity_id,ledger_version) values
   (actor.trip_id,actor.id,'payment.register',payment_id,current_trip.ledger_version+1),
   (actor.trip_id,actor.id,'payment.confirm',payment_id,current_trip.ledger_version+1);
 else
 select coalesce(array_agg(id),'{}'::uuid[]) into old_ids from app_private.payments where trip_id=actor.trip_id;
 -- The old function revalidates mode, actors, currency, reviewed versions and
 -- idempotency while holding the same trip row lock. Exceptions roll back all.
 v_result:=app_private.mutate_payment_v1(p_session_hash,p_key,p_command-'expenseIds');
 if has_selection then
  select id into payment_id from app_private.payments where trip_id=actor.trip_id and not(id=any(old_ids));
  if payment_id is null then raise exception using errcode='40001',message='payment_positions_conflict'; end if;
  update app_private.payments set expense_allocations=allocation_json where id=payment_id;
 end if;
 end if;
 v_result:=app_private.payment_ledger_json(actor.trip_id,actor.role='admin')||jsonb_build_object('actor',jsonb_build_object('id',actor.id,'role',actor.role,'participantId',actor.participant_id));
 if is_receipt then
  insert into app_private.idempotency_keys(actor_link_id,scope,key,request,result) values(actor.id,'payment',p_key,original_command,v_result);
 else
  update app_private.idempotency_keys set request=original_command,result=v_result where actor_link_id=actor.id and scope='payment' and key=p_key;
 end if;
 return v_result;
end $$;
-- Deferred invariants check both non-cash directions and the one real transfer.
create function app_private.check_bilateral_effects() returns trigger
language plpgsql security definer set search_path='' as $$
declare eid uuid; e app_private.bilateral_events; p app_private.payments; cash numeric; forward numeric; reverse numeric;
begin
 if tg_table_name='bilateral_events' then eid:=new.id;
 elsif tg_table_name='payments' then eid:=new.bilateral_event_id;
 elsif tg_op='DELETE' then eid:=old.event_id;
 else eid:=new.event_id; end if;
 if eid is null then return null; end if;
 select * into e from app_private.bilateral_events where id=eid;
 if not found then return null; end if;
 select coalesce(sum(amount_minor) filter(where component='cash'),0),
  coalesce(sum(amount_minor) filter(where component='offset' and sender_id=e.participant_id),0),
  coalesce(sum(amount_minor) filter(where component='offset' and sender_id=e.counterparty_id),0)
 into cash,forward,reverse from app_private.bilateral_allocations where event_id=e.id;
 if cash<>e.amount_minor or forward<>e.offset_minor or reverse<>e.offset_minor or exists(
  select 1 from app_private.bilateral_allocations a where a.event_id=e.id and (
   a.currency<>e.currency or a.trip_id<>e.trip_id
   or not((a.sender_id=e.participant_id and a.receiver_id=e.counterparty_id)
    or (a.sender_id=e.counterparty_id and a.receiver_id=e.participant_id))
   or (e.kind='expense' and a.expense_id<>e.expense_id)
   or (a.component='cash' and (a.sender_id is distinct from e.sender_id or a.receiver_id is distinct from e.receiver_id)))) then
  raise exception using errcode='23514',message='bilateral_allocation_mismatch';
 end if;
 if e.amount_minor>0 then
  select * into p from app_private.payments where id=e.payment_id;
  if not found or p.trip_id<>e.trip_id or p.bilateral_event_id is distinct from e.id
   or p.amount_minor<>e.amount_minor or p.currency<>e.currency
   or p.sender_id<>e.sender_id or p.receiver_id<>e.receiver_id or p.state<>e.state then
   raise exception using errcode='23514',message='bilateral_cash_mismatch';
  end if;
 elsif exists(select 1 from app_private.payments where bilateral_event_id=e.id) then
  raise exception using errcode='23514',message='bilateral_zero_cash_forbidden';
 end if;
 return null;
end $$;
create constraint trigger bilateral_event_effects after insert or update on app_private.bilateral_events
 deferrable initially deferred for each row execute function app_private.check_bilateral_effects();
create constraint trigger bilateral_allocation_effects after insert or update or delete on app_private.bilateral_allocations
 deferrable initially deferred for each row execute function app_private.check_bilateral_effects();
create constraint trigger bilateral_cash_effects after insert or update on app_private.payments
 deferrable initially deferred for each row execute function app_private.check_bilateral_effects();

revoke all on app_private.bilateral_events,app_private.bilateral_allocations,app_private.bilateral_audit_events from public,cusco_bff;
revoke all on function app_private.check_bilateral_effects(),app_private.settlement_positions_json(uuid),
 app_private.settlement_positions_json_v1(uuid),app_private.payment_ledger_json(uuid,boolean),
 app_private.payment_ledger_json_v2(uuid,boolean),app_private.mutate_payment_v2(text,uuid,jsonb) from public,cusco_bff;
revoke all on function app_api.mutate_bilateral_payment(text,uuid,jsonb),app_api.mutate_payment(text,uuid,jsonb),app_api.payment_context(text) from public,cusco_bff;
grant execute on function app_api.mutate_bilateral_payment(text,uuid,jsonb),app_api.mutate_payment(text,uuid,jsonb),app_api.payment_context(text) to cusco_bff;
commit;
