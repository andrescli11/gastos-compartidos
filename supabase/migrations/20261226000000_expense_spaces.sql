begin;

-- Existing trip and membership IDs remain the source of historical attribution.
alter table app_private.trip drop constraint trip_singleton_key;
alter table app_private.trip add column space_kind text not null default 'shared'
  check (space_kind in ('personal','shared'));
update app_private.trip set name='Adiós Yacolino'
where id='00000000-0000-4000-8000-000000000001';

create table app_private.accounts (
  id uuid primary key default gen_random_uuid(),
  display_name text not null check (length(btrim(display_name)) between 1 and 100),
  login_link_id uuid unique references app_private.access_links(id),
  created_by uuid references app_private.accounts(id)
);
alter table app_private.accounts enable row level security;

alter table app_private.trip add column owner_account_id uuid references app_private.accounts(id);
alter table app_private.trip add constraint personal_space_has_owner
  check (space_kind<>'personal' or owner_account_id is not null);
create unique index personal_space_per_account on app_private.trip(owner_account_id)
  where space_kind='personal';

create table app_private.space_members (
  account_id uuid not null references app_private.accounts(id),
  trip_id uuid not null references app_private.trip(id),
  link_id uuid not null unique,
  primary key (account_id,trip_id),
  foreign key (trip_id,link_id) references app_private.access_links(trip_id,id)
);
create index space_members_trip_idx on app_private.space_members(trip_id);
alter table app_private.space_members enable row level security;

-- Scope links are internal identities for permissions and audit. No usable token is issued.
create function app_private.add_space_member(p_space uuid,p_account uuid,p_link uuid default gen_random_uuid())
returns uuid language plpgsql set search_path='' as $$
declare person uuid; title text;
begin
  select display_name into strict title from app_private.accounts where id=p_account;
  insert into app_private.participants(trip_id,display_name) values(p_space,title) returning id into person;
  insert into app_private.access_links(id,trip_id,participant_id,role,token_hash)
    values(p_link,p_space,person,'participant',encode(sha256(uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid())),'hex'));
  insert into app_private.space_members values(p_account,p_space,p_link);
  return p_link;
end $$;

create function app_private.make_personal_space(p_account uuid,p_link uuid default gen_random_uuid())
returns uuid language plpgsql set search_path='' as $$
declare space uuid;
begin
  insert into app_private.trip(name,space_kind,owner_account_id)
    values('Personal','personal',p_account) returning id into space;
  perform app_private.add_space_member(space,p_account,p_link);
  return space;
end $$;

do $$
declare item record; account uuid; legacy constant uuid:='00000000-0000-4000-8000-000000000001'; membership uuid;
begin
  for item in
    select p.id,p.display_name,(
      select l.id from app_private.access_links l left join app_private.pin_credentials c on c.link_id=l.id
      where l.trip_id=p.trip_id and l.participant_id=p.id and l.revoked_at is null
        and (l.expires_at is null or l.expires_at>clock_timestamp())
      order by coalesce(c.enabled,false) desc,l.created_at desc,l.id limit 1
    ) as login
    from app_private.participants p where p.trip_id=legacy
  loop
    insert into app_private.accounts(id,display_name,login_link_id)
      values(item.id,item.display_name,item.login) returning id into account;
    membership:=item.login;
    if membership is null then
      insert into app_private.access_links(trip_id,participant_id,role,token_hash)
        values(legacy,item.id,'participant',encode(sha256(uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid())),'hex'))
        returning id into membership;
    end if;
    insert into app_private.space_members values(account,legacy,membership);
    if item.login is not null then perform app_private.make_personal_space(account); end if;
  end loop;
  for item in select id from app_private.access_links where trip_id=legacy and role='admin' and revoked_at is null
  loop
    insert into app_private.accounts(display_name,login_link_id) values('Administrador',item.id) returning id into account;
    insert into app_private.space_members values(account,legacy,item.id);
    perform app_private.make_personal_space(account);
  end loop;
end $$;

