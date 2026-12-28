begin;

-- ADR044: an expense of Personal can be shared. Each shared one keeps its own
-- private ledger (`trip.loose`) with only the people who take part in it, so
-- nobody can ever reach anything else of somebody's Personal space.
drop index app_private.loose_space_per_account;
create index loose_spaces_per_account on app_private.trip(owner_account_id) where loose;

-- Whoever recorded the expense, and whoever takes part in it or in a payment.
create function app_private.space_open(p_space uuid,p_account uuid) returns boolean
language sql stable set search_path='' as $$
  select case when not t.loose then t.space_kind='shared' or t.owner_account_id=p_account
    else t.owner_account_id=p_account or exists(select 1 from app_private.space_members m join app_private.access_links l on l.id=m.link_id
      where m.trip_id=t.id and m.account_id=p_account and (
        exists(select 1 from app_private.expenses e where e.trip_id=t.id and e.state='active' and (e.payer_id=l.participant_id
          or exists(select 1 from app_private.expense_splits s where s.expense_id=e.id and s.participant_id=l.participant_id)))
        or exists(select 1 from app_private.payments y where y.trip_id=t.id and l.participant_id in (y.sender_id,y.receiver_id))
        or exists(select 1 from app_private.cross_space_effects x cross join lateral jsonb_array_elements(x.applications) v
          where x.trip_id=t.id and l.participant_id::text in (v->>'senderId',v->>'receiverId')))) end
  from app_private.trip t where t.id=p_space;
$$;

-- In Personal everybody else is identified by their account, since each shared
-- expense has its own participants. Translates one of them in either direction.
create function app_private.personal_ids(p_value jsonb,p_space uuid,p_account uuid,p_inside boolean) returns jsonb
language plpgsql stable set search_path='' as $$
declare item record; result text:=p_value::text;
begin
  for item in select l.participant_id::text as inside,case when m.account_id=p_account then (
        select o.participant_id from app_private.trip t join app_private.space_members n on n.trip_id=t.id and n.account_id=p_account
        join app_private.access_links o on o.id=n.link_id where t.owner_account_id=p_account and t.space_kind='personal')
      else m.account_id end::text as outside
    from app_private.space_members m join app_private.access_links l on l.id=m.link_id where m.trip_id=p_space
  loop
    result:=case when p_inside then replace(result,item.outside,item.inside) else replace(result,item.inside,item.outside) end;
  end loop;
  return result::jsonb;
end $$;

