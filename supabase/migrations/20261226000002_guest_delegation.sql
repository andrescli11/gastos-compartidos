begin;

-- A space owner may act for participants WITHOUT access that they created.
-- The actor recorded in audit is always the owner, never the guest. Delegation
-- ends by itself as soon as the guest receives a login. Adiós Yacolino has no
-- owner, so its permissions do not change.
create function app_private.manages_participant(p_actor app_private.access_links,p_participant uuid) returns boolean
language sql stable set search_path='' as $$
  select exists(
    select 1 from app_private.trip t
    join app_private.space_members mine on mine.trip_id=t.id and mine.account_id=t.owner_account_id and mine.link_id=p_actor.id
    join app_private.space_members theirs on theirs.trip_id=t.id
    join app_private.access_links l on l.id=theirs.link_id and l.participant_id=p_participant
    join app_private.accounts guest on guest.id=theirs.account_id
    where t.id=p_actor.trip_id and t.space_kind='shared'
      and guest.login_link_id is null and guest.created_by=t.owner_account_id
  );
$$;

-- Extend only the ownership predicates of the established ledger functions.
-- Every replacement must match exactly once: if a deployed definition differs
-- from the reviewed one, the whole migration aborts without changes.
do $patch$
declare item record; source text;
begin
  for item in select * from (values
    ('app_api.mutate_expense(text,uuid,jsonb)',
     'v_existing.payer_id <> v_actor.participant_id)',
     'v_existing.payer_id <> v_actor.participant_id and not app_private.manages_participant(v_actor,v_existing.payer_id))'),
    ('app_api.mutate_expense(text,uuid,jsonb)',
     'v_payer <> v_actor.participant_id)',
     'v_payer <> v_actor.participant_id and not app_private.manages_participant(v_actor,v_payer))'),
    ('app_private.mutate_group_core(text,uuid,jsonb,text)',
     'actor.participant_id is distinct from participant then',
     'actor.participant_id is distinct from participant and not app_private.manages_participant(actor,participant) then'),
    ('app_private.mutate_group_core(text,uuid,jsonb,text)',
     '(event.amount_minor>0 and actor.participant_id is distinct from event.receiver_id)',
     '(event.amount_minor>0 and actor.participant_id is distinct from event.receiver_id and not app_private.manages_participant(actor,event.receiver_id))'),
    ('app_private.mutate_group_core(text,uuid,jsonb,text)',
     'not(actor.participant_id=any(event.involved_participants))',
     'not(actor.participant_id=any(event.involved_participants)) and not exists(select 1 from unnest(event.involved_participants) i(person) where app_private.manages_participant(actor,i.person))'),
    ('app_private.mutate_bilateral_payment_v1(text,uuid,jsonb)',
     'actor.participant_id is distinct from participant then',
     'actor.participant_id is distinct from participant and not app_private.manages_participant(actor,participant) then'),
    ('app_private.mutate_bilateral_payment_v1(text,uuid,jsonb)',
     '(event.amount_minor>0 and actor.participant_id is distinct from event.receiver_id)',
     '(event.amount_minor>0 and actor.participant_id is distinct from event.receiver_id and not app_private.manages_participant(actor,event.receiver_id))'),
    ('app_private.mutate_bilateral_payment_v1(text,uuid,jsonb)',
     'actor.participant_id is distinct from event.counterparty_id)',
     'actor.participant_id is distinct from event.counterparty_id and not app_private.manages_participant(actor,event.participant_id) and not app_private.manages_participant(actor,event.counterparty_id))'),
    ('app_private.mutate_bilateral_payment_v1(text,uuid,jsonb)',
     'actor.participant_id is distinct from payment.receiver_id then',
     'actor.participant_id is distinct from payment.receiver_id and not app_private.manages_participant(actor,payment.receiver_id) then'),
    ('app_private.mutate_payment_v1(text,uuid,jsonb)',
     'v_actor.participant_id<>v_payment.receiver_id)',
     'v_actor.participant_id<>v_payment.receiver_id and not app_private.manages_participant(v_actor,v_payment.receiver_id))'),
    ('app_api.space_dashboard(text,date)',
     '''spaceCount'',space_count,',
     '''managed'',exists(select 1 from app_private.accounts g where g.id=account_id and g.login_link_id is null and g.created_by=account.id),''spaceCount'',space_count,')
  ) as patches(target,old_text,new_text)
  loop
    source:=pg_get_functiondef(item.target::regprocedure);
    if (length(source)-length(replace(source,item.old_text,'')))/length(item.old_text)<>1 then
      raise exception 'Unexpected definition of %',item.target;
    end if;
    execute replace(source,item.old_text,item.new_text);
  end loop;
end $patch$;

create or replace function app_api.session_context(p_session_hash text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v_actor app_private.access_links; v_participants jsonb;
begin
  v_actor:=app_private.require_session(p_session_hash);
  select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'displayName',p.display_name)
      || case when app_private.manages_participant(v_actor,p.id) then '{"managed":true}'::jsonb else '{}'::jsonb end
      order by p.id),'[]'::jsonb)
    into v_participants from app_private.participants p where p.trip_id=v_actor.trip_id and p.active;
  return jsonb_build_object('role',v_actor.role,'participantId',v_actor.participant_id,'participants',v_participants);
