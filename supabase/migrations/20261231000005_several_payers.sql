-- ADR051: an expense paid by several people.
begin;

-- Only when more than one person paid. expenses.payer_id stays as the one of
-- them who manages the expense, so permissions do not change.
create table app_private.expense_payers (
  trip_id uuid not null,
  expense_id uuid not null,
  participant_id uuid not null,
  amount_minor bigint not null check (amount_minor between 1 and 99999999999999),
  primary key (expense_id,participant_id),
  foreign key (trip_id,expense_id) references app_private.expenses(trip_id,id),
  foreign key (trip_id,participant_id) references app_private.participants(trip_id,id)
);
create index expense_payers_person_idx on app_private.expense_payers(trip_id,participant_id);
alter table app_private.expense_payers enable row level security;
revoke all on app_private.expense_payers from public,cusco_bff;

create function app_private.check_payers_total() returns trigger
language plpgsql security definer set search_path='' as $$
declare e app_private.expenses; target uuid; paid numeric; people integer; mine boolean;
begin
  if tg_table_name='expenses' then target:=new.id; elsif tg_op='DELETE' then target:=old.expense_id; else target:=new.expense_id; end if;
  select * into e from app_private.expenses where id=target for update;
  if not found then return null; end if;
  select sum(amount_minor),count(*),bool_or(participant_id=e.payer_id) into paid,people,mine from app_private.expense_payers where expense_id=target;
  if people>0 and (people<2 or paid<>e.amount_minor or not mine) then raise exception using errcode='23514',message='payers_total_mismatch'; end if;
  return null;
end $$;
create constraint trigger payers_total after insert or update or delete on app_private.expense_payers
  deferrable initially deferred for each row execute function app_private.check_payers_total();
create constraint trigger expenses_payers_total after update on app_private.expenses
  deferrable initially deferred for each row execute function app_private.check_payers_total();

-- Everybody who paid, one or several.
create function app_private.payers_of(p_expense uuid) returns setof uuid
language sql stable set search_path='' as $$
  select payer_id from app_private.expenses where id=p_expense union select participant_id from app_private.expense_payers where expense_id=p_expense;
$$;

create function app_private.valid_payers(p_payers jsonb,p_total bigint,p_payer uuid) returns boolean
language plpgsql immutable set search_path='' as $$
declare v jsonb; paid numeric:=0; people uuid[]:='{}';
begin
  if jsonb_typeof(p_payers) is distinct from 'array' then return false; end if;
  if jsonb_array_length(p_payers) not between 2 and 200 then return false; end if;
  for v in select value from jsonb_array_elements(p_payers) loop
    if jsonb_typeof(v)<>'object' or jsonb_typeof(v->'participantId') is distinct from 'string' or jsonb_typeof(v->'amountMinor') is distinct from 'string'
      or v->>'amountMinor' !~ '^[1-9][0-9]{0,13}$' or (select count(*) from jsonb_object_keys(v))<>2 then return false; end if;
    if (v->>'participantId')::uuid=any(people) then return false; end if;
    people:=people||(v->>'participantId')::uuid; paid:=paid+(v->>'amountMinor')::numeric;
  end loop;
  return paid=p_total and p_payer=any(people);
end $$;

-- Who owes whom from what each one put minus their share: {id: net}, sum zero.
-- Equal amounts first, then the largest ones, so there are few debts and the
-- result never depends on the order of the data.
create function app_private.match_debts(p_net jsonb) returns table(sender uuid,receiver uuid,amount numeric)
language plpgsql immutable set search_path='' as $$
declare net jsonb:=p_net;
begin
  loop
    select d.key::uuid,c.key::uuid,least(-d.value::numeric,c.value::numeric) into sender,receiver,amount
      from jsonb_each_text(net) d cross join jsonb_each_text(net) c
      where d.value::numeric<0 and c.value::numeric>0
      order by d.value::numeric+c.value::numeric<>0,d.value::numeric,c.value::numeric desc,d.key,c.key limit 1;
    exit when not found;
    net:=net||jsonb_build_object(sender::text,((net->>sender::text)::numeric+amount)::text,receiver::text,((net->>receiver::text)::numeric-amount)::text);
    return next;
  end loop;
