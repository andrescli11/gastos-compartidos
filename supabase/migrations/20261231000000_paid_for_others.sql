begin;

-- ADR046: somebody can pay another person's part of an expense. Who consumed
-- what (`expense_splits`) never changes; this only says who owes it instead.
-- Lent (`gift` false): the person owes it to whoever pays for them, who owes it
-- to the payer. Invited (`gift` true): only the second debt exists.
create table app_private.expense_covers (
  trip_id uuid not null,
  expense_id uuid not null,
  participant_id uuid not null,
  covered_by uuid not null,
  gift boolean not null,
  created_by uuid not null references app_private.access_links(id),
  created_at timestamptz not null default clock_timestamp(),
  primary key(expense_id,participant_id),
  check(participant_id<>covered_by),
  foreign key(trip_id,expense_id) references app_private.expenses(trip_id,id),
  foreign key(trip_id,participant_id) references app_private.participants(trip_id,id),
  foreign key(trip_id,covered_by) references app_private.participants(trip_id,id)
);
create index expense_covers_person_idx on app_private.expense_covers(trip_id,participant_id);
create index expense_covers_by_idx on app_private.expense_covers(trip_id,covered_by);
create index expense_covers_actor_idx on app_private.expense_covers(created_by);
alter table app_private.expense_covers enable row level security;
revoke all on app_private.expense_covers from public,cusco_bff;
alter table app_private.audit_events drop constraint audit_events_action_check;
alter table app_private.audit_events add constraint audit_events_action_check
  check (action in ('expense.create','expense.update','expense.void','expense.cover','expense.uncover'));

create function app_private.person_name(p_participant uuid) returns text
language sql stable set search_path='' as $$
  select coalesce((select a.display_name from app_private.access_links l join app_private.space_members m on m.link_id=l.id
      join app_private.accounts a on a.id=m.account_id where l.participant_id=p.id limit 1),p.display_name)
  from app_private.participants p where p.id=p_participant;
$$;

-- What an expense costs somebody: their part, unless they are invited, and the
-- parts of whoever they invite.
create function app_private.expense_share(p_expense uuid,p_participant uuid) returns numeric
language sql stable set search_path='' as $$
  select coalesce(sum(s.amount_minor),0) from app_private.expense_splits s
    left join app_private.expense_covers c on c.expense_id=s.expense_id and c.participant_id=s.participant_id and c.gift
    where s.expense_id=p_expense and coalesce(c.covered_by,s.participant_id)=p_participant;
$$;

-- The lines that explain an amount owed: each part paid for somebody apart.
-- What was already paid counts first towards the own part; if it goes beyond
-- it, there is a single line again.
create function app_private.position_lines(p_position jsonb,p_amount numeric)
returns table(amount numeric,own boolean,part_of text,paid_to text)
language sql stable set search_path='' as $$
  with covers as (
    select (c->>'amountMinor')::numeric as minor,app_private.person_name((c->>'participantId')::uuid) as name
    from jsonb_array_elements(p_position->'covers') c
    where (select sum((x->>'amountMinor')::numeric) from jsonb_array_elements(p_position->'covers') x)<=p_amount
  )
  select p_amount-coalesce((select sum(minor) from covers),0),
      case when p_position ? 'paidToId' or exists(select 1 from covers) then true end,null,
      case when p_position ? 'paidToId' then app_private.person_name((p_position->>'paidToId')::uuid) end
    where p_amount>coalesce((select sum(minor) from covers),0)
  union all
  select minor,null,name,null from covers;
$$;

