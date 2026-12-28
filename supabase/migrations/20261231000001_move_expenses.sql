begin;

-- ADR047: an expense moves to another space. Its ledger, settlements and history
-- never change place: it is voided where it was and recorded where it goes, in
-- one transaction, and this says that both are the same expense.
create table app_private.expense_moves (
  expense_id uuid primary key references app_private.expenses(id),
  from_expense_id uuid not null unique references app_private.expenses(id),
  from_trip_id uuid not null references app_private.trip(id),
  moved_by uuid not null references app_private.accounts(id),
  moved_at timestamptz not null default clock_timestamp(),
  check(expense_id<>from_expense_id)
);
create index expense_moves_trip_idx on app_private.expense_moves(from_trip_id);
create index expense_moves_account_idx on app_private.expense_moves(moved_by);
alter table app_private.expense_moves enable row level security;
revoke all on app_private.expense_moves from public,cusco_bff;

create function app_private.participant_account(p_participant uuid) returns uuid
language sql stable set search_path='' as $$
  select m.account_id from app_private.access_links l join app_private.space_members m on m.link_id=l.id
  where l.participant_id=p_participant limit 1;
$$;

-- The usable link of an account in a space it can open.
create function app_private.member_link(p_trip uuid,p_account uuid) returns app_private.access_links
language sql stable set search_path='' as $$
  select l.* from app_private.space_members m join app_private.access_links l on l.id=m.link_id
  left join app_private.participants p on p.id=l.participant_id
  where m.trip_id=p_trip and m.account_id=p_account and l.revoked_at is null and (l.expires_at is null or l.expires_at>clock_timestamp())
    and (l.role='admin' or p.active) and app_private.space_open(p_trip,p_account);
$$;

-- Same rule as editing: the payer, whoever acts for them, or the administrator.
create function app_private.can_move(p_account uuid,p_expense app_private.expenses) returns boolean
language sql stable set search_path='' as $$
  select coalesce((select l.id is not null and (l.role='admin' or l.participant_id=p_expense.payer_id or app_private.manages_participant(l,p_expense.payer_id))
    from app_private.member_link(p_expense.trip_id,p_account) l),false);
$$;

-- Everybody an expense mentions: who paid, who shares it and who pays for others.
create function app_private.expense_people(p_expense uuid) returns table(participant uuid,account uuid)
language sql stable set search_path='' as $$
  select x.id,app_private.participant_account(x.id) from (
    select payer_id as id from app_private.expenses where id=p_expense
    union select participant_id from app_private.expense_splits where expense_id=p_expense
    union select covered_by from app_private.expense_covers where expense_id=p_expense) x;
$$;

-- Whether anything of these expenses was paid, compensated or is waiting.
create function app_private.settled_among(p_state jsonb,p_expenses uuid[]) returns boolean
language sql immutable set search_path='' as $$
  select exists(select 1 from jsonb_array_elements(p_state->'positions') v where (v->>'expenseId')::uuid=any(p_expenses)
    and (v->>'remainingMinor'<>v->>'amountMinor' or v->>'pendingMinor'<>'0'));
$$;

-- What each person owes this account (negative: is owed), outside netted spaces.
create function app_private.pair_nets(p_account uuid,p_trips uuid[]) returns table(person uuid,currency text,amount numeric)
language sql stable set search_path='' as $$
  select o.account_id,leg.currency,sum(leg.amount*case when leg.receiver_id=l.participant_id then 1 else -1 end)
  from app_private.space_members m join app_private.trip t on t.id=m.trip_id and t.space_kind='shared' and t.balance_type='pair'
  join app_private.access_links l on l.id=m.link_id join app_private.participants p on p.id=l.participant_id and p.active
  cross join lateral app_private.space_balance_edges(t.id) leg
  join app_private.access_links r on r.trip_id=t.id and r.participant_id=case when leg.receiver_id=l.participant_id then leg.sender_id else leg.receiver_id end
  join app_private.space_members o on o.link_id=r.id and o.account_id<>p_account
  where m.account_id=p_account and (p_trips is null or t.id=any(p_trips)) and l.participant_id in (leg.sender_id,leg.receiver_id)
    and l.revoked_at is null and (l.expires_at is null or l.expires_at>statement_timestamp()) and app_private.space_open(t.id,p_account)
  group by 1,2;
