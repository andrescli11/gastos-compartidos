begin;
-- ADR042: users with name or phone, contacts and personal invitations.
alter table app_private.accounts
  add column username text check (username ~ '^[a-z][a-z0-9_]{2,39}$'),
  add column phone text check (phone ~ '^\+[1-9][0-9]{7,14}$');
create unique index accounts_username_key on app_private.accounts(username);
create unique index accounts_phone_key on app_private.accounts(phone);

create function app_private.username_from(p_name text) returns text
language sql immutable set search_path='' as $$
  with clean as (select regexp_split_to_array(btrim(regexp_replace(
      translate(lower(normalize(p_name,NFC)),'áàäâãéèëêíìïîóòöôõúùüûñç','aaaaaeeeeiiiiooooouuuunc'),'[^a-z0-9]+',' ','g')),' ') as w),
  joined as (select left(concat_ws('_',w[1],nullif(case when cardinality(w)>=4 then w[3] else w[2] end,'')),36) as u from clean)
  select case when u ~ '^[a-z][a-z0-9_]{2,}$' then u else 'usuario' end from joined;
$$;
-- The first free one: hugo_rios, hugo_rios2…
create function app_private.free_username(p_base text) returns text
language plpgsql stable set search_path='' as $$
declare candidate text:=p_base; n integer:=1;
begin
  while exists(select 1 from app_private.accounts where username=candidate) loop
    n:=n+1; candidate:=p_base||n;
  end loop;
  return candidate;
end $$;
do $$
declare item record;
begin
  for item in select id,display_name from app_private.accounts where login_link_id is not null order by id loop
    update app_private.accounts set username=app_private.free_username(app_private.username_from(item.display_name)) where id=item.id;
  end loop;
end $$;

-- A PIN that somebody else chose or that still has three digits opens nothing
-- but the screen where its owner chooses another one.
alter table app_private.pin_credentials
  add column must_change boolean not null default false,
  add column initial_until timestamptz;
update app_private.pin_credentials c set must_change=true,
  -- The administrator never expires: nobody else could give that access back.
  initial_until=case when l.role='participant' then clock_timestamp()+interval '30 days' end
  from app_private.access_links l where l.id=c.link_id;

-- Reserved before the PIN is checked, so parallel attempts also count. The key
-- is the login or, for somebody unknown, a hash: the answer never tells them apart.
create table app_private.login_attempts (
  key text primary key check (length(key) between 36 and 64),
  failures integer not null default 0,
  locked_until timestamptz,
  updated_at timestamptz not null default clock_timestamp()
);
alter table app_private.login_attempts enable row level security;