-- Every replacement must match the reviewed definition exactly once.
do $patch$
declare item record; source text;
begin
  for item in select * from (values
    -- Without covers these are the same positions, in the same order, as before.
    ('app_private.settlement_positions_json_v1(uuid)',
     '  select *,base+case when rank<=residual then 1 else 0 end as share from ranked
  where participant_id<>payer_id and base+case when rank<=residual then 1 else 0 end>0
  order by spent_on,id,participant_id',
     '  select r.id,r.settled_currency,r.description,r.spent_on,leg.sender_id,leg.receiver_id,
   sum(r.base+case when r.rank<=r.residual then 1 else 0 end) as share,
   jsonb_agg(jsonb_build_object(''participantId'',r.participant_id,''amountMinor'',(r.base+case when r.rank<=r.residual then 1 else 0 end)::text)
    order by r.participant_id) filter(where leg.sender_id=c.covered_by) as covers,
   min(leg.paid_to::text) as paid_to
  from ranked r left join app_private.expense_covers c on c.expense_id=r.id and c.participant_id=r.participant_id
  cross join lateral (
   select coalesce(c.covered_by,r.participant_id) as sender_id,r.payer_id as receiver_id,null::uuid as paid_to
   union all
   select r.participant_id,c.covered_by,r.payer_id where not c.gift
  ) leg
  where r.participant_id<>r.payer_id and leg.sender_id<>leg.receiver_id and r.base+case when r.rank<=r.residual then 1 else 0 end>0
  group by 1,2,3,4,5,6
  order by r.spent_on,r.id,leg.sender_id,leg.receiver_id'),
    ('app_private.settlement_positions_json_v1(uuid)',
     '''expenseId'',item.id,''senderId'',item.participant_id,''receiverId'',item.payer_id,',
     '''expenseId'',item.id,''senderId'',item.sender_id,''receiverId'',item.receiver_id,'),
    ('app_private.settlement_positions_json_v1(uuid)',
     '''confirmedMinor'',''0'',''pendingMinor'',''0'',''remainingMinor'',item.share::text));',
     '''confirmedMinor'',''0'',''pendingMinor'',''0'',''remainingMinor'',item.share::text)
   ||case when item.covers is null then ''{}''::jsonb else jsonb_build_object(''covers'',item.covers) end
   ||case when item.paid_to is null then ''{}''::jsonb else jsonb_build_object(''paidToId'',item.paid_to) end);'),
    ('app_private.expense_json(uuid)','else jsonb_build_object(''items'',e.items) end',
     'else jsonb_build_object(''items'',e.items) end
    ||coalesce((select jsonb_build_object(''covers'',jsonb_agg(jsonb_build_object(''participantId'',c.participant_id,''byId'',c.covered_by,''gift'',c.gift)
      order by c.participant_id)) from app_private.expense_covers c where c.expense_id=e.id having count(*)>0),''{}''::jsonb)'),
    -- A correction keeps who pays for whom, unless there is nothing left to pay.
    ('app_api.mutate_expense(text,uuid,jsonb)',
     '(value->>''amountMinor'')::bigint
      from jsonb_array_elements(p_command->''splits'');',
     '(value->>''amountMinor'')::bigint
      from jsonb_array_elements(p_command->''splits'');
    delete from app_private.expense_covers c where c.expense_id=v_id and (c.participant_id=v_payer or (c.covered_by=v_payer and not c.gift)
      or not exists(select 1 from app_private.expense_splits s where s.expense_id=v_id and s.participant_id=c.participant_id));'),
    ('app_private.space_open(uuid,uuid)','s.participant_id=l.participant_id)))',
     's.participant_id=l.participant_id)
          or exists(select 1 from app_private.expense_covers c where c.expense_id=e.id and c.covered_by=l.participant_id)))'),
    ('app_api.space_dashboard(text,date)','e.amount_minor,s.amount_minor as share,','e.amount_minor,app_private.expense_share(e.id,m.participant_id) as share,'),
    ('app_api.space_dashboard(text,date)',
     'from member m join app_private.expense_splits s on s.trip_id=m.id and s.participant_id=m.participant_id
      join app_private.expenses e on e.id=s.expense_id',
     'from member m join app_private.expenses e on e.trip_id=m.id and (exists(select 1 from app_private.expense_splits s where s.expense_id=e.id and s.participant_id=m.participant_id)
        or exists(select 1 from app_private.expense_covers c where c.expense_id=e.id and c.covered_by=m.participant_id and c.gift))'),
    ('app_private.cross_space_plan(uuid,uuid,text)',
     'select p.space_id,p.loose,e.id,e.description,e.spent_on,sum(p.amount * case when p.receivable then 1 else -1 end) as amount
    from parts p left join app_private.expenses e on e.id=(p.v->>''expenseId'')::uuid and p.v->>''creditId'' is null
    group by 1,2,3,4,5',
     'select p.space_id,p.loose,e.id,e.description,e.spent_on,line.own,line.part_of,line.paid_to,sum(line.amount * case when p.receivable then 1 else -1 end) as amount
    from parts p left join app_private.expenses e on e.id=(p.v->>''expenseId'')::uuid and p.v->>''creditId'' is null
    cross join lateral app_private.position_lines(p.v,p.amount) line
    group by 1,2,3,4,5,6,7,8'),
    ('app_private.cross_space_plan(uuid,uuid,text)',
     '''amountMinor'',o.amount::text)
          order by o.spent_on desc nulls last,o.id)',
     '''amountMinor'',o.amount::text)
          ||case when o.own then ''{"own":true}''::jsonb else ''{}''::jsonb end
          ||case when o.part_of is null then ''{}''::jsonb else jsonb_build_object(''partOf'',o.part_of) end
          ||case when o.paid_to is null then ''{}''::jsonb else jsonb_build_object(''paidTo'',o.paid_to) end
          order by o.spent_on desc nulls last,o.id,o.part_of nulls first,o.amount)')
  ) as patches(target,old_text,new_text)
  loop
    source:=pg_get_functiondef(item.target::regprocedure);
    if (length(source)-length(replace(source,item.old_text,'')))/length(item.old_text)<>1 then
      raise exception 'Unexpected definition of %: %',item.target,left(item.old_text,60);
    end if;
    execute replace(source,item.old_text,item.new_text);
  end loop;
end $patch$;

-- By expense, whose part already entered a payment or a settlement: it can no
-- longer change hands. Null where everything is netted, since there it is moot.
create function app_private.settled_parts(p_trip uuid) returns jsonb
language sql stable set search_path='' as $$
  with positions as materialized (
    select v->>'expenseId' as expense,(v->>'senderId')::uuid as sender,(v->>'confirmedMinor')::numeric+(v->>'pendingMinor')::numeric as used,
      (v->>'remainingMinor')::numeric-(v->>'pendingMinor')::numeric as free,v->'covers' as covers
    from app_private.trip t cross join lateral jsonb_array_elements(app_private.group_snapshot_json(t.id)->'positions') v
    where t.id=p_trip and t.balance_type='pair' and t.space_kind='shared'
  ), settled as (
    select expense,sender as person from positions where used>0
    union
    select expense,(c->>'participantId')::uuid from positions cross join lateral jsonb_array_elements(covers) c
      where free<(c->>'amountMinor')::numeric
  )
  select case when t.balance_type='pair' and t.space_kind='shared' then coalesce((select jsonb_object_agg(expense,people)
    from (select expense,jsonb_agg(person order by person) as people from settled group by 1) s),'{}'::jsonb) end
  from app_private.trip t where t.id=p_trip;
$$;
create function app_private.expense_view(p_expense uuid,p_settled jsonb) returns jsonb
language sql stable set search_path='' as $$
  select app_private.expense_json(p_expense)||case when p_settled is null then '{}'::jsonb
    else jsonb_build_object('settled',coalesce(p_settled->p_expense::text,'[]'::jsonb)) end;
$$;

create or replace function app_api.list_expenses(p_session_hash text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v_actor app_private.access_links; me uuid; settled jsonb;
begin
  v_actor:=app_private.require_session(p_session_hash);
  select owner_account_id into me from app_private.trip where id=v_actor.trip_id and space_kind='personal';
  settled:=app_private.settled_parts(v_actor.trip_id);
  return (select coalesce(jsonb_agg(value order by spent_on desc,id),'[]'::jsonb) from (
    select e.id,e.spent_on,app_private.expense_view(e.id,settled) as value from app_private.expenses e where e.trip_id=v_actor.trip_id and e.state='active'
    union all
    select e.id,e.spent_on,app_private.personal_ids(app_private.expense_view(e.id,app_private.settled_parts(t.id)),t.id,me,false)||jsonb_build_object('ledgerId',t.id)
    from app_private.space_members m join app_private.trip t on t.id=m.trip_id and t.loose
      join app_private.expenses e on e.trip_id=t.id and e.state='active'
    where m.account_id=me and app_private.space_open(t.id,me)
  ) listed);
end $$;

create or replace function app_api.month_expenses(p_hash text,p_month date) returns jsonb
language plpgsql security definer set search_path='' as $$
declare account app_private.accounts;
begin
  account:=app_private.require_account(p_hash);
  perform app_private.require_unscoped_session(p_hash);
  return (with found as materialized (
    select e.id,e.payer_id,e.spent_on,t.id as trip_id,t.name,t.loose,l as link
    from app_private.space_members m join app_private.trip t on t.id=m.trip_id
    join app_private.access_links l on l.id=m.link_id join app_private.participants p on p.id=l.participant_id
    join app_private.expenses e on e.trip_id=t.id and e.state='active' and e.spent_on>=p_month and e.spent_on<p_month+interval '1 month'
    where m.account_id=account.id and l.revoked_at is null and (l.expires_at is null or l.expires_at>clock_timestamp())
      and (l.role='admin' or p.active) and app_private.space_open(t.id,account.id)
      and (exists(select 1 from app_private.expense_splits s where s.expense_id=e.id and s.participant_id=l.participant_id)
        or exists(select 1 from app_private.expense_covers c where c.expense_id=e.id and c.covered_by=l.participant_id and c.gift))
  ), books as materialized (
    select trip_id,app_private.settled_parts(trip_id) as settled from (select distinct trip_id from found) f
  )
  select coalesce(jsonb_agg(app_private.expense_view(e.id,b.settled)||jsonb_build_object(
      'spaceId',case when e.loose then (select o.id from app_private.trip o where o.owner_account_id=account.id and o.space_kind='personal') else e.trip_id end,
      'spaceName',e.name,'me',(e.link).participant_id,
      'canEdit',(e.link).role='admin' or e.payer_id=(e.link).participant_id or app_private.manages_participant(e.link,e.payer_id),
      'names',(select jsonb_object_agg(q.id,q.display_name) from app_private.participants q where q.trip_id=e.trip_id and (q.id=e.payer_id
        or exists(select 1 from app_private.expense_splits x where x.expense_id=e.id and x.participant_id=q.id)
        or exists(select 1 from app_private.expense_covers x where x.expense_id=e.id and x.covered_by=q.id))))
      order by e.spent_on desc,e.id),'[]'::jsonb)
    from found e join books b on b.trip_id=e.trip_id);
end $$;

-- What two people owe each other in a ledger, and what needs attention there.
create function app_private.cover_state(p_trip uuid) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object('positions',s->'positions','rest',jsonb_build_array(s->'reconciliationRequired',s->'groupCredits'),
    'nets',(select coalesce(jsonb_object_agg(k,v::text),'{}'::jsonb) from (
      select least(e.sender_id,e.receiver_id)||' '||greatest(e.sender_id,e.receiver_id)||' '||e.currency as k,
        sum(case when e.sender_id<e.receiver_id then e.amount else -e.amount end) as v
      from app_private.space_balance_edges(p_trip) e group by 1) n))
  from app_private.group_snapshot_json(p_trip) s;
$$;

-- Applies or undoes it for each {expense,person,version}. Only ever in the name
-- of the account itself, and only if nothing but the expected debts moves.
create function app_private.apply_covers(p_account uuid,p_parts jsonb,p_gift boolean,p_undo boolean) returns jsonb
language plpgsql set search_path='' as $$
declare part jsonb; e app_private.expenses; link app_private.access_links; covered uuid; was_gift boolean; before jsonb; after jsonb; pos jsonb;
  delta numeric; total numeric:=0; money text; settled_money text; people uuid[]:='{}'; snapshot jsonb;
begin
  if jsonb_typeof(p_parts) is distinct from 'array' or p_undo is null or (p_gift is null and not p_undo) then raise exception using errcode='22023',message='invalid_cover'; end if;
  if jsonb_array_length(p_parts) not between 1 and 50 or exists(select 1 from jsonb_array_elements(p_parts) v where jsonb_typeof(v)<>'object'
      or jsonb_typeof(v->'expense') is distinct from 'string' or jsonb_typeof(v->'person') is distinct from 'string' or jsonb_typeof(v->'version') is distinct from 'number')
    or (select count(distinct (lower(v->>'expense'),lower(v->>'person'))) from jsonb_array_elements(p_parts) v)<>jsonb_array_length(p_parts)
    then raise exception using errcode='22023',message='invalid_cover'; end if;
  -- Affected ledgers in a fixed order, then every version that was reviewed.
  perform 1 from app_private.trip t where t.id in (select x.trip_id from app_private.expenses x
    where x.id in (select (v->>'expense')::uuid from jsonb_array_elements(p_parts) v)) order by t.id for update;
  for part in select value from jsonb_array_elements(p_parts) loop
    select * into e from app_private.expenses where id=(part->>'expense')::uuid;
    if not found or not exists(select 1 from app_private.space_members m where m.trip_id=e.trip_id and m.account_id=p_account and app_private.space_open(e.trip_id,p_account))
      then raise exception using errcode='42501',message='cover_forbidden'; end if;
    if e.state<>'active' or e.version<>(part->>'version')::numeric then raise exception using errcode='40001',message='expense_version_conflict'; end if;
  end loop;
  for part in select value from jsonb_array_elements(p_parts) loop
    select * into e from app_private.expenses where id=(part->>'expense')::uuid for update;
    select l.* into link from app_private.space_members m join app_private.access_links l on l.id=m.link_id
      join app_private.participants p on p.id=l.participant_id and p.active
      where m.trip_id=e.trip_id and m.account_id=p_account and l.revoked_at is null and (l.expires_at is null or l.expires_at>clock_timestamp());
    if not found then raise exception using errcode='42501',message='cover_forbidden'; end if;
    -- In Personal people are known by their account.
    select p.id into covered from app_private.participants p where p.trip_id=e.trip_id and (p.id=(part->>'person')::uuid
      or exists(select 1 from app_private.space_members m join app_private.access_links l on l.id=m.link_id
        where m.trip_id=e.trip_id and m.account_id=(part->>'person')::uuid and l.participant_id=p.id));
    if not found then raise exception using errcode='22023',message='invalid_cover'; end if;
    before:=app_private.cover_state(e.trip_id);
    if p_undo then
      delete from app_private.expense_covers where expense_id=e.id and participant_id=covered and covered_by=link.participant_id returning gift into was_gift;
      if not found then raise exception using errcode='42501',message='cover_forbidden'; end if;
    else
      was_gift:=p_gift;
      -- One step only: nobody pays for whoever pays for somebody else.
      if e.payer_id in (covered,link.participant_id) or covered=link.participant_id
        or not exists(select 1 from app_private.trip t where t.id=e.trip_id and t.balance_type='pair' and t.space_kind='shared')
        or not exists(select 1 from app_private.expense_splits s where s.expense_id=e.id and s.participant_id=covered)
        or exists(select 1 from app_private.expense_covers c where c.expense_id=e.id and (c.participant_id in (covered,link.participant_id) or c.covered_by=covered))
        then raise exception using errcode='22023',message='invalid_cover'; end if;
      insert into app_private.expense_covers(trip_id,expense_id,participant_id,covered_by,gift,created_by)
        values(e.trip_id,e.id,covered,link.participant_id,p_gift,link.id);
    end if;
    -- As with any correction, earlier settlements do not see the new version.
    update app_private.expenses set version=version+1,updated_by=link.id,updated_at=clock_timestamp() where id=e.id;
    after:=app_private.cover_state(e.trip_id);
    select v into pos from jsonb_array_elements(case when p_undo then after else before end->'positions') v
      where v->>'expenseId'=e.id::text and v->>'senderId'=covered::text and v->>'receiverId'=e.payer_id::text;
    if pos is null or pos->>'remainingMinor'<>pos->>'amountMinor' or pos->>'pendingMinor'<>'0' or before->'rest'<>after->'rest'
      then raise exception using errcode='55000',message='part_settled'; end if;
    delta:=(pos->>'amountMinor')::numeric*case when p_undo then -1 else 1 end;
    if exists(select 1 from (
        select key as k,value::numeric as v from jsonb_each_text(before->'nets')
        union all select key,-value::numeric from jsonb_each_text(after->'nets')
        union all select least(a,b)||' '||greatest(a,b)||' '||(pos->>'currency'),case when a<b then d else -d end
          from (values(covered,e.payer_id,-delta),(link.participant_id,e.payer_id,delta),(covered,link.participant_id,case when was_gift then 0 else delta end)) legs(a,b,d)
      ) moved group by k having sum(v)<>0) then raise exception using errcode='55000',message='part_settled'; end if;
    if e.currency<>coalesce(money,e.currency) or pos->>'currency'<>coalesce(settled_money,pos->>'currency') then raise exception using errcode='22023',message='invalid_cover'; end if;
    money:=e.currency; settled_money:=pos->>'currency';
    total:=total+(select amount_minor from app_private.expense_splits where expense_id=e.id and participant_id=covered);
    people:=people||array[e.payer_id,covered];
    snapshot:=app_private.expense_json(e.id);
    insert into app_private.expense_revisions(expense_id,version,actor_link_id,snapshot) values(e.id,(snapshot->>'version')::integer,link.id,snapshot);
    insert into app_private.audit_events(trip_id,actor_link_id,action,entity_id,entity_version)
      values(e.trip_id,link.id,case when p_undo then 'expense.uncover' else 'expense.cover' end,e.id,(snapshot->>'version')::integer);
    update app_private.trip set ledger_version=ledger_version+1 where id=e.trip_id;
  end loop;
  return jsonb_build_object('currency',money,'amountMinor',total::text,'settledCurrency',settled_money,'people',(
    select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name) order by first),'[]'::jsonb) from (
      select a.id,a.display_name as name,min(u.n) as first from unnest(people) with ordinality u(person,n)
        join app_private.access_links l on l.participant_id=u.person join app_private.space_members m on m.link_id=l.id
        join app_private.accounts a on a.id=m.account_id group by 1,2) known));