create function app_private.require_unscoped_session(p_hash text) returns app_private.access_links
language plpgsql security definer set search_path = '' as $$
declare v_link app_private.access_links; v_session app_private.sessions;
begin
  select * into v_session from app_private.sessions where token_hash = p_hash for share;
  if not found or v_session.revoked_at is not null or v_session.expires_at <= clock_timestamp() then
    raise exception using errcode = '28000', message = 'invalid_session';
  end if;
  select * into v_link from app_private.access_links where id = v_session.link_id for share;
  if not found or v_link.revoked_at is not null or v_link.version <> v_session.link_version
    or (v_link.expires_at is not null and v_link.expires_at <= clock_timestamp()) then
    raise exception using errcode = '28000', message = 'invalid_session';
  end if;
  if v_link.role = 'participant' then
    perform 1 from app_private.participants where id = v_link.participant_id and active for share;
    if not found then raise exception using errcode = '28000', message = 'invalid_session'; end if;
  end if;
  return v_link;
end $$;

create or replace function app_private.require_session(p_hash text) returns app_private.access_links
language plpgsql security definer set search_path='' as $$
declare anchor app_private.access_links; selected app_private.access_links; scope text;
begin
  anchor:=app_private.require_unscoped_session(p_hash);
  scope:=nullif(current_setting('app.space_id',true),'');
  if scope is null then return anchor; end if;
  select l.* into selected from app_private.accounts a
    join app_private.space_members m on m.account_id=a.id and m.trip_id=scope::uuid
    join app_private.access_links l on l.id=m.link_id
    join app_private.trip t on t.id=m.trip_id
  where a.login_link_id=anchor.id and (t.space_kind='shared' or t.owner_account_id=a.id)
    and l.revoked_at is null and (l.expires_at is null or l.expires_at>clock_timestamp())
  for share of l;
  if not found then raise exception using errcode='42501',message='space_forbidden'; end if;
  if selected.participant_id is not null then
    perform 1 from app_private.participants where id=selected.participant_id and active for share;
    if not found then raise exception using errcode='42501',message='space_forbidden'; end if;
  end if;
  return selected;
end $$;

create function app_private.require_account(p_hash text) returns app_private.accounts
language plpgsql security definer set search_path='' as $$
declare actor app_private.access_links; account app_private.accounts;
begin
  actor:=app_private.require_unscoped_session(p_hash);
  select * into account from app_private.accounts where login_link_id=actor.id;
  if not found then raise exception using errcode='28000',message='invalid_session'; end if;
  return account;
end $$;

-- Use the same remaining expense/credit graph as the production group view.
create function app_private.space_balance_edges(p_trip uuid)
returns table(sender_id uuid,receiver_id uuid,currency text,amount numeric,changed_at timestamptz)
language sql stable set search_path='' as $$
  with snapshot as materialized (select app_private.group_snapshot_json(p_trip) as data),
  edges as (
    select j->>'senderId' as sender,j->>'receiverId' as receiver,j->>'currency' as currency,
      (j->>'remainingMinor')::numeric as amount,e.updated_at as changed_at
    from snapshot cross join lateral jsonb_array_elements(data->'positions') j
    join app_private.expenses e on e.id=(j->>'expenseId')::uuid
    union all
    select j->>'senderId',j->>'receiverId',j->>'currency',(j->>'amountMinor')::numeric,g.created_at
    from snapshot cross join lateral jsonb_array_elements(data->'groupCredits') j
    join app_private.group_events g on g.id=(j->>'eventId')::uuid
    union all
    select j->>'receiverId',j->>'senderId',j->>'currency',(j->>'amountMinor')::numeric,null::timestamptz
    from snapshot cross join lateral jsonb_array_elements(data->'reconciliationRequired') j
  )
  select sender::uuid,receiver::uuid,e.currency,e.amount,greatest(e.changed_at,p.changed_at)
  from edges e left join lateral (
    select max(updated_at) as changed_at from app_private.payments
    where trip_id=p_trip and payments.currency=e.currency and state in ('confirmed','rejected','voided') and
      ((payments.sender_id=e.sender::uuid and payments.receiver_id=e.receiver::uuid) or
       (payments.sender_id=e.receiver::uuid and payments.receiver_id=e.sender::uuid))
  ) p on true;