-- Saves an expense of Personal that somebody else takes part in, in its own
-- ledger. Null when it only concerns the owner.
create function app_private.mutate_shared(p_actor app_private.access_links,p_hash text,p_key uuid,p_command jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare me uuid; spot uuid; owner uuid; person uuid; used uuid; people uuid[]; command jsonb:=p_command; result jsonb;
begin
  select owner_account_id into me from app_private.trip where id=p_actor.trip_id;
  if p_command->>'operation' in ('create','update') then
    select coalesce(array_agg(distinct v::uuid),'{}') into people from (
      select p_command->>'payerId' as v union all select s->>'participantId' from jsonb_array_elements(p_command->'splits') s
    ) ids where v is not null and v::uuid<>p_actor.participant_id;
  end if;
  if p_command->>'operation'='create' then
    if cardinality(people)=0 then return null; end if;
    insert into app_private.trip(name,space_kind,owner_account_id,loose) values('Personal','shared',me,true) returning id,owner_account_id into spot,owner;
    update app_private.trip set configuration_chosen_by=app_private.add_space_member(spot,me),configuration_chosen_at=clock_timestamp() where id=spot;
  else
    select t.id,t.owner_account_id into spot,owner from app_private.expenses e join app_private.trip t on t.id=e.trip_id and t.loose
      join app_private.space_members m on m.trip_id=t.id and m.account_id=me
      where e.id=(p_command->>'id')::uuid and app_private.space_open(t.id,me) for update of t;
    if not found then return null; end if;
  end if;
  foreach person in array coalesce(people,'{}') loop
    if exists(select 1 from app_private.space_members where trip_id=spot and account_id=person) then continue; end if;
    -- Only whoever recorded it adds people: their contacts, or somebody unnamed.
    if owner<>me or not (exists(select 1 from app_private.contacts_of(me) c where c.person_id=person)
      or exists(select 1 from app_private.accounts a where a.id=person and a.created_by=me and a.login_link_id is null))
      then raise exception using errcode='42501',message='person_forbidden'; end if;
    used:=person;
    -- «Persona 2» of another expense is somebody else.
    if exists(select 1 from app_private.accounts a join app_private.space_members m on m.account_id=a.id where a.id=person and a.display_name ~ '^Persona [0-9]+$') then
      insert into app_private.accounts(display_name,created_by) select display_name,me from app_private.accounts where id=person returning id into used;
      command:=replace(command::text,person::text,used::text)::jsonb;
    end if;
    perform app_private.add_space_member(spot,used);
  end loop;
  perform set_config('app.space_id',spot::text,true);
  result:=app_api.mutate_expense(p_hash,p_key,app_private.personal_ids(command,spot,me,true));
  perform set_config('app.space_id',p_actor.trip_id::text,true);
  return app_private.personal_ids(result,spot,me,false)||jsonb_build_object('ledgerId',spot);
end $$;

-- Accounts for the names or the number of people asked for. A name is one of
-- the contacts, or becomes one, so retries never duplicate anybody.
create function app_api.personal_people(p_hash text,p_names text[],p_unnamed integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare account app_private.accounts; item text; person uuid; matches uuid[]; found_ids uuid[]:='{}'; label text;
begin
  account:=app_private.require_account(p_hash);
  if p_names is null or cardinality(p_names)>30 or p_unnamed is null or p_unnamed not between 0 and 49
    or exists(select 1 from unnest(p_names) n(name) where name is null or length(btrim(name)) not between 1 and 100)
    then raise exception using errcode='22023',message='invalid_person'; end if;
  perform 1 from app_private.accounts where id=account.id for update;
  if (select count(*) from app_private.accounts where created_by=account.id)>=2000 then raise exception using errcode='22023',message='too_many_people'; end if;
  foreach item in array p_names loop
    select array_agg(c.person_id) into matches from app_private.contacts_of(account.id) c where lower(btrim(c.name))=lower(btrim(item));
    if cardinality(matches)>1 then return jsonb_build_object('ambiguous',btrim(item)); end if;
    person:=matches[1];
    if person is null then insert into app_private.accounts(display_name,created_by) values(btrim(item),account.id) returning id into person; end if;
    if not person=any(found_ids) then found_ids:=found_ids||person; end if;
  end loop;
  for number in 2..p_unnamed+1 loop
    label:='Persona '||number;
    select a.id into person from app_private.accounts a where a.created_by=account.id and a.login_link_id is null and a.display_name=label
      and not exists(select 1 from app_private.space_members m where m.account_id=a.id) order by a.id limit 1;
    if not found then insert into app_private.accounts(display_name,created_by) values(label,account.id) returning id into person; end if;
    found_ids:=found_ids||person;
  end loop;
  return jsonb_build_object('people',to_jsonb(found_ids));
end $$;
drop function app_api.loose_unnamed(text,integer);
drop function app_api.loose_people(text,text[]);
drop function app_private.loose_contact(uuid,uuid,text);

create or replace function app_api.session_context(p_session_hash text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v_actor app_private.access_links; v_participants jsonb; me uuid;
begin
  v_actor:=app_private.require_session(p_session_hash);
  select owner_account_id into me from app_private.trip where id=v_actor.trip_id and space_kind='personal';
  if me is not null then
    -- Its owner, and whoever an expense is or can be shared with.
    select jsonb_build_array(jsonb_build_object('id',p.id,'displayName',p.display_name))||coalesce((
        select jsonb_agg(jsonb_build_object('id',o.id,'displayName',o.name)
          ||case when o.guest then '{"managed":true}'::jsonb else '{}'::jsonb end order by o.id)
        from (select distinct on (a.id) a.id,found.name,a.login_link_id is null and a.created_by=me as guest from (
            select c.person_id,c.name,1 as priority from app_private.contacts_of(me) c
            union all
            select u.id,u.display_name,2 from app_private.accounts u where u.created_by=me and u.login_link_id is null and u.display_name ~ '^Persona [0-9]+$'
              and not exists(select 1 from app_private.space_members s where s.account_id=u.id)
            union all
            select theirs.account_id,q.display_name,3 from app_private.space_members mine join app_private.trip t on t.id=mine.trip_id and t.loose
              join app_private.space_members theirs on theirs.trip_id=t.id and theirs.account_id<>me
              join app_private.access_links l on l.id=theirs.link_id join app_private.participants q on q.id=l.participant_id
              where mine.account_id=me and app_private.space_open(t.id,me)
          ) found join app_private.accounts a on a.id=found.person_id order by a.id,found.priority) o),'[]'::jsonb)
      into v_participants from app_private.participants p where p.id=v_actor.participant_id;
    return jsonb_build_object('role',v_actor.role,'participantId',v_actor.participant_id,'participants',v_participants,'personal',true);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'displayName',p.display_name)
      || case when app_private.manages_participant(v_actor,p.id) then '{"managed":true}'::jsonb else '{}'::jsonb end
      order by p.id),'[]'::jsonb)
    into v_participants from app_private.participants p where p.trip_id=v_actor.trip_id and p.active;
  return jsonb_build_object('role',v_actor.role,'participantId',v_actor.participant_id,'participants',v_participants);