end $$;

-- The real operation, undone at the end: the preview can never differ from it.
create function app_api.cover_preview(p_hash text,p_parts jsonb,p_gift boolean,p_undo boolean) returns jsonb
language plpgsql security definer set search_path='' as $$
declare account app_private.accounts; result jsonb; after jsonb;
begin
  account:=app_private.require_account(p_hash);
  begin
    result:=app_private.apply_covers(account.id,p_parts,p_gift,p_undo);
    select jsonb_object_agg(v->>'id',app_private.cross_space_plan(account.id,(v->>'id')::uuid,result->>'settledCurrency')->'netMinor') into after
      from jsonb_array_elements(result->'people') v;
    raise exception using errcode='CV001',message='preview_done';
  exception when sqlstate 'CV001' then null;
  end;
  return jsonb_build_object('currency',result->'currency','amountMinor',result->'amountMinor','balanceCurrency',result->'settledCurrency','people',(
    select coalesce(jsonb_agg(v||jsonb_build_object('beforeMinor',app_private.cross_space_plan(account.id,(v->>'id')::uuid,result->>'settledCurrency')->'netMinor','afterMinor',after->(v->>'id')) order by n),'[]'::jsonb)
    from jsonb_array_elements(result->'people') with ordinality p(v,n)));
end $$;