$$;

create function app_api.space_dashboard(p_hash text,p_month date) returns jsonb
language plpgsql security definer set search_path='' as $$
declare account app_private.accounts; anchor app_private.access_links;
begin
  account:=app_private.require_account(p_hash);
  anchor:=app_private.require_unscoped_session(p_hash);
  return (
    with member as (
      select t.id,t.name,t.space_kind,t.owner_account_id,l.participant_id
      from app_private.space_members m join app_private.trip t on t.id=m.trip_id
      join app_private.access_links l on l.id=m.link_id
      left join app_private.participants p on p.id=l.participant_id
      where m.account_id=account.id and l.revoked_at is null
        and (l.expires_at is null or l.expires_at>clock_timestamp())
        and (l.role='admin' or p.active) and (t.space_kind='shared' or t.owner_account_id=account.id)
    ), own_expenses as (
      select e.id,e.description,e.spent_on,e.currency,e.amount_minor,s.amount_minor as share,m.id as space_id,m.name
      from member m join app_private.expense_splits s on s.trip_id=m.id and s.participant_id=m.participant_id
      join app_private.expenses e on e.id=s.expense_id
      where e.state='active' and e.spent_on>=p_month and e.spent_on<p_month+interval '1 month'
    ), others as (
      select m.id as space_id,l.participant_id,o.account_id,a.display_name
      from member m join app_private.space_members o on o.trip_id=m.id and o.account_id<>account.id
      join app_private.access_links l on l.id=o.link_id join app_private.accounts a on a.id=o.account_id
      where m.space_kind='shared' and l.participant_id is not null
    ), open_rows as (
      select o.account_id,o.display_name,m.id,m.name,leg.currency,
        sum(leg.amount * case when leg.receiver_id=m.participant_id then 1 else -1 end) as amount,
        max(leg.changed_at) as changed_at
      from member m cross join lateral app_private.space_balance_edges(m.id) leg
      join others o on o.space_id=m.id and (
        (leg.sender_id=o.participant_id and leg.receiver_id=m.participant_id) or
        (leg.receiver_id=o.participant_id and leg.sender_id=m.participant_id))
      where m.space_kind='shared'
      group by o.account_id,o.display_name,m.id,m.name,leg.currency
    ), balance as (
      select account_id,display_name,max(changed_at) as last_change,
        coalesce(sum(amount) filter(where currency='PEN'),0) as pen,
        coalesce(sum(amount) filter(where currency='USD'),0) as usd,
        count(distinct id) filter(where amount<>0) as space_count,min(name) filter(where amount<>0) as space_name
      from open_rows group by account_id,display_name
    )
    select jsonb_build_object(
      'admin',anchor.role='admin','displayName',account.display_name,
      'spaces',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'kind',space_kind,
        'owner',coalesce(owner_account_id=account.id,false)) order by (space_kind='personal') desc,
        (id='00000000-0000-4000-8000-000000000001') desc,name,id) from member),'[]'::jsonb),
      'expenses',coalesce((select jsonb_agg(jsonb_build_object('id',id,'spaceId',space_id,'spaceName',name,
        'description',description,'date',spent_on,'currency',currency,'amountMinor',amount_minor::text,
        'shareMinor',share::text) order by spent_on desc,id) from own_expenses),'[]'::jsonb),
      'balances',coalesce((select jsonb_agg(jsonb_build_object('id',account_id,'name',display_name,
        'PEN',trunc(pen)::text,'USD',trunc(usd)::text,'spaceCount',space_count,'spaceName',space_name)
        order by last_change desc,account_id) from balance where pen<>0 or usd<>0),'[]'::jsonb)
    )
  );
end $$;