end $$;

create or replace function app_api.list_expenses(p_session_hash text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v_actor app_private.access_links; me uuid;
begin
  v_actor:=app_private.require_session(p_session_hash);
  select owner_account_id into me from app_private.trip where id=v_actor.trip_id and space_kind='personal';
  return (select coalesce(jsonb_agg(value order by spent_on desc,id),'[]'::jsonb) from (
    select e.id,e.spent_on,app_private.expense_json(e.id) as value from app_private.expenses e where e.trip_id=v_actor.trip_id and e.state='active'
    union all
    select e.id,e.spent_on,app_private.personal_ids(app_private.expense_json(e.id),t.id,me,false)||jsonb_build_object('ledgerId',t.id)
    from app_private.space_members m join app_private.trip t on t.id=m.trip_id and t.loose
      join app_private.expenses e on e.trip_id=t.id and e.state='active'
    where m.account_id=me and app_private.space_open(t.id,me)
  ) listed);
end $$;

-- What Personal shows also counts when looking for a possible duplicate.
create or replace function app_private.import_duplicates(p_trip uuid,p_row jsonb) returns jsonb
language sql stable set search_path='' as $$
 select coalesce(jsonb_agg(e.id order by e.id),'[]'::jsonb)
 from app_private.expenses e where e.state='active'
 and e.amount_minor::text=p_row->>'amountMinor' and e.currency=p_row->>'currency'
 and e.spent_on::text=p_row->>'spentOn'
 and (e.trip_id=p_trip or exists(select 1 from app_private.trip p join app_private.space_members m on m.account_id=p.owner_account_id and m.trip_id=e.trip_id
   join app_private.trip x on x.id=e.trip_id and x.loose
   where p.id=p_trip and p.space_kind='personal' and app_private.space_open(x.id,p.owner_account_id)));
$$;

-- Everybody follows the same rule again: who has a login acts for themselves.
create or replace function app_private.manages_guest(p_space uuid,p_account uuid,p_guest uuid) returns boolean
language sql stable set search_path='' as $$
  select exists(select 1 from app_private.space_members m join app_private.trip t on t.id=m.trip_id
    join app_private.accounts guest on guest.id=m.account_id
    where m.trip_id=p_space and m.account_id=p_guest and p_guest<>p_account and t.space_kind='shared'
      and guest.login_link_id is null and guest.created_by is not null
      and case app_private.space_role(p_space,p_account) when 'creator' then true
        when 'organizer' then guest.created_by=p_account else false end);
$$;

-- Besides each space, the expenses behind its amount.
create or replace function app_private.cross_space_plan(p_actor uuid,p_other uuid,p_currency text) returns jsonb
language sql stable set search_path='' as $$
  with pair as materialized (
    select p.*,t.loose,app_private.group_snapshot_json(p.space_id) as ledger
    from app_private.cross_space_pair(p_actor,p_other) p join app_private.trip t on t.id=p.space_id
  ), parts as (
    select p.space_id,p.space_name,p.loose,p.version,p.actor_link,p.configured,v,
      trunc((v->>'remainingMinor')::numeric) as amount,
      trunc((v->>'pendingMinor')::numeric) as reserved,
      v->>'receiverId'=p.actor_participant::text as receivable
    from pair p cross join lateral (
      select value from jsonb_array_elements(p.ledger->'positions')
      union all
      select value||jsonb_build_object('creditId',value->>'eventId','remainingMinor',value->>'amountMinor','pendingMinor','0')
      from jsonb_array_elements(p.ledger->'groupCredits')
    ) entries(v)
    where v->>'currency'=p_currency and (v->>'remainingMinor')::numeric>0 and (
      (v->>'senderId'=p.other_participant::text and v->>'receiverId'=p.actor_participant::text)
      or (v->>'receiverId'=p.other_participant::text and v->>'senderId'=p.actor_participant::text)
    )
  ), totals as (
    -- The shared expenses of Personal are shown as one space.
    select case when p.loose then null else p.space_id end as space_id,p.loose,p.space_name,
      trunc(sum(e.amount * case when e.receiver_id=p.actor_participant then 1 else -1 end)) as amount
    from pair p cross join lateral app_private.space_balance_edges(p.space_id) e
    where e.currency=p_currency and (
      (e.sender_id=p.other_participant and e.receiver_id=p.actor_participant)
      or (e.receiver_id=p.other_participant and e.sender_id=p.actor_participant)
    )
    group by 1,2,3 having count(*) filter(where e.amount<>0)>0
  ), origins as (
    select p.space_id,p.loose,e.id,e.description,e.spent_on,sum(p.amount * case when p.receivable then 1 else -1 end) as amount
    from parts p left join app_private.expenses e on e.id=(p.v->>'expenseId')::uuid and p.v->>'creditId' is null
    group by 1,2,3,4,5
  ), warnings as (
    select exists (select 1 from pair p cross join lateral jsonb_array_elements(p.ledger->'reconciliationRequired') v
      where v->>'currency'=p_currency and (
        (v->>'senderId'=p.other_participant::text and v->>'receiverId'=p.actor_participant::text)
        or (v->>'receiverId'=p.other_participant::text and v->>'senderId'=p.actor_participant::text)
      )) as reconcile
  )
  select jsonb_build_object('currency',p_currency,'otherId',p_other,
    'netMinor',(select coalesce(sum(amount),0)::text from totals),
    'spaces',(select coalesce(jsonb_agg(jsonb_build_object('id',coalesce(space_id::text,'personal'),'name',space_name,'amountMinor',amount::text,
        'expenses',(select coalesce(jsonb_agg(jsonb_build_object('description',o.description,'spentOn',o.spent_on,'amountMinor',o.amount::text)
          order by o.spent_on desc nulls last,o.id),'[]'::jsonb) from origins o where o.loose=totals.loose and (o.loose or o.space_id=totals.space_id)))
      order by space_name,space_id),'[]'::jsonb) from totals),
    'blocked',coalesce(bool_or(reserved>0 or not configured),false) or (select reconcile from warnings),
    'parts',coalesce(jsonb_agg(jsonb_build_object('spaceId',space_id,'spaceName',space_name,'version',version,
      'expenseId',v->>'expenseId','creditId',v->>'creditId','currency',p_currency,'senderId',v->>'senderId','receiverId',v->>'receiverId',
      'amountMinor',amount::text,'receivable',receivable)
      order by space_id,v->>'expenseId',v->>'creditId',v->>'senderId'),'[]'::jsonb))
  from parts;
$$;

-- What the account took part in during a month, in every space, with its split.
create function app_api.month_expenses(p_hash text,p_month date) returns jsonb
language plpgsql security definer set search_path='' as $$
declare account app_private.accounts;
begin
  account:=app_private.require_account(p_hash);
  perform app_private.require_unscoped_session(p_hash);
  return (select coalesce(jsonb_agg(app_private.expense_json(e.id)||jsonb_build_object(
      'spaceId',case when t.loose then (select o.id from app_private.trip o where o.owner_account_id=account.id and o.space_kind='personal') else t.id end,
      'spaceName',t.name,'me',l.participant_id,
      'canEdit',l.role='admin' or e.payer_id=l.participant_id or app_private.manages_participant(l,e.payer_id),
      'names',(select jsonb_object_agg(q.id,q.display_name) from app_private.participants q where q.trip_id=t.id and (q.id=e.payer_id
        or exists(select 1 from app_private.expense_splits x where x.expense_id=e.id and x.participant_id=q.id))))
      order by e.spent_on desc,e.id),'[]'::jsonb)
    from app_private.space_members m join app_private.trip t on t.id=m.trip_id
    join app_private.access_links l on l.id=m.link_id join app_private.participants p on p.id=l.participant_id
    join app_private.expense_splits s on s.trip_id=t.id and s.participant_id=l.participant_id
    join app_private.expenses e on e.id=s.expense_id and e.state='active' and e.spent_on>=p_month and e.spent_on<p_month+interval '1 month'
    where m.account_id=account.id and l.revoked_at is null and (l.expires_at is null or l.expires_at>clock_timestamp())
      and (l.role='admin' or p.active) and app_private.space_open(t.id,account.id));
end $$;

-- Every replacement must match the reviewed definition exactly once.
do $patch$
declare item record; source text;
begin
  for item in select * from (values
    ('app_private.require_session(text)','((t.space_kind=''shared'' and not t.loose) or t.owner_account_id=a.id)','app_private.space_open(t.id,a.id)'),
    ('app_private.space_role(uuid,uuid)','((t.space_kind=''shared'' and not t.loose) or t.owner_account_id=p_account)','app_private.space_open(t.id,p_account)'),
    ('app_private.cross_space_pair(uuid,uuid)',' and (not t.loose or exists(select 1 from app_private.accounts g where g.id=p_other and g.login_link_id is null))',''),
    ('app_api.mutate_expense(text,uuid,jsonb)','  if v_op <> ''create'' then
    v_id :=','  if exists(select 1 from app_private.trip where id=v_actor.trip_id and space_kind=''personal'') then
    v_result:=app_private.mutate_shared(v_actor,p_session_hash,p_key,p_command);
    if v_result is not null then
      insert into app_private.idempotency_keys(actor_link_id,scope,key,request,result) values(v_actor.id,''expense'',p_key,p_command,v_result);
      return v_result;
    end if;
  end if;
  -- The ledger of a shared expense never holds a second one.
  if v_op=''create'' and exists(select 1 from app_private.trip t join app_private.expenses e on e.trip_id=t.id where t.id=v_actor.trip_id and t.loose) then
    raise exception using errcode=''42501'',message=''expense_forbidden''; end if;
  if v_op <> ''create'' then
    v_id :='),
    ('app_api.space_dashboard(text,date)','select t.id,t.name,t.space_kind,t.owner_account_id,l.participant_id,m.pinned_at','select t.id,t.name,t.space_kind,t.owner_account_id,l.participant_id,m.pinned_at,t.loose,
        case when t.loose then (select o.id from app_private.trip o where o.owner_account_id=account.id and o.space_kind=''personal'') else t.id end as shown'),
    ('app_api.space_dashboard(text,date)','((t.space_kind=''shared'' and not t.loose) or t.owner_account_id=account.id)','app_private.space_open(t.id,account.id) and (not t.loose or exists(select 1 from app_private.expenses e where e.trip_id=t.id))'),
    ('app_api.space_dashboard(text,date)','s.amount_minor as share,m.id as space_id,m.name','s.amount_minor as share,m.shown as space_id,m.name'),
    ('app_api.space_dashboard(text,date)','a.display_name,
        a.login_link_id is not null and exists(select 1 from app_private.trip x where x.id=m.id and x.loose) as apart','a.display_name'),
    ('app_api.space_dashboard(text,date)','select o.account_id,o.display_name,o.apart,m.id,m.name,leg.currency,','select o.account_id,o.display_name,m.shown as id,m.name,leg.currency,'),
    ('app_api.space_dashboard(text,date)','group by o.account_id,o.display_name,o.apart,m.id,m.name,leg.currency','group by o.account_id,o.display_name,m.shown,m.name,leg.currency'),
    ('app_api.space_dashboard(text,date)','select account_id,display_name,apart,max(changed_at)','select account_id,display_name,max(changed_at)'),
    ('app_api.space_dashboard(text,date)','from open_rows group by account_id,display_name,apart','from open_rows group by account_id,display_name'),
    ('app_api.space_dashboard(text,date)','''apart'',case when apart then (select x.id from app_private.trip x where x.owner_account_id=account.id and x.loose) end,',''),
    ('app_api.space_dashboard(text,date)','jsonb_build_object(''id'',id,''name'',name,','jsonb_build_object(''id'',id,''name'',case when member.loose then (select e.description from app_private.expenses e where e.trip_id=member.id limit 1) else name end,'),
    ('app_api.space_dashboard(text,date)','where t.loose and t.owner_account_id=account.id order by','where t.loose and exists(select 1 from member v where v.id=t.id) order by')
  ) as patches(target,old_text,new_text)
  loop
    source:=pg_get_functiondef(item.target::regprocedure);
    if (length(source)-length(replace(source,item.old_text,'')))/length(item.old_text)<>1 then
      raise exception 'Unexpected definition of %: %',item.target,left(item.old_text,60);
    end if;
    execute replace(source,item.old_text,item.new_text);
  end loop;
end $patch$;

-- Each one-off expense saved so far gets its own ledger, with the same people,
-- amounts and history. The emptied ledger stays, out of everybody's sight.
do $move$
declare old_space record; item record; member record; spot uuid; link uuid; links jsonb; ids text[][]; version_text text; pair text[]; before jsonb; after jsonb;
begin
  for old_space in select t.id,t.owner_account_id,t.configuration_chosen_at from app_private.trip t where t.loose
    and exists(select 1 from app_private.expenses e where e.trip_id=t.id) order by t.id for update
  loop
    if exists(select 1 from app_private.payments where trip_id=old_space.id) or exists(select 1 from app_private.cross_space_effects where trip_id=old_space.id)
      or exists(select 1 from app_private.bilateral_events where trip_id=old_space.id) or exists(select 1 from app_private.group_events where trip_id=old_space.id)
      then raise exception 'One-off expenses with payments need their own review'; end if;
    select jsonb_object_agg(k,v) into before from (select sender.account_id||' '||receiver.account_id||' '||b.currency as k,sum(b.amount) as v
      from app_private.space_balance_edges(old_space.id) b
      join app_private.access_links s on s.participant_id=b.sender_id join app_private.space_members sender on sender.link_id=s.id
      join app_private.access_links r on r.participant_id=b.receiver_id join app_private.space_members receiver on receiver.link_id=r.id group by 1) q;
    after:='{}';
    for item in select * from app_private.expenses where trip_id=old_space.id order by id loop
      insert into app_private.trip(name,space_kind,owner_account_id,loose) values('Personal','shared',old_space.owner_account_id,true) returning id into spot;
      links:='{}'; ids:='{}';
      for member in select m.account_id,m.link_id,l.participant_id,p.display_name from app_private.space_members m
        join app_private.access_links l on l.id=m.link_id join app_private.participants p on p.id=l.participant_id
        where m.trip_id=old_space.id and (m.account_id=old_space.owner_account_id or p.id=item.payer_id
          or exists(select 1 from app_private.expense_splits s where s.expense_id=item.id and s.participant_id=p.id)
          or exists(select 1 from app_private.expense_revisions v where v.expense_id=item.id and v.snapshot::text like '%'||p.id||'%'))
      loop
        link:=app_private.add_space_member(spot,member.account_id);
        links:=links||jsonb_build_object(member.link_id,link);
        ids:=ids||array[[member.participant_id::text,(select participant_id::text from app_private.access_links where id=link)]];
        update app_private.participants set display_name=member.display_name where id=(select participant_id from app_private.access_links where id=link);
        if member.account_id=old_space.owner_account_id then
          update app_private.trip set configuration_chosen_by=link,configuration_chosen_at=old_space.configuration_chosen_at where id=spot; end if;
      end loop;
      create temp table moved_splits on commit drop as select * from app_private.expense_splits where expense_id=item.id;
      delete from app_private.expense_splits where expense_id=item.id;
      version_text:=item.items::text;
      foreach pair slice 1 in array ids loop version_text:=replace(version_text,pair[1],pair[2]); end loop;
      update app_private.expenses set trip_id=spot,items=version_text::jsonb,
        payer_id=(select ids[i][2]::uuid from generate_subscripts(ids,1) i where ids[i][1]=item.payer_id::text),
        created_by=(links->>item.created_by::text)::uuid,updated_by=(links->>item.updated_by::text)::uuid where id=item.id;
      insert into app_private.expense_splits(trip_id,expense_id,participant_id,amount_minor)
        select spot,item.id,(select ids[i][2]::uuid from generate_subscripts(ids,1) i where ids[i][1]=s.participant_id::text),s.amount_minor from moved_splits s;
      drop table moved_splits;
      foreach pair slice 1 in array ids loop
        update app_private.expense_revisions set snapshot=replace(snapshot::text,pair[1],pair[2])::jsonb where expense_id=item.id;
      end loop;
      update app_private.expense_revisions set actor_link_id=(links->>actor_link_id::text)::uuid where expense_id=item.id;
      update app_private.audit_events set trip_id=spot,actor_link_id=(links->>actor_link_id::text)::uuid where entity_id=item.id;
      update app_private.trip set ledger_version=item.version+1 where id=spot;
      select jsonb_object_agg(coalesce(a.key,q.k),coalesce(a.value::numeric,0)+coalesce(q.v,0)) into after from jsonb_each_text(after) a full join (
        select sender.account_id||' '||receiver.account_id||' '||b.currency as k,sum(b.amount) as v from app_private.space_balance_edges(spot) b
        join app_private.access_links s on s.participant_id=b.sender_id join app_private.space_members sender on sender.link_id=s.id
        join app_private.access_links r on r.participant_id=b.receiver_id join app_private.space_members receiver on receiver.link_id=r.id group by 1) q on q.k=a.key;
      after:=coalesce(after,'{}');
    end loop;
    if coalesce(before,'{}') is distinct from after then raise exception 'Balances changed while moving one-off expenses'; end if;
  end loop;
end $move$;

revoke all on function app_private.space_open(uuid,uuid),app_private.personal_ids(jsonb,uuid,uuid,boolean),
  app_private.mutate_shared(app_private.access_links,text,uuid,jsonb),app_api.personal_people(text,text[],integer),app_api.month_expenses(text,date) from public;
grant execute on function app_api.personal_people(text,text[],integer),app_api.month_expenses(text,date) to cusco_bff;

commit;