create function app_api.login_begin(p_username text,p_phone text,p_key text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare login uuid; slot text; attempt app_private.login_attempts; credential jsonb;
begin
  if p_key is null or p_key !~ '^[0-9a-f]{64}$' then raise exception using errcode='22023',message='invalid_login'; end if;
  select login_link_id into login from app_private.accounts
    where login_link_id is not null and (username=p_username or phone=p_phone) order by (phone=p_phone) desc nulls last limit 1;
  slot:=coalesce(login::text,p_key);
  delete from app_private.login_attempts where updated_at<clock_timestamp()-interval '1 day' and key<>slot;
  insert into app_private.login_attempts(key) values(slot) on conflict(key) do nothing;
  select * into attempt from app_private.login_attempts where key=slot for update;
  if attempt.locked_until>clock_timestamp() then
    return jsonb_build_object('lockedSeconds',ceil(extract(epoch from attempt.locked_until-clock_timestamp()))::integer);
  end if;
  if attempt.locked_until is not null or attempt.updated_at<clock_timestamp()-interval '15 minutes' then attempt.failures:=0; end if;
  update app_private.login_attempts set failures=attempt.failures+1,updated_at=clock_timestamp(),
    locked_until=case when attempt.failures+1>=5 then clock_timestamp()+interval '15 minutes' end where key=slot;
  if login is not null then credential:=app_api.pin_verifier(login); end if;
  return jsonb_build_object('id',login,'credential',credential,'last',attempt.failures+1>=5);
end $$;

create table app_private.contacts (
  owner_id uuid not null references app_private.accounts(id),
  person_id uuid not null references app_private.accounts(id),
  name text not null check (length(btrim(name)) between 1 and 100),
  phone text check (phone ~ '^\+[1-9][0-9]{7,14}$'),
  created_at timestamptz not null default clock_timestamp(),
  primary key (owner_id,person_id),
  unique (owner_id,phone),
  check (owner_id<>person_id)
);
create index contacts_person_idx on app_private.contacts(person_id);
alter table app_private.contacts enable row level security;
-- «Persona 2» only stands for somebody of a one-off expense.
insert into app_private.contacts(owner_id,person_id,name)
  select created_by,id,display_name from app_private.accounts
  where created_by is not null and display_name !~ '^Persona [0-9]+$';
create function app_private.contact_of_guest() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into app_private.contacts(owner_id,person_id,name) values(new.created_by,new.id,new.display_name) on conflict do nothing;
  return null;
end $$;
create trigger contact_of_guest after insert on app_private.accounts
for each row when (new.created_by is not null and new.display_name !~ '^Persona [0-9]+$')
execute function app_private.contact_of_guest();

-- Personal links: to join as a contact, or to choose a new PIN. Only a hash is kept.
create table app_private.invitations (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  kind text not null check (kind in ('contact','pin')),
  owner_id uuid not null references app_private.accounts(id),
  person_id uuid not null references app_private.accounts(id),
  expires_at timestamptz not null,
  closed_at timestamptz,
  accepted_by uuid references app_private.accounts(id),
  created_at timestamptz not null default clock_timestamp()
);
create unique index one_open_invitation on app_private.invitations(kind,person_id) where closed_at is null;
create index invitations_owner_idx on app_private.invitations(owner_id);
alter table app_private.invitations enable row level security;

create function app_private.open_invitation(p_kind text,p_owner uuid,p_person uuid,p_hash text,p_for interval) returns timestamptz
language plpgsql set search_path='' as $$
declare until timestamptz:=clock_timestamp()+p_for;
begin
  if p_hash is null or p_hash !~ '^[0-9a-f]{64}$' then raise exception using errcode='22023',message='invalid_invitation'; end if;
  perform 1 from app_private.accounts where id=p_person for no key update;
  update app_private.invitations set closed_at=clock_timestamp() where kind=p_kind and person_id=p_person and closed_at is null;
  insert into app_private.invitations(token_hash,kind,owner_id,person_id,expires_at) values(p_hash,p_kind,p_owner,p_person,until);
  return until;
end $$;

-- Opens the session, or only the change of PIN when it is still pending.
create function app_api.login_finish(p_id uuid,p_version integer,p_link_version integer,p_verifier text,p_session_hash text,p_ticket_hash text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare credential app_private.pin_credentials; person app_private.accounts;
begin
  perform app_api.exchange_pin(p_id,p_version,p_link_version,p_verifier,p_session_hash);
  select * into credential from app_private.pin_credentials where link_id=p_id;
  select a.* into person from app_private.accounts a where a.login_link_id=p_id;
  if not found then raise exception using errcode='28000',message='invalid_pin'; end if;
  delete from app_private.login_attempts where key=p_id::text;
  if credential.must_change then
    delete from app_private.sessions where token_hash=p_session_hash;
    if credential.initial_until<=clock_timestamp() then return jsonb_build_object('expired',true); end if;
    perform app_private.open_invitation('pin',person.id,person.id,p_ticket_hash,interval '15 minutes');
    return jsonb_build_object('change',true);
  end if;
  return jsonb_build_object('name',person.display_name,'username',person.username);
end $$;

create function app_private.valid_invitation(p_hash text) returns app_private.invitations
language sql stable set search_path='' as $$
  select i from app_private.invitations i where i.token_hash=p_hash and i.closed_at is null and i.expires_at>clock_timestamp();
$$;
-- Whoever holds the link sees who invites, the shared spaces and their own data.
create function app_api.invitation(p_token_hash text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare item app_private.invitations; person app_private.accounts;
begin
  item:=app_private.valid_invitation(p_token_hash);
  if item.id is null then return null; end if;
  select * into person from app_private.accounts where id=item.person_id;
  if (item.kind='contact')<>(person.login_link_id is null) then return null; end if;
  return jsonb_build_object('kind',item.kind,'link',person.login_link_id,'username',person.username,
    'name',coalesce((select c.name from app_private.contacts c where item.kind='contact' and c.owner_id=item.owner_id and c.person_id=item.person_id),person.display_name),
    'phone',case when item.kind='pin' then person.phone else (select c.phone from app_private.contacts c where c.owner_id=item.owner_id and c.person_id=item.person_id) end,
    'needsPhone',item.kind='pin' and person.phone is null and exists(select 1 from app_private.access_links where id=person.login_link_id and role='participant'),
    'inviter',case when item.kind='contact' then (select display_name from app_private.accounts where id=item.owner_id) end,
    'spaces',case when item.kind='contact' then coalesce((select jsonb_agg(t.name order by t.name) from app_private.space_members m
      join app_private.trip t on t.id=m.trip_id where m.account_id=person.id and t.space_kind='shared' and not t.loose),'[]'::jsonb) end);
end $$;

-- Null when both are free. Serialized, so the unique indexes never surprise.
create function app_private.identity_taken(p_account uuid,p_username text,p_phone text) returns jsonb
language plpgsql set search_path='' as $$
begin
  perform pg_advisory_xact_lock(146146,42);
  if exists(select 1 from app_private.accounts where username=p_username and id is distinct from p_account) then
    return jsonb_build_object('taken','username','suggestion',app_private.free_username(left(regexp_replace(p_username,'[0-9]+$',''),36)));
  end if;
  if exists(select 1 from app_private.accounts where phone=p_phone and id is distinct from p_account) then
    return jsonb_build_object('taken','phone');
  end if;
  return null;
end $$;
create function app_private.open_session(p_link uuid,p_session_hash text) returns void
language sql set search_path='' as $$
  insert into app_private.sessions(trip_id,link_id,token_hash,link_version,expires_at)
    select trip_id,id,p_session_hash,version,clock_timestamp()+interval '8 hours' from app_private.access_links where id=p_link;
$$;
-- Both see each other as contacts even without a space in common.
create function app_private.link_back(p_person uuid,p_owner uuid) returns void
language sql set search_path='' as $$
  insert into app_private.contacts(owner_id,person_id,name) select p_person,id,display_name from app_private.accounts where id=p_owner on conflict do nothing;
$$;

-- The person keeps the same identity, so their expenses and balances stay.
create function app_api.invitation_register(p_token_hash text,p_id uuid,p_name text,p_username text,p_phone text,p_verifier text,p_session_hash text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare item app_private.invitations; person app_private.accounts; taken jsonb;
begin
  if p_id is null or p_name is null or length(btrim(p_name)) not between 1 and 100 or p_username is null or p_phone is null
    or p_verifier is null or p_verifier !~ '^scrypt1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{86}$' or p_session_hash is null or p_session_hash !~ '^[0-9a-f]{64}$'
    then raise exception using errcode='22023',message='invalid_account'; end if;
  taken:=app_private.identity_taken(null,p_username,p_phone);
  if taken is not null then return taken; end if;
  item:=app_private.valid_invitation(p_token_hash);
  if item.kind is distinct from 'contact' then return jsonb_build_object('invalid',true); end if;
  select * into person from app_private.accounts where id=item.person_id for update;
  update app_private.invitations set closed_at=clock_timestamp(),accepted_by=person.id where id=item.id and closed_at is null;
  if not found or person.login_link_id is not null then return jsonb_build_object('invalid',true); end if;
  perform app_private.make_personal_space(person.id,p_id);
  update app_private.accounts set login_link_id=p_id,display_name=btrim(p_name),username=p_username,phone=p_phone where id=person.id;
  insert into app_private.pin_credentials(link_id,verifier) values(p_id,p_verifier);
  insert into app_private.pin_audit_events(actor_link_id,target_link_id,action) values(p_id,p_id,'pin.set');
  perform app_private.link_back(person.id,item.owner_id);
  perform app_private.open_session(p_id,p_session_hash);
  return jsonb_build_object('name',btrim(p_name),'username',p_username);
end $$;

-- Somebody who already is a user takes the place of the contact in each space.
-- Where they already were, both stay and the balances are not mixed.
create function app_api.invitation_link(p_hash text,p_token_hash text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare account app_private.accounts; item app_private.invitations; person app_private.accounts; saved app_private.contacts;
begin
  account:=app_private.require_account(p_hash);
  item:=app_private.valid_invitation(p_token_hash);
  if item.kind is distinct from 'contact' then return jsonb_build_object('invalid',true); end if;
  if item.owner_id=account.id then return jsonb_build_object('own',true); end if;
  perform 1 from app_private.trip where id in (select trip_id from app_private.space_members where account_id=item.person_id) order by id for update;
  perform 1 from app_private.accounts where id in (item.person_id,account.id) order by id for update;
  select * into person from app_private.accounts where id=item.person_id;
  update app_private.invitations set closed_at=clock_timestamp(),accepted_by=account.id where id=item.id and closed_at is null;
  if not found or person.login_link_id is not null then return jsonb_build_object('invalid',true); end if;
  update app_private.trip set ledger_version=ledger_version+1 where id in (
    select m.trip_id from app_private.space_members m where m.account_id=person.id
      and not exists(select 1 from app_private.space_members o where o.trip_id=m.trip_id and o.account_id=account.id));
  update app_private.space_members m set account_id=account.id where m.account_id=person.id
    and not exists(select 1 from app_private.space_members o where o.trip_id=m.trip_id and o.account_id=account.id);
  delete from app_private.contacts where owner_id=item.owner_id and person_id=person.id returning * into saved;
  insert into app_private.contacts(owner_id,person_id,name,phone)
    values(item.owner_id,account.id,coalesce(saved.name,account.display_name),saved.phone)
    on conflict(owner_id,person_id) do update set phone=coalesce(app_private.contacts.phone,excluded.phone);
  perform app_private.link_back(account.id,item.owner_id);
  return jsonb_build_object('linked',true);
end $$;

create function app_api.pin_choose(p_token_hash text,p_link uuid,p_phone text,p_verifier text,p_session_hash text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare item app_private.invitations; person app_private.accounts; taken jsonb; needed boolean;
begin
  if p_verifier is null or p_verifier !~ '^scrypt1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{86}$' or p_session_hash is null or p_session_hash !~ '^[0-9a-f]{64}$'
    then raise exception using errcode='22023',message='invalid_pin'; end if;
  item:=app_private.valid_invitation(p_token_hash);
  if item.kind is distinct from 'pin' then return jsonb_build_object('invalid',true); end if;
  select * into person from app_private.accounts where id=item.person_id;
  if person.login_link_id is distinct from p_link or p_link is null then return jsonb_build_object('invalid',true); end if;
  needed:=person.phone is null and exists(select 1 from app_private.access_links where id=p_link and role='participant');
  if needed then
    if p_phone is null then raise exception using errcode='22023',message='phone_required'; end if;
    taken:=app_private.identity_taken(person.id,null,p_phone);
    if taken is not null then return taken; end if;
  end if;
  update app_private.invitations set closed_at=clock_timestamp(),accepted_by=person.id where id=item.id and closed_at is null;
  if not found then return jsonb_build_object('invalid',true); end if;
  if needed then update app_private.accounts set phone=p_phone where id=person.id; end if;
  -- Same order as manage_pin: link, then credential. Old sessions end here.
  perform 1 from app_private.access_links where id=p_link and revoked_at is null for update;
  if not found then raise exception using errcode='28000',message='invalid_pin'; end if;
  update app_private.pin_credentials set verifier=p_verifier,version=version+1,enabled=true,must_change=false,initial_until=null,updated_at=clock_timestamp() where link_id=p_link;
  if not found then return jsonb_build_object('invalid',true); end if;
  update app_private.access_links set version=version+1 where id=p_link;
  insert into app_private.pin_audit_events(actor_link_id,target_link_id,action) values(p_link,p_link,'pin.set');
  delete from app_private.login_attempts where key=p_link::text;
  perform app_private.open_session(p_link,p_session_hash);
  return jsonb_build_object('name',person.display_name,'username',person.username);
end $$;

-- My contacts, and the users I already share a space with. Only phones I saved.
create function app_private.contacts_of(p_account uuid) returns table(person_id uuid,name text,phone text,own boolean)
language sql stable set search_path='' as $$
  select c.person_id,c.name,c.phone,true from app_private.contacts c where c.owner_id=p_account
  union all
  select distinct a.id,a.display_name,null::text,false
  from app_private.space_members mine join app_private.trip t on t.id=mine.trip_id and t.space_kind='shared' and not t.loose
  join app_private.space_members theirs on theirs.trip_id=t.id and theirs.account_id<>p_account
  join app_private.access_links l on l.id=theirs.link_id and l.role='participant'
  join app_private.accounts a on a.id=theirs.account_id and a.login_link_id is not null
  where mine.account_id=p_account and app_private.space_role(t.id,p_account) is not null and app_private.space_role(t.id,a.id) is not null
    and not exists(select 1 from app_private.contacts c where c.owner_id=p_account and c.person_id=a.id);
$$;
create function app_api.contact_list(p_hash text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare account app_private.accounts;
begin
  account:=app_private.require_account(p_hash);
  return (select coalesce(jsonb_agg(jsonb_build_object('id',c.person_id,'name',c.name,'phone',c.phone,'own',c.own,
      'state',case when a.login_link_id is not null then 'linked' when i.id is not null then 'invited' else 'none' end,
      'expiresAt',i.expires_at) order by lower(c.name),c.person_id),'[]'::jsonb)
    from app_private.contacts_of(account.id) c join app_private.accounts a on a.id=c.person_id
    left join app_private.invitations i on i.kind='contact' and i.person_id=a.id and i.owner_id=account.id
      and i.closed_at is null and i.expires_at>clock_timestamp());
end $$;
-- The id comes from the client, so a retry never creates two.
create function app_api.contact_save(p_hash text,p_person uuid,p_name text,p_phone text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare account app_private.accounts; person app_private.accounts;
begin
  account:=app_private.require_account(p_hash);
  if p_person is null or p_name is null or length(btrim(p_name)) not between 1 and 100 or btrim(p_name) ~* '^persona [0-9]+$'
    then raise exception using errcode='22023',message='invalid_contact'; end if;
  perform 1 from app_private.accounts where id=account.id for no key update;
  if exists(select 1 from app_private.contacts where owner_id=account.id and phone=p_phone and person_id<>p_person)
    then return jsonb_build_object('taken','phone'); end if;
  select * into person from app_private.accounts where id=p_person;
  if not found then
    insert into app_private.accounts(id,display_name,created_by) values(p_person,btrim(p_name),account.id);
  elsif not exists(select 1 from app_private.contacts_of(account.id) c where c.person_id=p_person) then
    raise exception using errcode='42501',message='contact_forbidden';
  elsif person.login_link_id is null and person.created_by=account.id and person.display_name<>btrim(p_name) then
    -- Without a user, my name for them is the only one.
    update app_private.accounts set display_name=btrim(p_name) where id=p_person;
    update app_private.participants p set display_name=btrim(p_name) from app_private.space_members m join app_private.access_links l on l.id=m.link_id
      where m.account_id=p_person and p.id=l.participant_id
        and not exists(select 1 from app_private.participants o where o.trip_id=p.trip_id and o.id<>p.id and lower(btrim(o.display_name))=lower(btrim(p_name)));
  end if;
  insert into app_private.contacts(owner_id,person_id,name,phone) values(account.id,p_person,btrim(p_name),p_phone)
    on conflict(owner_id,person_id) do update set name=excluded.name,phone=excluded.phone;
  return jsonb_build_object('id',p_person);
end $$;
-- Leaves the list; what they share in spaces and expenses does not change.
create function app_api.contact_remove(p_hash text,p_person uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare account app_private.accounts;
begin
  account:=app_private.require_account(p_hash);
  delete from app_private.contacts where owner_id=account.id and person_id=p_person;
  update app_private.invitations set closed_at=clock_timestamp() where kind='contact' and owner_id=account.id and person_id=p_person and closed_at is null;
  return jsonb_build_object('ok',true);
end $$;
create function app_api.contact_invite(p_hash text,p_person uuid,p_token_hash text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare account app_private.accounts;
begin
  account:=app_private.require_account(p_hash);
  -- Only whoever created the contact, and only while it is not a user.
  perform 1 from app_private.accounts a join app_private.contacts c on c.owner_id=account.id and c.person_id=a.id
    where a.id=p_person and a.login_link_id is null and a.created_by=account.id;
  if not found then raise exception using errcode='42501',message='contact_forbidden'; end if;
  if (select count(*) from app_private.invitations where owner_id=account.id and created_at>clock_timestamp()-interval '1 day')>=50
    then raise exception using errcode='22023',message='too_many_invitations'; end if;
  return jsonb_build_object('expiresAt',app_private.open_invitation('contact',account.id,p_person,p_token_hash,interval '7 days'));
end $$;

-- Administration.
create function app_private.require_admin(p_hash text) returns app_private.accounts
language plpgsql set search_path='' as $$
begin
  if (app_private.require_unscoped_session(p_hash)).role<>'admin' then raise exception using errcode='42501',message='admin_required'; end if;
  return app_private.require_account(p_hash);
end $$;
create function app_api.user_list(p_hash text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare account app_private.accounts;
begin
  account:=app_private.require_admin(p_hash);
  return (select coalesce(jsonb_agg(jsonb_build_object('id',l.id,'name',a.display_name,'username',a.username,'phone',a.phone,
      'admin',l.role='admin','own',a.id=account.id,'active',coalesce(c.enabled,false),'pending',coalesce(c.must_change,false),'version',coalesce(c.version,0))
      order by (l.role='admin') desc,lower(a.display_name),a.id),'[]'::jsonb)
    from app_private.accounts a join app_private.access_links l on l.id=a.login_link_id left join app_private.pin_credentials c on c.link_id=l.id);
end $$;
create function app_api.user_create(p_hash text,p_id uuid,p_name text,p_username text,p_phone text,p_verifier text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare creator app_private.accounts; taken jsonb;
begin
  creator:=app_private.require_admin(p_hash);
  if p_username is null or p_phone is null then raise exception using errcode='22023',message='invalid_account'; end if;
  taken:=app_private.identity_taken((select id from app_private.accounts where id=p_id),p_username,p_phone);
  if taken is not null then return taken; end if;
  if exists(select 1 from app_private.accounts where id=p_id and login_link_id is not null and (username,phone,display_name) is not distinct from (p_username,p_phone,btrim(p_name)))
    then return jsonb_build_object('id',p_id); end if;
  perform app_api.account_create(p_hash,p_id,p_name,p_verifier,null);
  update app_private.accounts set username=p_username,phone=p_phone where id=p_id;
  update app_private.pin_credentials set must_change=true,initial_until=clock_timestamp()+interval '3 days' where link_id=p_id;
  insert into app_private.contacts(owner_id,person_id,name,phone) select creator.id,a.id,a.display_name,p_phone
    from app_private.accounts a where a.login_link_id=p_id on conflict do nothing;
  return jsonb_build_object('id',p_id);
end $$;
create function app_api.user_edit(p_hash text,p_link uuid,p_username text,p_phone text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare person app_private.accounts; taken jsonb;
begin
  perform app_private.require_admin(p_hash);
  select * into person from app_private.accounts where login_link_id=p_link;
  if not found or p_username is null then raise exception using errcode='22023',message='invalid_account'; end if;
  taken:=app_private.identity_taken(person.id,p_username,p_phone);
  if taken is not null then return taken; end if;
  update app_private.accounts set username=p_username,phone=p_phone where id=person.id;
  return jsonb_build_object('ok',true);
end $$;
-- Ends the sessions and every link that could open the account again.
create function app_api.user_disable(p_hash text,p_link uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor app_private.accounts; person uuid;
begin
  actor:=app_private.require_admin(p_hash);
  if actor.login_link_id=p_link then raise exception using errcode='42501',message='own_access'; end if;
  select a.id into person from app_private.accounts a where a.login_link_id=p_link;
  perform 1 from app_private.access_links where id=p_link and revoked_at is null for update;
  if person is null or not found then raise exception using errcode='42501',message='pin_forbidden'; end if;
  update app_private.pin_credentials set enabled=false,version=version+1,updated_at=clock_timestamp() where link_id=p_link and enabled;
  if found then
    update app_private.access_links set version=version+1 where id=p_link;
    insert into app_private.pin_audit_events(actor_link_id,target_link_id,action) values(actor.login_link_id,p_link,'pin.disable');
  end if;
  update app_private.invitations set closed_at=clock_timestamp() where kind='pin' and person_id=person and closed_at is null;
  return jsonb_build_object('ok',true);
end $$;
create function app_api.user_pin_link(p_hash text,p_link uuid,p_token_hash text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare account app_private.accounts; person uuid;
begin
  account:=app_private.require_admin(p_hash);
  select a.id into person from app_private.accounts a join app_private.access_links l on l.id=a.login_link_id
    join app_private.pin_credentials c on c.link_id=l.id where l.id=p_link and l.revoked_at is null;
  if not found then raise exception using errcode='42501',message='pin_forbidden'; end if;
  return jsonb_build_object('expiresAt',app_private.open_invitation('pin',account.id,person,p_token_hash,interval '24 hours'));
end $$;

-- One-off expenses are private: whoever becomes a user does not see them, so
-- their owner still settles them there and they never mix with shared spaces.
create or replace function app_private.manages_guest(p_space uuid,p_account uuid,p_guest uuid) returns boolean
language sql stable set search_path='' as $$
  select exists(select 1 from app_private.space_members m join app_private.trip t on t.id=m.trip_id
    join app_private.accounts guest on guest.id=m.account_id
    where m.trip_id=p_space and m.account_id=p_guest and p_guest<>p_account and t.space_kind='shared'
      and (t.loose or (guest.login_link_id is null and guest.created_by is not null))
      and case app_private.space_role(p_space,p_account) when 'creator' then true
        when 'organizer' then guest.created_by=p_account else false end);
$$;

-- A name of the owner's address book is that contact, not somebody new.
create function app_private.loose_contact(p_owner uuid,p_space uuid,p_name text) returns uuid
language plpgsql set search_path='' as $$
declare found_ids uuid[]; link uuid;
begin
  select array_agg(c.person_id) into found_ids from app_private.contacts c
    where c.owner_id=p_owner and lower(btrim(c.name))=lower(btrim(p_name))
      and not exists(select 1 from app_private.space_members m where m.trip_id=p_space and m.account_id=c.person_id);
  if cardinality(found_ids) is distinct from 1 then return null; end if;
  link:=app_private.add_space_member(p_space,found_ids[1]);
  update app_private.participants p set display_name=btrim(p_name) from app_private.access_links l where l.id=link and p.id=l.participant_id;
  return link;
end $$;

-- Several contacts at once: all of them or none.
create function app_api.space_members_add(p_hash text,p_space uuid,p_people uuid[]) returns jsonb
language plpgsql security definer set search_path='' as $$
declare person uuid;
begin
  if p_people is null or cardinality(p_people) not between 1 and 50 then raise exception using errcode='22023',message='invalid_person'; end if;
  for person in select distinct u from unnest(p_people) u order by u loop
    perform app_api.space_member_add(p_hash,p_space,person,null);
  end loop;
  return jsonb_build_object('ok',true);
end $$;
create function app_api.space_create_with(p_hash text,p_key uuid,p_name text,p_people uuid[]) returns jsonb
language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
  result:=app_api.space_create(p_hash,p_key,p_name);
  if cardinality(p_people)>0 then perform app_api.space_members_add(p_hash,(result->>'id')::uuid,p_people); end if;
  return result;
end $$;

-- Every replacement must match the reviewed definition exactly once.
do $patch$
declare item record; source text;
begin
  for item in select * from (values
    ('app_api.loose_people(text,text[])',
     'insert into app_private.accounts(display_name,created_by) values(btrim(item),account.id) returning id into person;
      link:=app_private.add_space_member(spot,person);',
     'link:=app_private.loose_contact(account.id,spot,item);
      if link is null then
        insert into app_private.accounts(display_name,created_by) values(btrim(item),account.id) returning id into person;
        link:=app_private.add_space_member(spot,person);
      end if;'),
    ('app_api.space_people(text,uuid)',
     '((c.enabled and not private_ledger) or (a.login_link_id is null and a.created_by=account.id))',
     '(a.login_link_id is null or (c.enabled and not private_ledger)) and exists(select 1 from app_private.contacts_of(account.id) k where k.person_id=a.id)'),
    ('app_api.space_member_add(text,uuid,uuid,text)','if not found or (person.login_link_id is not null',
     'if not found or not exists(select 1 from app_private.contacts_of(account.id) k where k.person_id=person.id) or (person.login_link_id is not null'),
    ('app_private.cross_space_pair(uuid,uuid)','t.space_kind=''shared''',
     't.space_kind=''shared'' and (not t.loose or exists(select 1 from app_private.accounts g where g.id=p_other and g.login_link_id is null))'),
    ('app_api.space_dashboard(text,date)','select m.id as space_id,l.participant_id,o.account_id,a.display_name',
     'select m.id as space_id,l.participant_id,o.account_id,a.display_name,
        a.login_link_id is not null and exists(select 1 from app_private.trip x where x.id=m.id and x.loose) as apart'),
    ('app_api.space_dashboard(text,date)','select o.account_id,o.display_name,m.id,m.name,leg.currency,','select o.account_id,o.display_name,o.apart,m.id,m.name,leg.currency,'),
    ('app_api.space_dashboard(text,date)','group by o.account_id,o.display_name,m.id,m.name,leg.currency','group by o.account_id,o.display_name,o.apart,m.id,m.name,leg.currency'),
    ('app_api.space_dashboard(text,date)','select account_id,display_name,max(changed_at) as last_change,','select account_id,display_name,apart,max(changed_at) as last_change,'),
    ('app_api.space_dashboard(text,date)','from open_rows group by account_id,display_name','from open_rows group by account_id,display_name,apart'),
    ('app_api.space_dashboard(text,date)','jsonb_build_object(''id'',account_id,','jsonb_build_object(''id'',account_id,''apart'',case when apart then (select x.id from app_private.trip x where x.owner_account_id=account.id and x.loose) end,')
  ) as patches(target,old_text,new_text)
  loop
    source:=pg_get_functiondef(item.target::regprocedure);
    if (length(source)-length(replace(source,item.old_text,'')))/length(item.old_text)<>1 then
      raise exception 'Unexpected definition of %: %',item.target,left(item.old_text,60);
    end if;
    execute replace(source,item.old_text,item.new_text);
  end loop;
end $patch$;

revoke all on all functions in schema app_private from public;
do $$
declare f text;
begin
  foreach f in array array['login_begin(text,text,text)','login_finish(uuid,integer,integer,text,text,text)','invitation(text)',
    'invitation_register(text,uuid,text,text,text,text,text)','invitation_link(text,text)','pin_choose(text,uuid,text,text,text)',
    'contact_list(text)','contact_save(text,uuid,text,text)','contact_remove(text,uuid)','contact_invite(text,uuid,text)',
    'user_list(text)','user_create(text,uuid,text,text,text,text)','user_edit(text,uuid,text,text)','user_pin_link(text,uuid,text)',
    'user_disable(text,uuid)','space_members_add(text,uuid,uuid[])','space_create_with(text,uuid,text,uuid[])'] loop
    execute 'revoke all on function app_api.'||f||' from public';
    execute 'grant execute on function app_api.'||f||' to cusco_bff';
  end loop;
end $$;
commit;