create function app_api.space_create(p_hash text,p_key uuid,p_name text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare account app_private.accounts; saved app_private.idempotency_keys; spot uuid; result jsonb;
begin
  account:=app_private.require_account(p_hash);
  if p_key is null or p_name is null or length(btrim(p_name)) not between 1 and 80
    then raise exception using errcode='22023',message='invalid_space'; end if;
  perform 1 from app_private.accounts where id=account.id for update;
  select * into saved from app_private.idempotency_keys where actor_link_id=account.login_link_id and scope='space-create' and key=p_key;
  if found then
    if saved.request<>to_jsonb(p_name) then raise exception using errcode='23505',message='idempotency_conflict'; end if;
    return saved.result;
  end if;
  insert into app_private.trip(name,space_kind,owner_account_id) values(btrim(p_name),'shared',account.id) returning id into spot;
  update app_private.trip set configuration_chosen_by=app_private.add_space_member(spot,account.id),
    configuration_chosen_at=clock_timestamp() where id=spot;
  result:=jsonb_build_object('id',spot);
  insert into app_private.idempotency_keys(actor_link_id,scope,key,request,result)
    values(account.login_link_id,'space-create',p_key,to_jsonb(p_name),result);
  return result;
end $$;

create function app_api.space_people(p_hash text,p_space uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare account app_private.accounts;
begin
  account:=app_private.require_account(p_hash);
  if not exists(select 1 from app_private.trip where id=p_space and space_kind='shared' and owner_account_id=account.id)
    then raise exception using errcode='42501',message='space_forbidden'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id',a.id,'name',a.display_name,
    'member',m.link_id is not null,'guest',a.login_link_id is null) order by a.display_name,a.id),'[]'::jsonb)
    from app_private.accounts a left join app_private.space_members m on m.trip_id=p_space and m.account_id=a.id
    left join app_private.pin_credentials c on c.link_id=a.login_link_id
    where m.link_id is not null or c.enabled or (a.login_link_id is null and a.created_by=account.id));
end $$;