$$;

create function app_private.move_expenses(p_hash text,p_account uuid,p_parts jsonb,p_target uuid,p_add uuid[]) returns uuid[]
language plpgsql set search_path='' as $$
declare target app_private.trip; e app_private.expenses; part jsonb; ids uuid[]; origins uuid[]; origin uuid; here uuid[]; before jsonb; after jsonb;
  person uuid; other record; command jsonb; body text; used uuid; saved uuid; spot uuid; moved uuid[]:='{}'; previous text:=current_setting('app.space_id',true);
begin
  if jsonb_typeof(p_parts) is distinct from 'array' or p_target is null then raise exception using errcode='22023',message='invalid_move'; end if;
  if jsonb_array_length(p_parts) not between 1 and 50 or exists(select 1 from jsonb_array_elements(p_parts) v where jsonb_typeof(v)<>'object'
      or jsonb_typeof(v->'expense') is distinct from 'string' or jsonb_typeof(v->'version') is distinct from 'number')
    then raise exception using errcode='22023',message='invalid_move'; end if;
  select array_agg(distinct (v->>'expense')::uuid) into ids from jsonb_array_elements(p_parts) v;
  if cardinality(ids)<>jsonb_array_length(p_parts) then raise exception using errcode='22023',message='invalid_move'; end if;
  select array_agg(distinct trip_id) into origins from app_private.expenses where id=any(ids);
  -- Every ledger involved, always in the same order.
  perform 1 from app_private.trip where id=any(origins||p_target) order by id for update;
  select * into target from app_private.trip where id=p_target and not loose;
  if not found or (app_private.member_link(p_target,p_account)).id is null then raise exception using errcode='42501',message='move_forbidden'; end if;
  for part in select value from jsonb_array_elements(p_parts) loop
    select * into e from app_private.expenses where id=(part->>'expense')::uuid for update;
    if not found or not app_private.can_move(p_account,e) then raise exception using errcode='42501',message='move_forbidden'; end if;
    if e.state<>'active' or e.version<>(part->>'version')::numeric then raise exception using errcode='40001',message='expense_version_conflict'; end if;
    if e.trip_id=p_target or (target.space_kind='personal' and exists(select 1 from app_private.trip t where t.id=e.trip_id and t.loose))
      -- Nobody pays for another where everything is netted.
      or (target.balance_type='group' and exists(select 1 from app_private.expense_covers c where c.expense_id=e.id))
      then raise exception using errcode='22023',message='invalid_move'; end if;
  end loop;
  foreach person in array coalesce(p_add,'{}') loop
    if target.space_kind='personal' or not exists(select 1 from unnest(ids) i cross join lateral app_private.expense_people(i) p where p.account=person)
      then raise exception using errcode='22023',message='invalid_move'; end if;
    perform app_api.space_member_add(p_hash,p_target,person,null);
  end loop;

  foreach origin in array origins loop
    select array_agg(id order by id) into here from app_private.expenses where trip_id=origin and id=any(ids);
    before:=app_private.cover_state(origin);
    if app_private.settled_among(before,here) then raise exception using errcode='55000',message='move_settled'; end if;
    perform set_config('app.space_id',origin::text,true);
    foreach person in array here loop
      select * into e from app_private.expenses where id=person;
      perform app_api.mutate_expense(p_hash,gen_random_uuid(),jsonb_build_object('operation','void','id',e.id,'expectedVersion',e.version));
    end loop;
    after:=app_private.cover_state(origin);
    -- Only what these expenses owed leaves; nothing already settled moves.
    if before->'rest'<>after->'rest' or exists(select 1 from (
        select key as k,value::numeric as v from jsonb_each_text(before->'nets')
        union all select key,-value::numeric from jsonb_each_text(after->'nets')
        union all select least(v->>'senderId',v->>'receiverId')||' '||greatest(v->>'senderId',v->>'receiverId')||' '||(v->>'currency'),
            (v->>'amountMinor')::numeric*case when v->>'senderId'<v->>'receiverId' then -1 else 1 end
          from jsonb_array_elements(before->'positions') v where (v->>'expenseId')::uuid=any(here)
      ) kept group by k having sum(v)<>0) then raise exception using errcode='55000',message='move_settled'; end if;
  end loop;

  perform set_config('app.space_id',p_target::text,true);
  for part in select value from jsonb_array_elements(p_parts) loop
    select * into e from app_private.expenses where id=(part->>'expense')::uuid;
    body:=(jsonb_build_object('payerId',e.payer_id,'splits',(select jsonb_agg(jsonb_build_object('participantId',s.participant_id,'amountMinor',s.amount_minor::text) order by s.participant_id)
      from app_private.expense_splits s where s.expense_id=e.id))||case when e.items is null then '{}'::jsonb else jsonb_build_object('items',e.items) end)::text;
    for other in select * from app_private.expense_people(e.id) loop
      -- In Personal the others are known by their account.
      used:=case when target.space_kind='personal' and other.account is distinct from p_account then other.account
        else (app_private.member_link(p_target,other.account)).participant_id end;
      if used is null then raise exception using errcode='22023',message='move_people_missing'; end if;
      body:=regexp_replace(body,other.participant::text,used::text,'gi');
    end loop;
    command:=body::jsonb||jsonb_build_object('operation','create','description',e.description,'spentOn',e.spent_on,'currency',e.currency,'amountMinor',e.amount_minor::text);
    saved:=(app_api.mutate_expense(p_hash,gen_random_uuid(),command)->>'id')::uuid;
    select trip_id into spot from app_private.expenses where id=saved;
    insert into app_private.expense_covers(trip_id,expense_id,participant_id,covered_by,gift,created_by)
      select spot,saved,a.participant_id,b.participant_id,c.gift,b.id from app_private.expense_covers c
        cross join lateral (select l.* from app_private.space_members m join app_private.access_links l on l.id=m.link_id
          where m.trip_id=spot and m.account_id=app_private.participant_account(c.participant_id)) a
        cross join lateral (select l.* from app_private.space_members m join app_private.access_links l on l.id=m.link_id
          where m.trip_id=spot and m.account_id=app_private.participant_account(c.covered_by)) b
        where c.expense_id=e.id;
    if (select count(*) from app_private.expense_covers where expense_id=saved)<>(select count(*) from app_private.expense_covers where expense_id=e.id)
      then raise exception using errcode='22023',message='move_people_missing'; end if;
    update app_private.expenses set source=e.source where id=saved and source<>e.source;
    update app_private.expense_revisions set snapshot=app_private.expense_json(saved) where expense_id=saved;
    insert into app_private.expense_moves(expense_id,from_expense_id,from_trip_id,moved_by) values(saved,e.id,e.trip_id,p_account);
    moved:=moved||saved;
  end loop;
  perform set_config('app.space_id',coalesce(previous,''),true);
  return moved;
