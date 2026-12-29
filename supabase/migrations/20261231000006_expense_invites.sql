-- ADR052: people join an expense from a link and say what their share is.
begin;

-- The expense stays whole on whoever recorded it until the split is saved, so
-- nothing here changes a balance.
create table app_private.expense_invites (
  id uuid primary key,
  expense_id uuid not null references app_private.expenses(id),
  expense_version integer not null,
  owner_id uuid not null references app_private.accounts(id),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  mode text not null check (mode in ('items','amount','equal')),
  people integer check (people between 2 and 50),
  revision integer not null default 1,
  state text not null default 'open' check (state in ('open','saved','cancelled')),
  expires_at timestamptz not null,
  closed_at timestamptz,
  saved_expense_id uuid references app_private.expenses(id),
  -- With who had each thing, once it is saved.
  items jsonb,
  created_at timestamptz not null default clock_timestamp(),
  check ((state='open')=(closed_at is null)),
  check ((state='saved')=(saved_expense_id is not null))
);
create unique index one_open_invite on app_private.expense_invites(expense_id) where state='open';
create index expense_invites_owner_idx on app_private.expense_invites(owner_id);
create index expense_invites_saved_idx on app_private.expense_invites(saved_expense_id);

create table app_private.expense_invite_people (
  id uuid primary key default gen_random_uuid(),
  invite_id uuid not null references app_private.expense_invites(id) on delete cascade,
  account_id uuid references app_private.accounts(id),
  name text not null check (length(btrim(name)) between 1 and 100),
  -- The device of somebody without a user.
  key_hash text check (key_hash ~ '^[0-9a-f]{64}$'),
  joined boolean not null default false,
  choice jsonb,
  ready boolean not null default false,
  put_minor bigint check (put_minor between 1 and 99999999999999),
  put_state text check (put_state in ('said','confirmed','rejected')),
  -- What was saved for them.
  share_minor bigint,
  debts jsonb,
  created_at timestamptz not null default clock_timestamp(),
  unique (invite_id,account_id),
  unique (invite_id,key_hash),
  check ((put_minor is null)=(put_state is null))
);
alter table app_private.expense_invites enable row level security;
alter table app_private.expense_invite_people enable row level security;
revoke all on app_private.expense_invites,app_private.expense_invite_people from public,cusco_bff;

create function app_private.protect_open_split() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if exists(select 1 from app_private.expense_invites where expense_id=old.id and state='open' and expires_at>clock_timestamp())
    then raise exception using errcode='55000',message='split_open'; end if;
  return new;
end $$;
create trigger protect_open_split before update on app_private.expenses for each row execute function app_private.protect_open_split();

create function app_private.session_account(p_hash text) returns uuid
language plpgsql set search_path='' as $$
begin
  if p_hash is null then return null; end if;
  return (app_private.require_account(p_hash)).id;
exception when invalid_authorization_specification then return null;
end $$;

-- What a person may choose: things of the list, or an amount that is still free.
create function app_private.valid_choice(p_invite app_private.expense_invites,p_person uuid,p_choice jsonb) returns boolean
language plpgsql stable set search_path='' as $$
declare e app_private.expenses; taken numeric; item jsonb; used integer[]:='{}';
begin
  if p_choice is null then return true; end if;
  if jsonb_typeof(p_choice)<>'object' or (select count(*) from jsonb_object_keys(p_choice))<>1 then return false; end if;
  select * into e from app_private.expenses where id=p_invite.expense_id;
  if p_invite.mode='items' then
    if jsonb_typeof(p_choice->'items') is distinct from 'array' then return false; end if;
    if jsonb_array_length(p_choice->'items')>jsonb_array_length(e.items) then return false; end if;
    for item in select value from jsonb_array_elements(p_choice->'items') loop
      if jsonb_typeof(item)<>'number' or item::text !~ '^[0-9]{1,4}$' then return false; end if;
      -- Tips and discounts follow what each one had.
      if coalesce(jsonb_array_length(e.items->(item::text::integer)->'participantIds'),0)=0 or item::text::integer=any(used) then return false; end if;
      used:=used||item::text::integer;
    end loop;
    return true;
  elsif p_invite.mode='amount' then
    if jsonb_typeof(p_choice->'amount') is distinct from 'string' or p_choice->>'amount' !~ '^[1-9][0-9]{0,13}$' then return false; end if;
    select coalesce(sum((choice->>'amount')::numeric),0) into taken from app_private.expense_invite_people
      where invite_id=p_invite.id and id is distinct from p_person and choice ? 'amount';
    return taken+(p_choice->>'amount')::numeric<=e.amount_minor;
  end if;
  return false;