create function app_api.space_member_add(p_hash text,p_space uuid,p_person uuid,p_guest text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare account app_private.accounts; person app_private.accounts;
begin
  account:=app_private.require_account(p_hash);
  perform 1 from app_private.trip where id=p_space and space_kind='shared' and owner_account_id=account.id for update;
  if not found then raise exception using errcode='42501',message='space_forbidden'; end if;
  if p_person is null or (p_guest is not null and length(btrim(p_guest)) not between 1 and 100)
    then raise exception using errcode='22023',message='invalid_person'; end if;
  if p_guest is not null then
    insert into app_private.accounts(id,display_name,created_by)
      values(p_person,btrim(p_guest),account.id) on conflict(id) do nothing;
  end if;
  select * into person from app_private.accounts where id=p_person;
  if not found or (person.login_link_id is null and person.created_by is distinct from account.id)
    or (p_guest is not null and (person.created_by is distinct from account.id or person.display_name<>btrim(p_guest)))
    then raise exception using errcode='42501',message='person_forbidden'; end if;
  if not exists (select 1 from app_private.space_members where trip_id=p_space and account_id=person.id) then
    perform app_private.add_space_member(p_space,person.id);
    update app_private.trip set ledger_version=ledger_version+1 where id=p_space;
  end if;
  return jsonb_build_object('ok',true);
end $$;

create function app_api.account_create(p_hash text,p_id uuid,p_name text,p_verifier text,p_encrypted_pin text default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor app_private.access_links; person app_private.accounts; pin app_private.pin_credentials;
begin
  actor:=app_private.require_unscoped_session(p_hash);
  if actor.role<>'admin' then raise exception using errcode='42501',message='admin_required'; end if;
  if p_id is null or p_name is null or length(btrim(p_name)) not between 1 and 100 or p_verifier is null
    or p_verifier !~ '^scrypt1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{86}$'
    then raise exception using errcode='22023',message='invalid_account'; end if;
  insert into app_private.accounts(id,display_name) values(p_id,btrim(p_name)) on conflict(id) do nothing;
  select * into person from app_private.accounts where id=p_id for update;
  if person.login_link_id is not null then
    select * into pin from app_private.pin_credentials where link_id=person.login_link_id and verifier=p_verifier;
    if not found or person.display_name<>btrim(p_name) then raise exception using errcode='23505',message='idempotency_conflict'; end if;
  else
    if person.display_name<>btrim(p_name) then raise exception using errcode='23505',message='idempotency_conflict'; end if;
    perform app_private.make_personal_space(person.id,p_id);
    update app_private.accounts set login_link_id=p_id where id=person.id;
    insert into app_private.pin_credentials(link_id,verifier,encrypted_pin) values(p_id,p_verifier,p_encrypted_pin);
    insert into app_private.pin_audit_events(actor_link_id,target_link_id,action) values(actor.id,p_id,'pin.set');
  end if;
  return jsonb_build_object('id',p_id);
end $$;

create or replace function app_api.list_pin_users(p_session_hash text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor app_private.access_links; result jsonb;
begin
 actor:=app_private.require_session(p_session_hash);
 if actor.role<>'admin' then raise exception using errcode='42501',message='admin_required'; end if;
 select coalesce(jsonb_agg(jsonb_build_object(
   'id',l.id,'displayName',case when l.role='admin' then 'Administrador' else p.display_name end,
   'role',l.role,'version',coalesce(c.version,0),'pinEnabled',coalesce(c.enabled,false),
   'hasPin',c.link_id is not null,'own',l.id=actor.id,
   'hasExportCopy',coalesce(c.enabled,false) and c.encrypted_pin is not null)
   order by l.role desc,p.display_name,l.id),'[]'::jsonb)
 into result from app_private.access_links l
 left join app_private.pin_credentials c on c.link_id=l.id
 left join app_private.participants p on p.id=l.participant_id and p.trip_id=l.trip_id
 where (l.trip_id=actor.trip_id or exists(select 1 from app_private.accounts a where a.login_link_id=l.id)) and l.revoked_at is null
  and (l.expires_at is null or l.expires_at>clock_timestamp()) and (l.role='admin' or p.active);
 return result;
end $$;
create or replace function app_api.manage_pin(p_session_hash text,p_key uuid,p_id uuid,p_expected integer,p_operation text,p_verifier text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor app_private.access_links; target app_private.access_links; credential app_private.pin_credentials; saved app_private.idempotency_keys; command jsonb; result jsonb;
begin
 actor:=app_private.require_session(p_session_hash);
 if actor.role<>'admin' then raise exception using errcode='42501',message='admin_required'; end if;
 if not pg_try_advisory_xact_lock(146146,1) then raise exception using errcode='40001',message='pin_version_conflict'; end if;
 if p_key is null or p_id is null or p_expected is null or p_expected<0 or p_operation is null or p_operation not in ('set','disable') then raise exception using errcode='22023',message='invalid_pin_command'; end if;
 if p_operation='set' and (p_verifier is null or p_verifier !~ '^scrypt1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{86}$') then raise exception using errcode='22023',message='invalid_pin_verifier'; end if;
 if p_operation='disable' and p_verifier is not null then raise exception using errcode='22023',message='invalid_pin_command'; end if;
 command:=jsonb_build_object('id',p_id,'expectedVersion',p_expected,'operation',p_operation,'verifier',p_verifier);
 select * into saved from app_private.idempotency_keys where actor_link_id=actor.id and scope='pin' and key=p_key;
 if found then
  if saved.request<>command then raise exception using errcode='23505',message='idempotency_conflict'; end if;
  return saved.result;
 end if;
 select * into target from app_private.access_links where id=p_id
   and (trip_id=actor.trip_id or exists(select 1 from app_private.accounts a where a.login_link_id=p_id)) for update;
 if not found or target.revoked_at is not null or (target.expires_at is not null and target.expires_at<=clock_timestamp()) then raise exception using errcode='42501',message='pin_forbidden'; end if;
 if target.role='participant' and not exists(select 1 from app_private.participants where id=target.participant_id and trip_id=target.trip_id and active) then raise exception using errcode='42501',message='pin_forbidden'; end if;
 select * into credential from app_private.pin_credentials where link_id=p_id for update;
 if coalesce(credential.version,0)<>p_expected or p_expected=2147483647 or target.version=2147483647 then raise exception using errcode='40001',message='pin_version_conflict'; end if;
 if p_operation='disable' and target.role='admin' and not exists (
  select 1 from app_private.access_links a join app_private.pin_credentials c on c.link_id=a.id and c.enabled
  where a.role='admin' and a.id<>target.id and a.revoked_at is null
    and (a.expires_at is null or a.expires_at>clock_timestamp())
 ) then raise exception using errcode='42501',message='last_admin_pin'; end if;
 if p_operation='disable' and credential.link_id is null then raise exception using errcode='22023',message='pin_not_configured'; end if;
 if p_operation='set' then
  insert into app_private.pin_credentials(link_id,verifier,version,enabled) values(p_id,p_verifier,1,true)
   on conflict(link_id) do update set verifier=excluded.verifier,version=app_private.pin_credentials.version+1,enabled=true,updated_at=clock_timestamp();
 else update app_private.pin_credentials set enabled=false,version=version+1,updated_at=clock_timestamp() where link_id=p_id;
 end if;
 -- Invalidates existing sessions without inverting require_session's session→link lock order.
 update app_private.access_links set version=version+1 where id=p_id;
 insert into app_private.pin_audit_events(actor_link_id,target_link_id,action) values(actor.id,p_id,case when p_operation='set' then 'pin.set' else 'pin.disable' end);
 result:=jsonb_build_object('ok',true,'ownSessionRevoked',actor.id=p_id);
 insert into app_private.idempotency_keys(actor_link_id,scope,key,request,result) values(actor.id,'pin',p_key,command,result);
 return result;
end $$;

create or replace function app_private.refresh_import_review(p_trip uuid,p_rows jsonb) returns jsonb
language plpgsql stable set search_path='' as $$
declare r jsonb; duplicates jsonb; output jsonb:='[]'; dates app_private.trip; warning jsonb; before_warning jsonb;
begin
 select * into dates from app_private.trip where id=p_trip;
 for r in select value from jsonb_array_elements(p_rows) loop
  before_warning:=r->'warnings';
  warning:=coalesce((select jsonb_agg(value) from jsonb_array_elements(r->'warnings') where value not in ('"TRIP_DATES_UNKNOWN"'::jsonb,'"OUTSIDE_TRIP_DATES"'::jsonb)),'[]'::jsonb);
  if dates.start_date is null and dates.owner_account_id is null then
   warning:=warning||'"TRIP_DATES_UNKNOWN"'::jsonb;
  elsif dates.start_date is not null and r->>'spentOn'<>'' and ((r->>'spentOn')<dates.start_date::text or (r->>'spentOn')>dates.end_date::text) then warning:=warning||'"OUTSIDE_TRIP_DATES"'::jsonb; end if;
  if not ((r->'warnings') @> warning and warning @> (r->'warnings')) then r:=r||'{"reviewed":false}'::jsonb; end if;
  r:=r||jsonb_build_object('warnings',warning);
  duplicates:=app_private.import_duplicates(p_trip,r);
  if r->'duplicateExpenseIds' is distinct from duplicates then
   r:=r||'{"reviewed":false,"keepBoth":false}'::jsonb;
  end if;
  r:=r||jsonb_build_object('duplicateExpenseIds',duplicates);
  if (r->>'selected')::boolean and exists(select 1 from jsonb_array_elements(p_rows) other
    where other->>'id'<>r->>'id' and (other->>'selected')::boolean
    and other->>'amountMinor'=r->>'amountMinor' and other->>'currency'=r->>'currency' and other->>'spentOn'=r->>'spentOn') then
   if not (r->'warnings' ? 'DUPLICATE_IN_BATCH') then
    r:=r||jsonb_build_object('warnings',(r->'warnings')||'"DUPLICATE_IN_BATCH"'::jsonb);
   end if;
  else
   r:=r||jsonb_build_object('warnings',coalesce((select jsonb_agg(value) from jsonb_array_elements(r->'warnings') where value<>'"DUPLICATE_IN_BATCH"'::jsonb),'[]'::jsonb));
  end if;
  if not (before_warning @> (r->'warnings') and (r->'warnings') @> before_warning) then r:=r||'{"reviewed":false}'::jsonb; end if;
  output:=output||jsonb_build_array(r);
 end loop;
 return output;
end $$;


create or replace function app_api.manage_pin_with_copy(
 p_session_hash text,p_key uuid,p_id uuid,p_expected integer,
 p_operation text,p_verifier text,p_encrypted_pin text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor app_private.access_links; result jsonb;
begin
 -- Capture identity before manage_pin may invalidate the administrator's own
 -- session. Never try to re-authorize that now-invalid session after mutation.
 actor:=app_private.require_session(p_session_hash);
 if actor.role<>'admin' then raise exception using errcode='42501',message='admin_required'; end if;
 if (p_operation='set' and (p_encrypted_pin is null
   or p_encrypted_pin !~ '^gcm1\$[A-Za-z0-9_-]{16}\$[A-Za-z0-9_-]{4}\$[A-Za-z0-9_-]{22}$'))
   or (p_operation='disable' and p_encrypted_pin is not null) then
  raise exception using errcode='22023',message='invalid_pin_copy';
 end if;
 -- The existing command includes the deterministic verifier, NOT randomized
 -- encryption. Replays with a fresh nonce must not conflict or replace a copy.
 result:=app_api.manage_pin(p_session_hash,p_key,p_id,p_expected,p_operation,p_verifier);
 if p_operation='set' then
  update app_private.pin_credentials c set encrypted_pin=p_encrypted_pin
   from app_private.access_links l
   where c.link_id=p_id and l.id=c.link_id and (l.trip_id=actor.trip_id or exists(select 1 from app_private.accounts a where a.login_link_id=l.id))
    and c.version=p_expected+1 and c.verifier=p_verifier and c.enabled
    and c.encrypted_pin is null;
 end if;
 return result;
end $$;

create or replace function app_api.export_pin_credentials(p_session_hash text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor app_private.access_links; result jsonb;
begin
 actor:=app_private.require_session(p_session_hash);
 if actor.role<>'admin' then raise exception using errcode='42501',message='admin_required'; end if;
 -- Only the BFF may decrypt. NULL copies are deliberately included so an
 -- incomplete workbook cannot silently omit accounts that have never logged in.
 select coalesce(jsonb_agg(jsonb_build_object(
   'id',l.id,'displayName',case when l.role='admin' then 'Administrador' else p.display_name end,
   'role',l.role,'version',c.version,'verifier',c.verifier,'encryptedPin',c.encrypted_pin)
   order by l.role desc,p.display_name,l.id),'[]'::jsonb)
 into result
 from app_private.access_links l join app_private.pin_credentials c on c.link_id=l.id
 left join app_private.participants p on p.id=l.participant_id and p.trip_id=l.trip_id
 where (l.trip_id=actor.trip_id or exists(select 1 from app_private.accounts a where a.login_link_id=l.id)) and c.enabled and l.revoked_at is null
  and (l.expires_at is null or l.expires_at>clock_timestamp())
  and (l.role='admin' or p.active);
 return result;
end $$;

revoke all on app_private.accounts, app_private.space_members from public,cusco_bff;
revoke all on function app_private.add_space_member(uuid,uuid,uuid),app_private.make_personal_space(uuid,uuid),
  app_private.require_unscoped_session(text),app_private.require_session(text),app_private.require_account(text),app_private.space_balance_edges(uuid) from public,cusco_bff;
revoke all on function app_api.space_dashboard(text,date),app_api.space_create(text,uuid,text),
  app_api.space_people(text,uuid),app_api.space_member_add(text,uuid,uuid,text),app_api.account_create(text,uuid,text,text,text) from public;
grant execute on function app_api.space_dashboard(text,date),app_api.space_create(text,uuid,text),
  app_api.space_people(text,uuid),app_api.space_member_add(text,uuid,uuid,text),app_api.account_create(text,uuid,text,text,text) to cusco_bff;
commit;