end $$;

-- Who confirmed is recorded separately from who received the transfer.
alter table app_private.cross_space_settlements add column confirmed_by uuid references app_private.accounts(id);
update app_private.cross_space_settlements set confirmed_by=receiver_id;
alter table app_private.cross_space_settlements alter column confirmed_by set not null;

create or replace function app_api.cross_space_confirm(p_hash text,p_other uuid,p_currency text,p_key uuid,p_review jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare account app_private.accounts; previous app_private.cross_space_settlements; reviewed jsonb;
  receipt uuid; v_version bigint; spot uuid; locked_spaces uuid[]; net numeric; managed boolean;
begin
  account:=app_private.require_account(p_hash);
  if p_key is null or p_review is null or p_other is null or p_other=account.id
    or p_currency is null or p_currency not in ('PEN','USD')
    then raise exception using errcode='22023',message='invalid_settlement'; end if;
  -- Serialize retries and lock affected ledgers in deterministic order.
  perform 1 from app_private.accounts where id=account.id for update;
  select * into previous from app_private.cross_space_settlements
    where confirmed_by=account.id and idempotency_key=p_key;
  if found then
    if p_other not in (previous.payer_id,previous.receiver_id) or previous.currency<>p_currency
      or app_private.cross_space_overview(previous.allocations)<>p_review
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
  net:=(reviewed->>'netMinor')::numeric;
  -- Only the creator of a creditor without access may confirm on their behalf,
  -- and only while they manage every affected space.
  managed:=exists(select 1 from app_private.accounts where id=p_other and login_link_id is null and created_by=account.id)
    and not exists(select 1 from app_private.trip where id=any(locked_spaces) and owner_account_id is distinct from account.id);
  if net=0 or (net<0 and not managed) or (reviewed->>'blocked')::boolean or net is distinct from
    (select sum((leg->>'amountMinor')::numeric * case when (leg->>'receivable')::boolean then 1 else -1 end)
      from jsonb_array_elements(reviewed->'parts') leg)
    then raise exception using errcode='42501',message='settlement_forbidden'; end if;
  insert into app_private.cross_space_settlements(payer_id,receiver_id,currency,amount_minor,allocations,idempotency_key,confirmed_by)
    values(case when net>0 then p_other else account.id end,case when net>0 then account.id else p_other end,
      p_currency,abs(net),reviewed,p_key,account.id) returning id into receipt;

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
create unique index cross_space_confirmation_key on app_private.cross_space_settlements(confirmed_by,idempotency_key);

revoke all on function app_private.manages_participant(app_private.access_links,uuid) from public,cusco_bff;
revoke all on function app_api.session_context(text),app_api.cross_space_confirm(text,uuid,text,uuid,jsonb) from public;
grant execute on function app_api.session_context(text),app_api.cross_space_confirm(text,uuid,text,uuid,jsonb) to cusco_bff;
commit;