end $$;

create function app_private.invite_items(p_expense app_private.expenses) returns jsonb
language sql immutable set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object('name',v->'name','amountMinor',v->'amountMinor','extra',jsonb_array_length(v->'participantIds')=0) order by n),'[]')
  from jsonb_array_elements(case when jsonb_typeof(p_expense.items)='array' then p_expense.items else '[]' end) with ordinality x(v,n);
$$;

create function app_private.invite_expense(p_expense app_private.expenses) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object('description',p_expense.description,'place',p_expense.place,'spentOn',p_expense.spent_on,'amountMinor',p_expense.amount_minor::text,'currency',p_expense.currency,'items',app_private.invite_items(p_expense));
$$;

-- Only of whoever paid it, so inviting undoes nothing.
create function app_private.whole_expense(p_expense app_private.expenses) returns boolean
language sql stable set search_path='' as $$
  select p_expense.state='active' and not exists(select 1 from app_private.expense_splits s where s.expense_id=p_expense.id and s.participant_id<>p_expense.payer_id)
    and not exists(select 1 from app_private.expense_payers y where y.expense_id=p_expense.id) and not exists(select 1 from app_private.expense_covers c where c.expense_id=p_expense.id);
$$;

-- Everything a page needs. Somebody invited gets the expense, the names and
-- their own data; the rest only goes to whoever created it.
create function app_private.invite_json(p_invite app_private.expense_invites,p_person uuid,p_owner boolean) returns jsonb
language plpgsql stable set search_path='' as $$
declare e app_private.expenses; t app_private.trip; result jsonb; people jsonb;
begin
  select * into strict e from app_private.expenses where id=p_invite.expense_id;
  select jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'ready',p.ready,'owner',p.account_id is not distinct from p_invite.owner_id,'me',p.id is not distinct from p_person,
      'joined',p.joined)
    ||case when p_invite.mode<>'amount' or p_owner or p.id is not distinct from p_person then jsonb_build_object('choice',p.choice) else '{}' end
    ||case when p_owner or p.id is not distinct from p_person then jsonb_build_object('putMinor',p.put_minor::text,'putState',p.put_state,'shareMinor',p.share_minor::text,'debts',p.debts) else '{}' end
    ||case when p_owner then jsonb_build_object('user',p.account_id is not null,
      'member',exists(select 1 from app_private.space_members m where m.trip_id=e.trip_id and m.account_id=p.account_id),
      'known',case when p.account_id is null then (select jsonb_agg(jsonb_build_object('id',c.person_id,'name',c.name,'user',a.login_link_id is not null,
          'member',exists(select 1 from app_private.space_members m where m.trip_id=e.trip_id and m.account_id=c.person_id)) order by c.person_id)
        from app_private.contacts_of(p_invite.owner_id) c join app_private.accounts a on a.id=c.person_id where lower(btrim(c.name))=lower(btrim(p.name))) end) else '{}' end
    order by p.account_id is distinct from p_invite.owner_id,p.created_at,p.id) into people from app_private.expense_invite_people p where p.invite_id=p_invite.id;
  result:=jsonb_build_object('mode',p_invite.mode,'people',p_invite.people,'revision',p_invite.revision,'state',p_invite.state,
    'expired',p_invite.state='open' and p_invite.expires_at<=clock_timestamp(),'expiresAt',p_invite.expires_at,
    'owner',(select display_name from app_private.accounts where id=p_invite.owner_id),'list',people,
    'expense',app_private.invite_expense(e),
    'takenMinor',case when p_invite.mode='amount' then (select coalesce(sum((p.choice->>'amount')::numeric),0)::text from app_private.expense_invite_people p where p.invite_id=p_invite.id) end)
    ||case when p_invite.state='saved' then jsonb_build_object('items',p_invite.items) else '{}' end;
  if p_owner then
    select * into t from app_private.trip where id=(select trip_id from app_private.expenses where id=coalesce(p_invite.saved_expense_id,e.id));
    result:=result||jsonb_build_object('id',p_invite.id,'expenseId',coalesce(p_invite.saved_expense_id,e.id),'changed',p_invite.state='open' and (e.version<>p_invite.expense_version or e.state<>'active'),
      'space',jsonb_build_object('id',t.id,'name',t.name,'personal',t.space_kind='personal',
        'canAdd',t.space_kind='shared' and coalesce(app_private.space_role(t.id,p_invite.owner_id),'participant')<>'participant',
        'expenses',(select count(*) from app_private.expenses x where x.trip_id=t.id and x.state='active')));
  end if;
  return result;