end $$;

-- Where these expenses can go, and what each space would need first.
create function app_api.move_options(p_hash text,p_expenses uuid[]) returns jsonb
language plpgsql security definer set search_path='' as $$
declare account app_private.accounts; result jsonb;
begin
  account:=app_private.require_account(p_hash);
  if p_expenses is null or cardinality(p_expenses) not between 1 and 50 or array_position(p_expenses,null) is not null
    then raise exception using errcode='22023',message='invalid_move'; end if;
  if (select count(*) from app_private.expenses e where e.id=any(p_expenses) and e.state='active' and app_private.can_move(account.id,e))
    <>(select count(distinct i) from unnest(p_expenses) i) then raise exception using errcode='42501',message='move_forbidden'; end if;
  with asked as materialized (
    select e.id,e.trip_id,e.payer_id,t.loose or t.space_kind='personal' as personal from app_private.expenses e join app_private.trip t on t.id=e.trip_id where e.id=any(p_expenses)
  ), states as materialized (
    select trip_id,app_private.cover_state(trip_id) as state from (select distinct trip_id from asked) a
  ), people as materialized (
    select a.id as expense,p.participant,p.account,app_private.person_name(p.participant) as name,p.participant=a.payer_id as payer
    from asked a cross join lateral app_private.expense_people(a.id) p
  ), spaces as materialized (
    select t.*,l as link,app_private.space_role(t.id,account.id) in ('creator','organizer') as adds,m.pinned_at
    from app_private.space_members m join app_private.trip t on t.id=m.trip_id and not t.loose
    cross join lateral app_private.member_link(t.id,account.id) l
    where m.account_id=account.id and l.id is not null
      and not exists(select 1 from asked a where a.trip_id=t.id or (a.personal and t.space_kind='personal'))
  ), known as materialized (
    select c.person_id from app_private.contacts_of(account.id) c
  ), needs as materialized (
    select s.id as space,p.expense,p.account,p.name,p.payer,r.participant_id,guest.login_link_id is null and guest.created_by=account.id as mine,
      -- Personal takes contacts by itself, as when an expense is entered there.
      case when s.space_kind='personal' then coalesce(p.account=account.id or p.account in (select person_id from known) or (guest.login_link_id is null and guest.created_by=account.id),false)
        else r.participant_id is not null end as present,
      coalesce(s.space_kind='shared' and s.adds and p.account in (select person_id from known) and (guest.login_link_id is not null or guest.created_by=account.id)
        and not exists(select 1 from app_private.space_members k where k.trip_id=s.id and k.account_id=p.account),false) as can_add
    from spaces s cross join people p left join app_private.accounts guest on guest.id=p.account
    left join lateral app_private.member_link(s.id,p.account) r on true
  )
  select jsonb_build_object(
    'settled',(select coalesce(jsonb_agg(a.id order by a.id),'[]'::jsonb) from asked a join states s using(trip_id) where app_private.settled_among(s.state,array[a.id])),
    'spaces',(select coalesce(jsonb_agg(jsonb_build_object('id',s.id,'name',s.name,'kind',s.space_kind,'balanceType',s.balance_type,'image',(select i.version from app_private.space_images i where i.trip_id=s.id),
      'members',(select count(*) from app_private.space_members m join app_private.access_links l on l.id=m.link_id and l.role='participant' and l.revoked_at is null where m.trip_id=s.id),
      'missing',(select coalesce(jsonb_agg(jsonb_build_object('id',x.account,'name',x.name,'canAdd',x.can_add,'expenses',x.expenses) order by x.name,x.account),'[]'::jsonb)
        from (select n.account,n.name,n.can_add,jsonb_agg(n.expense order by n.expense) as expenses from needs n where n.space=s.id and not n.present group by 1,2,3) x),
      -- Expenses this person cannot record there for whoever paid them.
      'payer',(select coalesce(jsonb_agg(n.expense order by n.expense),'[]'::jsonb) from needs n where n.space=s.id and n.payer and not coalesce(
        n.account=account.id or (s.link).role='admin' or case when n.participant_id is not null then app_private.manages_participant(s.link,n.participant_id)
          else n.mine and (s.space_kind='personal' or n.can_add) end,false)),
      'covers',(select coalesce(jsonb_agg(a.id order by a.id),'[]'::jsonb) from asked a where s.balance_type='group' and exists(select 1 from app_private.expense_covers c where c.expense_id=a.id)))
      order by s.pinned_at nulls last,(s.space_kind='personal') desc,s.name,s.id),'[]'::jsonb) from spaces s)) into result;
  return result;
