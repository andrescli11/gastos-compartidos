-- Expenses go by date and then by when they were entered. Run in the disposable database.
begin;
create table pg_temp.who(name text primary key,account uuid,hash text,part uuid);
grant all on pg_temp.who to public;
create function pg_temp.h(p text) returns text language sql as $$ select hash from pg_temp.who where name=p $$;
create function pg_temp.p(p text) returns uuid language sql as $$ select part from pg_temp.who where name=p $$;
create function pg_temp.spend(payer text,debtor text,name text,day text,clock text default null) returns uuid language sql as $$
  select (app_api.mutate_expense(pg_temp.h(payer),gen_random_uuid(),jsonb_build_object('operation','create','payerId',pg_temp.p(payer),'description',name,'spentOn',day,
    'currency','PEN','amountMinor','1000','splits',jsonb_build_array(jsonb_build_object('participantId',pg_temp.p(debtor),'amountMinor','1000')))
    ||case when clock is null then '{}'::jsonb else jsonb_build_object('bank',jsonb_build_object('concept',name,'time',clock)) end)->>'id')::uuid $$;
create function pg_temp.names(list jsonb) returns text language sql as $$ select string_agg(value->>'description',' ' order by ordinality) from jsonb_array_elements(list) with ordinality $$;
do $$
declare n text; i uuid; l uuid; token text; spot uuid; a uuid; b uuid; c uuid; d uuid; f uuid; expected text; got text; k integer; before jsonb;
begin
  foreach n in array array['O','V'] loop
    i:=gen_random_uuid(); token:=md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text);
    insert into app_private.accounts(id,display_name) values(i,n); perform app_private.make_personal_space(i);
    select link_id into l from app_private.space_members where account_id=i;
    update app_private.accounts set login_link_id=l where id=i;
    insert into app_private.sessions(trip_id,link_id,token_hash,link_version,expires_at)
      select trip_id,id,token,version,clock_timestamp()+interval '1 hour' from app_private.access_links where id=l;
    insert into pg_temp.who values(n,i,token);
  end loop;
  insert into app_private.contacts(owner_id,person_id,name) select x.account,y.account,y.name from pg_temp.who x cross join pg_temp.who y where x.name<>y.name on conflict do nothing;
  spot:=(app_api.space_create(pg_temp.h('O'),gen_random_uuid(),'Casa')->>'id')::uuid;
  perform app_api.space_member_add(pg_temp.h('O'),spot,(select account from pg_temp.who where name='V'),null);
  perform set_config('app.space_id',spot::text,true);
  update pg_temp.who set part=(app_api.session_context(hash)->>'participantId')::uuid;

  -- Saved in one transaction, as a file is: each keeps its own place.
  for k in 1..8 loop perform pg_temp.spend('O','V','f'||k,'2026-12-01'); end loop;
  if pg_temp.names(app_api.list_expenses(pg_temp.h('O')))<>'f8 f7 f6 f5 f4 f3 f2 f1' then raise exception 'entry order is wrong: %',pg_temp.names(app_api.list_expenses(pg_temp.h('O'))); end if;

  -- The time of the bank does not count: only the date and the entry.
  a:=pg_temp.spend('O','V','noche','2026-12-10','21:30');
  b:=pg_temp.spend('O','V','desayuno','2026-12-10','08:05');
  c:=pg_temp.spend('O','V','primero','2026-12-10');
  f:=pg_temp.spend('O','V','otro','2026-12-11','00:10');
  d:=pg_temp.spend('O','V','ultimo','2026-12-10');
  update app_private.expenses set created_at='2026-12-10T18:00:00Z' where id=c;
  expected:='otro ultimo desayuno noche primero f8 f7 f6 f5 f4 f3 f2 f1';
  got:=pg_temp.names(app_api.list_expenses(pg_temp.h('V'))); if got<>expected then raise exception 'space: %',got; end if;
  got:=pg_temp.names((select jsonb_agg(value order by ordinality desc) from jsonb_array_elements(app_api.payment_context(pg_temp.h('V'))->'positions') with ordinality)); if got<>expected then raise exception 'balances: %',got; end if;
  got:=pg_temp.names(app_api.cross_space_review(pg_temp.h('O'),(select account from pg_temp.who where name='V'),'PEN')->'spaces'->0->'expenses'); if got<>expected then raise exception 'joint: %',got; end if;
  -- A part of the balance covers the first one entered of the day.
  before:=app_private.group_snapshot_json(spot);
  perform app_api.mutate_bilateral_payment(pg_temp.h('O'),gen_random_uuid(),jsonb_build_object('operation','settle','kind','net','participantId',pg_temp.p('O'),'counterpartyId',pg_temp.p('V'),
    'currency','PEN','expectedAmountMinor','13000','amountMinor','9500','expectedLedgerVersion',app_api.payment_context(pg_temp.h('O'))->'ledgerVersion'));
  select string_agg((select description from app_private.expenses where id=expense_id)||amount_minor,' ' order by app_private.expense_order(expense_id)) into got from app_private.bilateral_allocations where trip_id=spot;
  if got<>'f11000 f21000 f31000 f41000 f51000 f61000 f71000 f81000 primero1000 noche500' then raise exception 'coverage: %',got; end if;
  -- The order used to replay net payments did not change.
  if (select jsonb_agg(value->'expenseId' order by ordinality) from jsonb_array_elements(before->'positions') with ordinality)<>
    (select jsonb_agg(to_jsonb(id) order by spent_on,id) from app_private.expenses where trip_id=spot) then raise exception 'the replay order changed'; end if;
  set constraints all immediate;
  perform set_config('app.space_id','',true);
  got:=pg_temp.names(app_api.space_dashboard(pg_temp.h('V'),'2026-12-01')->'expenses'); if got<>expected then raise exception 'home: %',got; end if;
  got:=pg_temp.names(app_api.month_expenses(pg_temp.h('V'),'2026-12-01')); if got<>expected then raise exception 'month: %',got; end if;
end $$;
rollback;