end $$;

-- Who is asking: whoever joined from this device or, if nobody did, the session.
create function app_private.invite_person(p_invite uuid,p_key text,p_account uuid) returns app_private.expense_invite_people
language sql stable set search_path='' as $$
  select p from app_private.expense_invite_people p where p.invite_id=p_invite and (p.account_id=p_account or p.key_hash=p_key)
  order by p.key_hash is not distinct from p_key and p_key is not null desc limit 1;
$$;

create function app_api.split_view(p_token text,p_key text,p_session text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare i app_private.expense_invites; me app_private.expense_invite_people; account uuid;
begin
  select * into i from app_private.expense_invites where token_hash=p_token;
  if not found then return null; end if;
  account:=app_private.session_account(p_session);
  me:=app_private.invite_person(i.id,p_key,account);
  -- Closed: only those who took part keep seeing it.
  if (i.state<>'open' or i.expires_at<=clock_timestamp()) and (me.id is null or i.state='cancelled') then
    return jsonb_build_object('closed',case when i.state='open' then 'expired' else i.state end,
      'owner',(select display_name from app_private.accounts where id=i.owner_id)); end if;
  return app_private.invite_json(i,me.id,false)||jsonb_build_object('mine',account is not distinct from i.owner_id,
    'session',(select display_name from app_private.accounts where id=account),
    'known',me.joined is true)
    ||case when account=i.owner_id then jsonb_build_object('expenseId',coalesce(i.saved_expense_id,i.expense_id)) else '{}' end;
end $$;

-- Locks the split, and only while it still takes answers.
create function app_private.open_split(p_token text) returns app_private.expense_invites
language plpgsql set search_path='' as $$
declare i app_private.expense_invites;
begin
  select * into i from app_private.expense_invites where token_hash=p_token for update;
  if not found or i.state<>'open' or i.expires_at<=clock_timestamp() then raise exception using errcode='55000',message='split_closed'; end if;
  return i;
end $$;

create function app_api.split_join(p_token text,p_key text,p_session text,p_name text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare i app_private.expense_invites; me app_private.expense_invite_people; account uuid; title text:=btrim(p_name);
begin
  i:=app_private.open_split(p_token);
  -- With a name nobody's user is used, even with a session open.
  if p_name is null then
    account:=app_private.session_account(p_session);
    if account is null then raise exception using errcode='28000',message='invalid_session'; end if;
    select display_name into title from app_private.accounts where id=account;
  elsif p_key is null or p_key !~ '^[0-9a-f]{64}$' or length(title) not between 1 and 60 or title ~* '^persona [0-9]+$' then
    raise exception using errcode='22023',message='invalid_person';
  end if;
  me:=app_private.invite_person(i.id,case when account is null then p_key end,account);
  if me.joined then return jsonb_build_object('ok',true); end if;
  if me.id is null then
    if (select count(*) from app_private.expense_invite_people where invite_id=i.id)>=coalesce(i.people,50) then
      raise exception using errcode='55000',message='split_full'; end if;
    if account is null and exists(select 1 from app_private.expense_invite_people p where p.invite_id=i.id and p.key_hash is not null and lower(btrim(p.name))=lower(title)) then
      raise exception using errcode='23505',message='split_name_taken'; end if;
    insert into app_private.expense_invite_people(invite_id,account_id,name,key_hash,joined,ready) values(i.id,account,title,case when account is null then p_key end,true,i.mode='equal') returning * into me;
  else
    update app_private.expense_invite_people set joined=true,ready=i.mode='equal' where id=me.id;
  end if;
  update app_private.expense_invites set revision=revision+1 where id=i.id;
  return jsonb_build_object('ok',true);
end $$;

-- What somebody had, how much they put, or that they did not take part.
create function app_api.split_choose(p_token text,p_key text,p_session text,p_command jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare i app_private.expense_invites; me app_private.expense_invite_people; put bigint; whole bigint;
begin
  i:=app_private.open_split(p_token);
  me:=app_private.invite_person(i.id,p_key,app_private.session_account(p_session));
  if me.id is null then raise exception using errcode='42501',message='split_forbidden'; end if;
  if jsonb_typeof(p_command) is distinct from 'object' or exists(select 1 from jsonb_object_keys(p_command) k where k not in ('choice','ready','putMinor','leave'))
    then raise exception using errcode='22023',message='invalid_choice'; end if;
  if p_command ? 'leave' then
    if me.account_id=i.owner_id or me.put_state='confirmed' then raise exception using errcode='42501',message='split_forbidden'; end if;
    delete from app_private.expense_invite_people where id=me.id;
  else
    if p_command ? 'choice' then
      if not app_private.valid_choice(i,me.id,nullif(p_command->'choice','null')) then raise exception using errcode='22023',message='invalid_choice'; end if;
      update app_private.expense_invite_people set choice=nullif(p_command->'choice','null') where id=me.id;
    end if;
    if p_command ? 'ready' then
      update app_private.expense_invite_people set ready=(p_command->>'ready')::boolean or i.mode='equal' where id=me.id;
    end if;
    if p_command ? 'putMinor' then
      if me.account_id=i.owner_id then raise exception using errcode='42501',message='split_forbidden'; end if;
      if coalesce(p_command->>'putMinor','1') !~ '^[1-9][0-9]{0,13}$' then raise exception using errcode='22023',message='invalid_put'; end if;
      put:=(p_command->>'putMinor')::bigint;
      select amount_minor into whole from app_private.expenses where id=i.expense_id;
      -- Whoever recorded it also put something.
      if put>=whole then raise exception using errcode='22023',message='invalid_put'; end if;
      if put is distinct from me.put_minor then
        update app_private.expense_invite_people set put_minor=put,put_state=case when put is not null then 'said' end where id=me.id;
      end if;
    end if;
  end if;
  update app_private.expense_invites set revision=revision+1 where id=i.id;
  return jsonb_build_object('ok',true);
end $$;

create function app_api.split_open(p_hash text,p_expense uuid,p_id uuid,p_token text,p_mode text,p_people integer,p_payers jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare account app_private.accounts; e app_private.expenses; i app_private.expense_invites; v jsonb; person uuid; whole numeric:=0;
begin
  account:=app_private.require_account(p_hash);
  perform 1 from app_private.trip where id=(select trip_id from app_private.expenses where id=p_expense) for update;
  select * into e from app_private.expenses where id=p_expense for update;
  if not found or app_private.participant_account(e.payer_id) is distinct from account.id or (app_private.member_link(e.trip_id,account.id)).id is null
    then raise exception using errcode='42501',message='split_forbidden'; end if;
  select * into i from app_private.expense_invites where expense_id=e.id and state='open' for update;
  if found and i.expires_at>clock_timestamp() then return app_private.invite_json(i,(app_private.invite_person(i.id,null,account.id)).id,true); end if;
  if found then update app_private.expense_invites set state='cancelled',closed_at=clock_timestamp() where id=i.id; end if;
  -- Only an expense that is still entirely theirs: there is nothing to undo.
  if not app_private.whole_expense(e) then raise exception using errcode='55000',message='split_not_individual'; end if;
  if p_id is null or p_token is null or p_mode is null or p_mode not in ('items','amount','equal') or p_people not between 2 and 50
    or (p_mode='items' and not exists(select 1 from jsonb_array_elements(app_private.invite_items(e)) x where not (x->>'extra')::boolean))
    or (p_payers is not null and (jsonb_typeof(p_payers)<>'array' or jsonb_array_length(p_payers)>49))
    then raise exception using errcode='22023',message='invalid_split'; end if;
  if (select count(*) from app_private.expense_invites where owner_id=account.id and state='open' and expires_at>clock_timestamp())>=50
    then raise exception using errcode='22023',message='too_many_splits'; end if;
  insert into app_private.expense_invites(id,expense_id,expense_version,owner_id,token_hash,mode,people,expires_at)
    values(p_id,e.id,e.version,account.id,p_token,p_mode,p_people,clock_timestamp()+interval '7 days') returning * into i;
  insert into app_private.expense_invite_people(invite_id,account_id,name,joined,ready) values(i.id,account.id,account.display_name,true,p_mode='equal');
  -- Others who also paid, already known when it was recorded.
  for v in select value from jsonb_array_elements(coalesce(p_payers,'[]')) loop
    if v->>'amountMinor' is null or v->>'amountMinor' !~ '^[1-9][0-9]{0,13}$' then raise exception using errcode='22023',message='invalid_put'; end if;
    person:=coalesce((select app_private.participant_account(p.id) from app_private.participants p where p.id=(v->>'participantId')::uuid and p.trip_id=e.trip_id),(v->>'participantId')::uuid);
    if person is null or not (exists(select 1 from app_private.contacts_of(account.id) c where c.person_id=person)
        or exists(select 1 from app_private.space_members m where m.trip_id=e.trip_id and m.account_id=person)
        or exists(select 1 from app_private.accounts a where a.id=person and a.created_by=account.id))
      then raise exception using errcode='42501',message='person_forbidden'; end if;
    whole:=whole+(v->>'amountMinor')::numeric;
    insert into app_private.expense_invite_people(invite_id,account_id,name,put_minor,put_state)
      select i.id,a.id,coalesce((select c.name from app_private.contacts c where c.owner_id=account.id and c.person_id=a.id),a.display_name),(v->>'amountMinor')::bigint,'confirmed'
      from app_private.accounts a where a.id=person;
  end loop;
  if whole>=e.amount_minor or (select count(*) from app_private.expense_invite_people where invite_id=i.id)>coalesce(p_people,50)
    then raise exception using errcode='22023',message='invalid_put'; end if;
  return app_private.invite_json(i,(app_private.invite_person(i.id,null,account.id)).id,true);
end $$;

-- Of one expense or, without it, all that are open.
create function app_api.split_state(p_hash text,p_expense uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare account app_private.accounts; i app_private.expense_invites; e app_private.expenses;
begin
  account:=app_private.require_account(p_hash);
  if p_expense is null then
    return (select coalesce(jsonb_object_agg(x.expense_id,jsonb_build_object('people',x.people,
        'joined',(select count(*) from app_private.expense_invite_people p where p.invite_id=x.id))),'{}')
      from app_private.expense_invites x where x.owner_id=account.id and x.state='open' and x.expires_at>clock_timestamp());
  end if;
  select * into i from app_private.expense_invites where (expense_id=p_expense or saved_expense_id=p_expense) and owner_id=account.id and state<>'cancelled'
    order by state='open' desc,created_at desc limit 1;
  if not found then
    -- Not invited yet: what is needed to choose how.
    select * into e from app_private.expenses where id=p_expense;
    if not found or app_private.participant_account(e.payer_id) is distinct from account.id or (app_private.member_link(e.trip_id,account.id)).id is null
      or not app_private.whole_expense(e) then return null; end if;
    return jsonb_build_object('state','none','expense',app_private.invite_expense(e));
  end if;
  return app_private.invite_json(i,(app_private.invite_person(i.id,null,account.id)).id,true);
end $$;

create function app_api.split_change(p_hash text,p_invite uuid,p_command jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare account app_private.accounts; i app_private.expense_invites; op text:=p_command->>'operation'; person app_private.expense_invite_people; total numeric;
begin
  account:=app_private.require_account(p_hash);
  select * into i from app_private.expense_invites where id=p_invite and owner_id=account.id for update;
  if not found then raise exception using errcode='42501',message='split_forbidden'; end if;
  if i.state<>'open' then raise exception using errcode='55000',message='split_closed'; end if;
  if op='cancel' then
    update app_private.expense_invites set state='cancelled',closed_at=clock_timestamp() where id=i.id;
    return jsonb_build_object('ok',true);
  elsif op='renew' then
    update app_private.expense_invites set expires_at=clock_timestamp()+interval '7 days' where id=i.id;
  elsif op='people' then
    if (p_command->>'people')::integer not between greatest(2,(select count(*) from app_private.expense_invite_people where invite_id=i.id)) and 50
      then raise exception using errcode='22023',message='invalid_count'; end if;
    update app_private.expense_invites set people=(p_command->>'people')::integer where id=i.id;
  elsif op in ('confirmPut','rejectPut','remove') then
    select * into person from app_private.expense_invite_people where id=(p_command->>'person')::uuid and invite_id=i.id and account_id is distinct from account.id;
    if not found then raise exception using errcode='40001',message='expense_version_conflict'; end if;
    if op='remove' then delete from app_private.expense_invite_people where id=person.id;
    else
      -- What was seen is what is confirmed.
      if person.put_minor::text is distinct from p_command->>'putMinor' then raise exception using errcode='40001',message='expense_version_conflict'; end if;
      update app_private.expense_invite_people set put_state=case op when 'confirmPut' then 'confirmed' else 'rejected' end where id=person.id;
      select coalesce(sum(put_minor),0) into total from app_private.expense_invite_people where invite_id=i.id and put_state='confirmed';
      if total>=(select amount_minor from app_private.expenses where id=i.expense_id) then raise exception using errcode='22023',message='invalid_put'; end if;
    end if;
  else raise exception using errcode='22023',message='invalid_split'; end if;
  update app_private.expense_invites set revision=revision+1 where id=i.id;
  return app_api.split_state(p_hash,i.expense_id);
end $$;

-- Saves the split that was reviewed, where it was chosen, all or nothing.
-- parts: [{person, shareMinor|null, as: contact|null, name: new contact|null}].
create function app_api.split_finish(p_hash text,p_key uuid,p_invite uuid,p_revision integer,p_command jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare account app_private.accounts; i app_private.expense_invites; e app_private.expenses; origin app_private.trip; target uuid; v jsonb; row app_private.expense_invite_people;
  whose jsonb:='{}'; person uuid; share numeric; shares jsonb:='{}'; puts jsonb:='{}'; people uuid[]:='{}'; missing uuid[]; place text:=p_command->>'place'; net jsonb;
  command jsonb; body text; spot uuid; saved uuid; mine uuid; total numeric; previous text:=current_setting('app.space_id',true); personal boolean; used uuid;
begin
  account:=app_private.require_account(p_hash);
  select * into i from app_private.expense_invites where id=p_invite and owner_id=account.id;
  if not found then raise exception using errcode='42501',message='split_forbidden'; end if;
  perform 1 from app_private.trip where id=(select trip_id from app_private.expenses where id=i.expense_id) for update;
  select * into i from app_private.expense_invites where id=p_invite for update;
  -- The same answer when the first one was lost.
  if i.state='saved' then return jsonb_build_object('expenseId',i.saved_expense_id,'spaceId',(select trip_id from app_private.expenses where id=i.saved_expense_id)); end if;
  if i.state<>'open' then raise exception using errcode='55000',message='split_closed'; end if;
  select * into e from app_private.expenses where id=i.expense_id for update;
  if i.revision is distinct from p_revision or e.version<>i.expense_version or e.state<>'active' then raise exception using errcode='40001',message='expense_version_conflict'; end if;
  if app_private.participant_account(e.payer_id) is distinct from account.id then raise exception using errcode='42501',message='split_forbidden'; end if;
  select * into origin from app_private.trip where id=e.trip_id;
  if place is null or place not in ('here','add','new','personal') or jsonb_typeof(p_command->'parts') is distinct from 'array'
    or (origin.space_kind='personal' and place in ('add','personal')) then raise exception using errcode='22023',message='invalid_split'; end if;
  if exists(select 1 from app_private.expense_invite_people where invite_id=i.id and put_state='said') then raise exception using errcode='22023',message='put_unconfirmed'; end if;
  if (select count(distinct x->>'person') from jsonb_array_elements(p_command->'parts') x)<>jsonb_array_length(p_command->'parts')
    or jsonb_array_length(p_command->'parts')<>(select count(*) from app_private.expense_invite_people where invite_id=i.id) then raise exception using errcode='22023',message='invalid_split'; end if;
  update app_private.expense_invites set state='saved',closed_at=clock_timestamp(),saved_expense_id=e.id where id=i.id;

  -- Who each one is in the app.
  for v in select value from jsonb_array_elements(p_command->'parts') loop
    select * into row from app_private.expense_invite_people where id=(v->>'person')::uuid and invite_id=i.id;
    if not found or coalesce(v->>'shareMinor','1') !~ '^[1-9][0-9]{0,13}$' then raise exception using errcode='22023',message='invalid_split'; end if;
    share:=coalesce((v->>'shareMinor')::numeric,0);
    if share=0 and row.put_state is distinct from 'confirmed' and row.account_id is distinct from account.id then continue; end if;
    if row.account_id is not null then
      person:=row.account_id;
      if person<>account.id and not exists(select 1 from app_private.contacts_of(account.id) c where c.person_id=person) then
        -- They joined with their user: from now on they know each other.
        insert into app_private.contacts(owner_id,person_id,name) values(account.id,person,row.name) on conflict do nothing;
        perform app_private.link_back(person,account.id);
      end if;
    elsif v->>'as' is not null then
      person:=(v->>'as')::uuid;
      if person=account.id or not exists(select 1 from app_private.contacts_of(account.id) c where c.person_id=person) then raise exception using errcode='42501',message='person_forbidden'; end if;
    else
      if length(btrim(coalesce(v->>'name',row.name))) not between 1 and 100 then raise exception using errcode='22023',message='invalid_person'; end if;
      if (select count(*) from app_private.accounts where created_by=account.id)>=2000 then raise exception using errcode='22023',message='too_many_people'; end if;
      insert into app_private.accounts(display_name,created_by) values(btrim(coalesce(v->>'name',row.name)),account.id) returning id into person;
    end if;
    whose:=whose||jsonb_build_object(row.id,person);
    if person=any(people) then raise exception using errcode='23505',message='split_same_person'; end if;
    people:=people||person;
    if share>0 then shares:=shares||jsonb_build_object(person,share::text); end if;
    if row.put_state='confirmed' then puts:=puts||jsonb_build_object(person,row.put_minor::text); end if;
    update app_private.expense_invite_people set share_minor=share where id=row.id;
  end loop;
  if (select coalesce(sum(value::numeric),0) from jsonb_each_text(shares))<>e.amount_minor or puts ? account.id::text then raise exception using errcode='22023',message='invalid_split'; end if;
  total:=e.amount_minor-(select coalesce(sum(value::numeric),0) from jsonb_each_text(puts));
  if total<=0 then raise exception using errcode='22023',message='invalid_put'; end if;
  if puts<>'{}' then puts:=puts||jsonb_build_object(account.id,total::text); end if;

  -- What each one sees: who owes whom, by name.
  select jsonb_object_agg(id,n::text) into net from (select id,sum(n) as n from (
    select key as id,-value::numeric as n from jsonb_each_text(shares)
    union all select key,value::numeric from jsonb_each_text(case when puts='{}' then jsonb_build_object(account.id,e.amount_minor::text) else puts end)) x group by id) y;
  update app_private.expense_invite_people p set debts=(select coalesce(jsonb_agg(jsonb_build_object('fromMe',d.sender=(whose->>p.id::text)::uuid,'amountMinor',d.amount::text,'other',
      coalesce((select o.name from app_private.expense_invite_people o where o.invite_id=i.id and (whose->>o.id::text)::uuid=case when d.sender=(whose->>p.id::text)::uuid then d.receiver else d.sender end order by o.id limit 1),''))),'[]')
      from app_private.match_debts(net) d where (whose->>p.id::text)::uuid in (d.sender,d.receiver)) where p.invite_id=i.id;

  if people<>array[account.id] or place<>'here' then
    personal:=place='personal' or (place='here' and origin.space_kind='personal');
    if personal then select id into strict target from app_private.trip where owner_account_id=account.id and space_kind='personal';
    elsif place='new' then target:=(app_api.space_create(p_hash,p_key,p_command->>'name')->>'id')::uuid;
    else target:=e.trip_id; end if;
    if not personal then
      select array_agg(p) into missing from unnest(people) p where not exists(select 1 from app_private.space_members m where m.trip_id=target and m.account_id=p);
      if missing is not null then
        if place='here' then raise exception using errcode='22023',message='move_people_missing'; end if;
        perform app_api.space_members_add(p_hash,target,missing);
      end if;
    end if;
    body:=(jsonb_build_object('splits',(select jsonb_agg(jsonb_build_object('participantId',key,'amountMinor',value)) from jsonb_each_text(shares)))
      ||case when jsonb_typeof(p_command->'items')='array' then jsonb_build_object('items',(select jsonb_agg(jsonb_set(x,'{participantIds}',
          (select coalesce(jsonb_agg(distinct coalesce(whose->>p,p)),'[]') from jsonb_array_elements_text(x->'participantIds') p)) order by n)
          from jsonb_array_elements(p_command->'items') with ordinality y(x,n))) else '{}' end
      ||jsonb_build_object('payers',case when puts='{}' then null else (select jsonb_agg(jsonb_build_object('participantId',key,'amountMinor',value)) from jsonb_each_text(puts)) end))::text;
    foreach person in array people loop
      -- In Personal the others are known by their account.
      used:=case when personal and person<>account.id then person else (app_private.member_link(target,person)).participant_id end;
      if used is null then raise exception using errcode='22023',message='move_people_missing'; end if;
      if person=account.id then mine:=used; end if;
      body:=replace(body,person::text,used::text);
    end loop;
    if mine is null then mine:=(app_private.member_link(target,account.id)).participant_id; end if;
    command:=body::jsonb||jsonb_build_object('payerId',mine,'description',e.description,'spentOn',e.spent_on,'currency',e.currency,'amountMinor',e.amount_minor::text);
    perform set_config('app.space_id',e.trip_id::text,true);
    if target=e.trip_id and not personal then
      saved:=(app_api.mutate_expense(p_hash,p_key,command||jsonb_build_object('operation','update','id',e.id,'expectedVersion',e.version))->>'id')::uuid;
    else
      perform app_api.mutate_expense(p_hash,gen_random_uuid(),jsonb_build_object('operation','void','id',e.id,'expectedVersion',e.version));
      perform set_config('app.space_id',target::text,true);
      saved:=(app_api.mutate_expense(p_hash,p_key,command||jsonb_build_object('operation','create'))->>'id')::uuid;
      select trip_id into spot from app_private.expenses where id=saved;
      update app_private.expenses set source=e.source,place=e.place,name_auto=e.name_auto,bank=e.bank where id=saved;
      update app_private.expense_revisions set snapshot=app_private.expense_json(saved) where expense_id=saved;
      if origin.space_kind<>'personal' or place='new' then
        insert into app_private.expense_moves(expense_id,from_expense_id,from_trip_id,moved_by) values(saved,e.id,e.trip_id,account.id);
      end if;
    end if;
    perform set_config('app.space_id',coalesce(previous,''),true);
  else saved:=e.id; end if;
  update app_private.expense_invites set saved_expense_id=saved,items=case when jsonb_typeof(p_command->'items')='array' then p_command->'items' end,revision=revision+1 where id=i.id;
  return jsonb_build_object('expenseId',saved,'spaceId',case when personal then target else (select trip_id from app_private.expenses where id=saved) end);
end $$;

do $patch$
declare source text:=pg_get_functiondef('app_private.run_maintenance()'::regprocedure); old text:='  if to_regprocedure(''app_private.expire_imports()'')';
begin
  if (length(source)-length(replace(source,old,'')))<>length(old) then raise exception 'Unexpected definition of run_maintenance'; end if;
  execute replace(source,old,'  -- Names of people without a user are not kept longer than needed.
  delete from app_private.expense_invites where coalesce(closed_at,expires_at)<clock_timestamp()-interval ''30 days'';
'||old);
end $patch$;

revoke all on function app_private.protect_open_split(),app_private.session_account(text),app_private.valid_choice(app_private.expense_invites,uuid,jsonb),app_private.invite_items(app_private.expenses),app_private.invite_expense(app_private.expenses),app_private.whole_expense(app_private.expenses),
  app_private.invite_json(app_private.expense_invites,uuid,boolean),app_private.invite_person(uuid,text,uuid),app_private.open_split(text),
  app_api.split_view(text,text,text),app_api.split_join(text,text,text,text),app_api.split_choose(text,text,text,jsonb),app_api.split_open(text,uuid,uuid,text,text,integer,jsonb),
  app_api.split_state(text,uuid),app_api.split_change(text,uuid,jsonb),app_api.split_finish(text,uuid,uuid,integer,jsonb) from public;
grant execute on function app_api.split_view(text,text,text),app_api.split_join(text,text,text,text),app_api.split_choose(text,text,text,jsonb),app_api.split_open(text,uuid,uuid,text,text,integer,jsonb),
  app_api.split_state(text,uuid),app_api.split_change(text,uuid,jsonb),app_api.split_finish(text,uuid,uuid,integer,jsonb) to cusco_bff;

commit;