end $$;

-- The balances it leaves, computed with the operation itself, which is undone.
create function app_api.move_preview(p_hash text,p_parts jsonb,p_target uuid,p_add uuid[]) returns jsonb
language plpgsql security definer set search_path='' as $$
declare account app_private.accounts; previous text:=coalesce(current_setting('app.space_id',true),''); moved uuid[]; origins uuid[]; netted uuid[]; spot uuid; old_books jsonb:='{}'; new_books jsonb:='{}'; members jsonb:='{}';
  before jsonb; after jsonb;
begin
  account:=app_private.require_account(p_hash);
  begin
    if jsonb_typeof(p_parts) is distinct from 'array' then raise exception using errcode='22023',message='invalid_move'; end if;
    select array_agg(distinct e.trip_id) into origins from app_private.expenses e where e.id in (select (v->>'expense')::uuid from jsonb_array_elements(p_parts) v)
      and (app_private.member_link(e.trip_id,account.id)).id is not null;
    select coalesce(array_agg(id),'{}') into netted from app_private.trip where id=any(origins||p_target) and balance_type='group' and (app_private.member_link(id,account.id)).id is not null;
    foreach spot in array netted loop
      perform set_config('app.space_id',spot::text,true);
      old_books:=old_books||jsonb_build_object(spot,app_api.payment_context(p_hash));
    end loop;
    perform set_config('app.space_id',previous,true);
    select coalesce(jsonb_object_agg(person||' '||currency,amount),'{}'::jsonb) into before from app_private.pair_nets(account.id,origins||p_target) where amount<>0;
    moved:=app_private.move_expenses(p_hash,account.id,p_parts,p_target,p_add);
    select coalesce(jsonb_object_agg(person||' '||currency,amount),'{}'::jsonb) into after
      from app_private.pair_nets(account.id,origins||p_target||(select array_agg(trip_id) from app_private.expenses where id=any(moved))) where amount<>0;
    foreach spot in array netted loop
      perform set_config('app.space_id',spot::text,true);
      new_books:=new_books||jsonb_build_object(spot,app_api.payment_context(p_hash));
      members:=members||(select jsonb_object_agg(l.participant_id,jsonb_build_object('id',a.id,'name',a.display_name)) from app_private.space_members m
        join app_private.access_links l on l.id=m.link_id and l.participant_id is not null join app_private.accounts a on a.id=m.account_id where m.trip_id=spot);
    end loop;
    raise exception using errcode='MV001',message='preview_done';
  exception when sqlstate 'MV001' then null;
  end;
  -- Between people nothing changes: only where it is written.
  if before=after and cardinality(netted)=0 then return jsonb_build_object('people','[]'::jsonb,'books','[]'::jsonb,'members',members); end if;
  return jsonb_build_object('members',members,
    'books',(select coalesce(jsonb_agg(jsonb_build_object('before',value,'after',new_books->key)),'[]'::jsonb) from jsonb_each(old_books)),
    'people',(select coalesce(jsonb_agg(jsonb_build_object('id',n.person,'name',a.display_name,'currency',n.currency,'beforeMinor',trunc(n.was)::text,'afterMinor',trunc(n.now)::text) order by a.display_name,n.person,n.currency),'[]'::jsonb)
      from (select person,currency,sum(was) as was,sum(now) as now from (
          select person,currency,amount as was,amount as now from app_private.pair_nets(account.id,null)
          union all select split_part(key,' ',1)::uuid,split_part(key,' ',2),0,-value::numeric from jsonb_each_text(before)
          union all select split_part(key,' ',1)::uuid,split_part(key,' ',2),0,value::numeric from jsonb_each_text(after)
        ) x group by 1,2) n join app_private.accounts a on a.id=n.person));