create function app_api.cover_confirm(p_hash text,p_key uuid,p_parts jsonb,p_gift boolean,p_undo boolean) returns jsonb
language plpgsql security definer set search_path='' as $$
declare account app_private.accounts; anchor app_private.access_links; saved app_private.idempotency_keys; request jsonb; result jsonb;
begin
  account:=app_private.require_account(p_hash);
  anchor:=app_private.require_unscoped_session(p_hash);
  if p_key is null then raise exception using errcode='22023',message='invalid_cover'; end if;
  perform 1 from app_private.accounts where id=account.id for update;
  request:=jsonb_build_object('parts',p_parts,'gift',p_gift,'undo',p_undo);
  select * into saved from app_private.idempotency_keys where actor_link_id=anchor.id and scope='cover' and key=p_key;
  if found then
    if saved.request<>request then raise exception using errcode='23505',message='idempotency_conflict'; end if;
    return saved.result;
  end if;
  result:=app_private.apply_covers(account.id,p_parts,p_gift,p_undo)-'people'-'settledCurrency';
  insert into app_private.idempotency_keys(actor_link_id,scope,key,request,result) values(anchor.id,'cover',p_key,request,result);
  return result;
end $$;

-- Who else owes somebody in the expenses the account can see, one line each.
create function app_api.cover_options(p_hash text,p_other uuid,p_currency text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare account app_private.accounts;
begin
  account:=app_private.require_account(p_hash);
  if p_other is null or p_currency is null or p_currency not in ('PEN','USD') then raise exception using errcode='22023',message='invalid_cover'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('expense',e.id,'version',e.version,'person',v->>'senderId','name',app_private.person_name((v->>'senderId')::uuid),
      'description',e.description,'spentOn',e.spent_on,'amountMinor',v->>'amountMinor') order by e.spent_on desc,e.id,app_private.person_name((v->>'senderId')::uuid),v->>'senderId'),'[]'::jsonb)
    from app_private.cross_space_pair(account.id,p_other) p
    cross join lateral jsonb_array_elements(app_private.group_snapshot_json(p.space_id)->'positions') v
    join app_private.expenses e on e.id=(v->>'expenseId')::uuid
    where app_private.space_open(p.space_id,account.id) and e.currency=p_currency and v->>'currency'=p_currency
      and e.payer_id=p.other_participant and v->>'receiverId'=p.other_participant::text and v->>'senderId'<>p.actor_participant::text
      and v->>'remainingMinor'=v->>'amountMinor' and v->>'pendingMinor'='0' and not v ? 'covers'
      and not exists(select 1 from app_private.expense_covers c where c.expense_id=e.id and c.participant_id=p.actor_participant));
end $$;

revoke all on function app_private.person_name(uuid),app_private.expense_share(uuid,uuid),app_private.position_lines(jsonb,numeric),
  app_private.settled_parts(uuid),app_private.expense_view(uuid,jsonb),app_private.cover_state(uuid),
  app_private.apply_covers(uuid,jsonb,boolean,boolean),app_api.cover_preview(text,jsonb,boolean,boolean),
  app_api.cover_confirm(text,uuid,jsonb,boolean,boolean),app_api.cover_options(text,uuid,text) from public;
grant execute on function app_api.cover_preview(text,jsonb,boolean,boolean),
  app_api.cover_confirm(text,uuid,jsonb,boolean,boolean),app_api.cover_options(text,uuid,text) to cusco_bff;
commit;