end $$;

-- Every replacement must match the reviewed definition exactly once. Bodies are
-- only complete after the last one.
set local check_function_bodies=off;
do $patch$
declare item record; source text;
begin
  for item in select * from (values
    ('app_private.expense_json(uuid)','  from app_private.expenses e where e.id=p_id;',
      '    ||coalesce((select jsonb_build_object(''payers'',jsonb_agg(jsonb_build_object(''participantId'',y.participant_id,''amountMinor'',y.amount_minor::text) order by y.participant_id))
      from app_private.expense_payers y where y.expense_id=e.id having count(*)>0),''{}''::jsonb)
  from app_private.expenses e where e.id=p_id;'),
    -- What each one put, converted as the shares are, and the debts that remain.
    ('app_private.settlement_positions_json_v1(uuid)','  select r.id,r.settled_currency,r.description,r.spent_on,leg.sender_id','  , shares as (
   select r.*,r.base+case when r.rank<=r.residual then 1 else 0 end as share from ranked r
  ), paid as (
   select q.id,q.participant_id,q.base+case when q.rank<=q.residual then 1 else 0 end as put from (
    select p.*,row_number() over(partition by id order by remainder desc,participant_id) as rank,converted_total-sum(base) over(partition by id) as residual from (
     select e.id,e.converted_total,y.participant_id,floor(e.converted_total*y.amount_minor/e.amount_minor) as base,mod(e.converted_total*y.amount_minor,e.amount_minor) as remainder
     from totals e join app_private.expense_payers y on y.expense_id=e.id) p) q
  ), debts as (
   select s.id,s.settled_currency,s.description,s.spent_on,s.participant_id,s.payer_id as receiver_id,s.share from shares s
    where s.participant_id<>s.payer_id and not exists(select 1 from paid p where p.id=s.id)
   union all
   select e.id,e.settled_currency,e.description,e.spent_on,d.sender,d.receiver,d.amount from totals e
    join (select id,jsonb_object_agg(participant_id,net::text) as net from (
      select id,participant_id,sum(v) as net from (select id,participant_id,put as v from paid
        union all select s.id,s.participant_id,-s.share from shares s where exists(select 1 from paid p where p.id=s.id)) x group by 1,2) n group by 1) m on m.id=e.id
    cross join lateral app_private.match_debts(m.net) d
  )
  select r.id,r.settled_currency,r.description,r.spent_on,leg.sender_id'),
    ('app_private.settlement_positions_json_v1(uuid)','sum(r.base+case when r.rank<=r.residual then 1 else 0 end) as share','sum(r.share) as share'),
    ('app_private.settlement_positions_json_v1(uuid)','''amountMinor'',(r.base+case when r.rank<=r.residual then 1 else 0 end)::text)','''amountMinor'',r.share::text)'),
    ('app_private.settlement_positions_json_v1(uuid)','from ranked r left join app_private.expense_covers','from debts r left join app_private.expense_covers'),
    ('app_private.settlement_positions_json_v1(uuid)','as sender_id,r.payer_id as receiver_id,null::uuid as paid_to','as sender_id,r.receiver_id,null::uuid as paid_to'),
    ('app_private.settlement_positions_json_v1(uuid)','select r.participant_id,c.covered_by,r.payer_id where not c.gift','select r.participant_id,c.covered_by,r.receiver_id where not c.gift'),
    ('app_private.settlement_positions_json_v1(uuid)','where r.participant_id<>r.payer_id and leg.sender_id<>leg.receiver_id and r.base+case when r.rank<=r.residual then 1 else 0 end>0','where leg.sender_id<>leg.receiver_id and r.share>0'),
    ('app_private.space_open(uuid,uuid)','(e.payer_id=l.participant_id','(l.participant_id in (select app_private.payers_of(e.id))'),
    ('app_private.expense_people(uuid)','select payer_id as id from app_private.expenses where id=p_expense','select app_private.payers_of(p_expense) as id'),
    ('app_api.month_expenses(text,date)','(q.id=e.payer_id','(q.id in (select app_private.payers_of(e.id))'),
    ('app_private.mutate_shared(app_private.access_links,text,uuid,jsonb)','from jsonb_array_elements(p_command->''splits'') s','from jsonb_array_elements(p_command->''splits'') s
        union all select y->>''participantId'' from jsonb_array_elements(case when jsonb_typeof(p_command->''payers'')=''array'' then p_command->''payers'' else ''[]'' end) y'),
    ('app_api.mutate_expense(text,uuid,jsonb)','''nameAuto'',''bank'')) then','''nameAuto'',''bank'',''payers'')) then'),
    ('app_api.mutate_expense(text,uuid,jsonb)','message=''invalid_details''; end if;','message=''invalid_details''; end if;
    if jsonb_typeof(p_command->''payers'')<>''null'' and (not app_private.valid_payers(p_command->''payers'',v_amount,v_payer) or exists(
        select 1 from jsonb_array_elements(p_command->''payers'') y where not exists(select 1 from app_private.participants p where p.id=(y->>''participantId'')::uuid and p.trip_id=v_actor.trip_id and p.active))) then
      raise exception using errcode=''22023'',message=''invalid_payers''; end if;
    -- An older page does not know about them: what it sends must still fit.
    if v_op=''update'' and not p_command ? ''payers'' and (v_amount<>v_existing.amount_minor or v_payer<>v_existing.payer_id)
      and exists(select 1 from app_private.expense_payers y where y.expense_id=v_id) then
      raise exception using errcode=''22023'',message=''payers_required''; end if;'),
    ('app_api.mutate_expense(text,uuid,jsonb)','      from jsonb_array_elements(p_command->''splits'');','      from jsonb_array_elements(p_command->''splits'');
    if p_command ? ''payers'' then
      delete from app_private.expense_payers where expense_id=v_id;
      if jsonb_typeof(p_command->''payers'')=''array'' then
        insert into app_private.expense_payers(trip_id,expense_id,participant_id,amount_minor)
          select v_actor.trip_id,v_id,(value->>''participantId'')::uuid,(value->>''amountMinor'')::bigint from jsonb_array_elements(p_command->''payers'');
      end if;
    end if;'),
    ('app_api.mutate_expense(text,uuid,jsonb)','(c.participant_id=v_payer or (c.covered_by=v_payer and not c.gift)','(c.participant_id in (select app_private.payers_of(v_id)) or (c.covered_by in (select app_private.payers_of(v_id)) and (not c.gift or exists(select 1 from app_private.expense_payers y where y.expense_id=v_id)))'),
    ('app_private.move_expenses(text,uuid,jsonb,uuid,uuid[])','jsonb_build_object(''items'',e.items) end)::text;','jsonb_build_object(''items'',e.items) end
      ||jsonb_strip_nulls(jsonb_build_object(''payers'',app_private.expense_json(e.id)->''payers'')))::text;'),
    ('app_private.import_rows(jsonb,jsonb)','''nameAuto'',''bank'')) then','''nameAuto'',''bank'',''payers'')) then'),
    ('app_private.import_rows(jsonb,jsonb)','or (r ? ''bank'' and not app_private.valid_bank(r->''bank'')) then','or (r ? ''bank'' and not app_private.valid_bank(r->''bank''))
   or (r ? ''payers'' and (jsonb_typeof(r->''payers'')<>''array'' or jsonb_array_length(r->''payers'')>200 or exists(select 1 from jsonb_array_elements(r->''payers'') s where jsonb_typeof(s)<>''object''
     or jsonb_typeof(s->''participantId'') is distinct from ''string'' or length(s->>''participantId'')>36 or jsonb_typeof(s->''amountMinor'') is distinct from ''string'' or length(s->>''amountMinor'')>20
     or exists(select 1 from jsonb_object_keys(s) k where k not in (''participantId'',''amountMinor''))))) then'),
    ('app_api.mutate_import(text,uuid,jsonb)','in (''place'',''nameAuto'',''bank''));','in (''place'',''nameAuto'',''bank'',''payers''));'),
    -- Whoever put money does not pay for others or have their part paid here.
    ('app_api.cover_options(text,uuid,text)','and not exists(select 1 from app_private.expense_covers c','and not exists(select 1 from app_private.expense_payers y where y.expense_id=e.id)
      and not exists(select 1 from app_private.expense_covers c'),
    ('app_private.apply_covers(uuid,jsonb,boolean,boolean)','after jsonb; pos jsonb;','after jsonb; owed jsonb;'),
    ('app_private.apply_covers(uuid,jsonb,boolean,boolean)','if e.payer_id in (covered,link.participant_id) or','if exists(select 1 from app_private.payers_of(e.id) y where y in (covered,link.participant_id)) or'),
    -- One part may be owed to several people: all of it changes hands.
    ('app_private.apply_covers(uuid,jsonb,boolean,boolean)','select v into pos from','select jsonb_agg(v) into owed from'),
    ('app_private.apply_covers(uuid,jsonb,boolean,boolean)',' and v->>''receiverId''=e.payer_id::text;',';'),
    ('app_private.apply_covers(uuid,jsonb,boolean,boolean)','if pos is null or pos->>''remainingMinor''<>pos->>''amountMinor'' or pos->>''pendingMinor''<>''0'' or','if owed is null or exists(select 1 from jsonb_array_elements(owed) pos where pos->>''remainingMinor''<>pos->>''amountMinor'' or pos->>''pendingMinor''<>''0'') or'),
    ('app_private.apply_covers(uuid,jsonb,boolean,boolean)','    delta:=(pos->>''amountMinor'')::numeric*case when p_undo then -1 else 1 end;'||chr(10),''),
    ('app_private.apply_covers(uuid,jsonb,boolean,boolean)','case when a<b then d else -d end
          from (values(covered,e.payer_id,-delta),(link.participant_id,e.payer_id,delta),(covered,link.participant_id,case when was_gift then 0 else delta end)) legs(a,b,d)',
      'case when a<b then d else -d end
          from jsonb_array_elements(owed) pos cross join lateral (select (pos->>''receiverId'')::uuid as payer,(pos->>''amountMinor'')::numeric*case when p_undo then -1 else 1 end as delta) x
          cross join lateral (values(covered,payer,-delta),(link.participant_id,payer,delta),(covered,link.participant_id,case when was_gift then 0 else delta end)) legs(a,b,d)'),
    ('app_private.apply_covers(uuid,jsonb,boolean,boolean)','  delta numeric; total numeric:=0;','  total numeric:=0;'),
    ('app_private.apply_covers(uuid,jsonb,boolean,boolean)','or pos->>''currency''<>coalesce(settled_money,pos->>''currency'') then','or owed#>>''{0,currency}''<>coalesce(settled_money,owed#>>''{0,currency}'') then'),
    ('app_private.apply_covers(uuid,jsonb,boolean,boolean)','settled_money:=pos->>''currency'';','settled_money:=owed#>>''{0,currency}'';'),
    ('app_private.apply_covers(uuid,jsonb,boolean,boolean)','people:=people||array[e.payer_id,covered];','people:=people||(select array_agg(y order by y<>e.payer_id,y) from app_private.payers_of(e.id) y)||covered;')
  ) v(name,old,new) loop
    source:=pg_get_functiondef(item.name::regprocedure);
    if (length(source)-length(replace(source,item.old,'')))<>length(item.old) then raise exception 'Unexpected definition of %: %',item.name,item.old; end if;
    execute replace(source,item.old,item.new);
  end loop;
end $patch$;

revoke all on function app_private.check_payers_total(),app_private.payers_of(uuid),app_private.valid_payers(jsonb,bigint,uuid),app_private.match_debts(jsonb) from public;

commit;