end $$;

create function app_api.move_confirm(p_hash text,p_key uuid,p_parts jsonb,p_target uuid,p_add uuid[]) returns jsonb
language plpgsql security definer set search_path='' as $$
declare account app_private.accounts; anchor app_private.access_links; saved app_private.idempotency_keys; request jsonb; result jsonb;
begin
  account:=app_private.require_account(p_hash);
  anchor:=app_private.require_unscoped_session(p_hash);
  if p_key is null then raise exception using errcode='22023',message='invalid_move'; end if;
  perform 1 from app_private.accounts where id=account.id for update;
  request:=jsonb_build_object('parts',p_parts,'target',p_target,'add',to_jsonb(coalesce(p_add,'{}')));
  select * into saved from app_private.idempotency_keys where actor_link_id=anchor.id and scope='move' and key=p_key;
  if found then
    if saved.request<>request then raise exception using errcode='23505',message='idempotency_conflict'; end if;
    return saved.result;
  end if;
  result:=jsonb_build_object('expenses',to_jsonb(app_private.move_expenses(p_hash,account.id,p_parts,p_target,p_add)));
  insert into app_private.idempotency_keys(actor_link_id,scope,key,request,result) values(anchor.id,'move',p_key,request,result);
  return result;
end $$;

-- Who moved it and from where. The name of a space is only for its members.
create function app_private.move_note(p_expense uuid,p_account uuid) returns jsonb
language sql stable set search_path='' as $$
  select coalesce((select jsonb_build_object('moved',jsonb_build_object('by',a.display_name,'mine',v.moved_by=p_account,'on',(v.moved_at at time zone 'America/Lima')::date,
      'from',case when t.loose or t.space_kind='personal' then 'Personal' when (app_private.member_link(t.id,p_account)).id is not null then t.name end))
    from app_private.expense_moves v join app_private.trip t on t.id=v.from_trip_id join app_private.accounts a on a.id=v.moved_by
    where v.expense_id=p_expense),'{}'::jsonb);
$$;

-- Every replacement must match the reviewed definition exactly once.
do $patch$
declare item record; source text;
begin
  for item in select * from (values
    ('app_api.list_expenses(text)','declare v_actor app_private.access_links; me uuid;','declare v_actor app_private.access_links; me uuid; reader uuid;'),
    ('app_api.list_expenses(text)','  settled:=app_private.settled_parts(v_actor.trip_id);','  select account_id into reader from app_private.space_members where link_id=v_actor.id;'||chr(10)||'  settled:=app_private.settled_parts(v_actor.trip_id);'),
    ('app_api.list_expenses(text)','app_private.expense_view(e.id,settled) as value','app_private.expense_view(e.id,settled)||app_private.move_note(e.id,reader) as value'),
    ('app_api.list_expenses(text)','||jsonb_build_object(''ledgerId'',t.id)','||jsonb_build_object(''ledgerId'',t.id)||app_private.move_note(e.id,reader)'),
    ('app_api.month_expenses(text,date)','jsonb_agg(app_private.expense_view(e.id,b.settled)||','jsonb_agg(app_private.expense_view(e.id,b.settled)||app_private.move_note(e.id,account.id)||jsonb_build_object(''ledgerId'',e.trip_id)||')
  ) v(name,old,new) loop
    source:=pg_get_functiondef(item.name::regprocedure);
    if (length(source)-length(replace(source,item.old,'')))<>length(item.old) then raise exception 'Unexpected definition of %',item.name; end if;
    execute replace(source,item.old,item.new);
  end loop;
end $patch$;

revoke all on function app_private.participant_account(uuid),app_private.member_link(uuid,uuid),app_private.can_move(uuid,app_private.expenses),
  app_private.expense_people(uuid),app_private.settled_among(jsonb,uuid[]),app_private.pair_nets(uuid,uuid[]),
  app_private.move_expenses(text,uuid,jsonb,uuid,uuid[]),app_private.move_note(uuid,uuid),
  app_api.move_options(text,uuid[]),app_api.move_preview(text,jsonb,uuid,uuid[]),app_api.move_confirm(text,uuid,jsonb,uuid,uuid[]) from public;
grant execute on function app_api.move_options(text,uuid[]),app_api.move_preview(text,jsonb,uuid,uuid[]),app_api.move_confirm(text,uuid,jsonb,uuid,uuid[]) to cusco_bff;

commit;
