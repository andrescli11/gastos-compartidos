-- Expenses and payments read together. Run in the disposable database.
begin;
create table pg_temp.who(name text primary key,account uuid,hash text,part uuid);
grant all on pg_temp.who to public;
create function pg_temp.h(p text) returns text language sql as $$ select hash from pg_temp.who where name=p $$;
create function pg_temp.a(p text) returns uuid language sql as $$ select account from pg_temp.who where name=p $$;
create function pg_temp.enter(p uuid) returns void language plpgsql as $$ begin
  perform set_config('app.space_id',p::text,true);
  update pg_temp.who set part=(app_api.session_context(hash)->>'participantId')::uuid where name<>'X';
end $$;
create function pg_temp.spend(payer text,debtor text,amount text) returns jsonb language sql as $$
  select app_api.mutate_expense(pg_temp.h(payer),gen_random_uuid(),jsonb_build_object('operation','create','payerId',(select part from pg_temp.who where name=payer),'description','Gasto','spentOn','2026-12-01',
    'currency','PEN','amountMinor',amount,'splits',jsonb_build_array(jsonb_build_object('participantId',(select part from pg_temp.who where name=debtor),'amountMinor',amount)))) $$;
do $$
declare n text; i uuid; l uuid; token text; casa uuid; viaje uuid; state jsonb; receipt uuid; failed boolean;
begin
  foreach n in array array['O','V','X'] loop
    i:=gen_random_uuid(); token:=md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text);
    insert into app_private.accounts(id,display_name) values(i,n); perform app_private.make_personal_space(i);
    select link_id into l from app_private.space_members where account_id=i;
    update app_private.accounts set login_link_id=l where id=i;
    insert into app_private.sessions(trip_id,link_id,token_hash,link_version,expires_at)
      select trip_id,id,token,version,clock_timestamp()+interval '1 hour' from app_private.access_links where id=l;
    insert into pg_temp.who values(n,i,token);
  end loop;
  insert into app_private.contacts(owner_id,person_id,name) select x.account,y.account,y.name from pg_temp.who x cross join pg_temp.who y where x.name<>y.name on conflict do nothing;
  casa:=(app_api.space_create(pg_temp.h('O'),gen_random_uuid(),'Casa')->>'id')::uuid;
  viaje:=(app_api.space_create(pg_temp.h('O'),gen_random_uuid(),'Viaje')->>'id')::uuid;
  perform app_api.space_member_add(pg_temp.h('O'),casa,pg_temp.a('V'),null);
  perform app_api.space_member_add(pg_temp.h('O'),viaje,pg_temp.a('V'),null);
  perform pg_temp.enter(viaje); perform pg_temp.spend('V','O','3000');
  perform pg_temp.enter(casa); perform pg_temp.spend('O','V','10000');

  -- Both lists say when each expense was entered.
  if (app_api.list_expenses(pg_temp.h('V'))->0->>'createdAt')::timestamptz is distinct from (select created_at from app_private.expenses where trip_id=casa)
    then raise exception 'the list does not say when it was entered'; end if;
  state:=app_api.payment_context(pg_temp.h('V'));
  if (state->'expenses'->0->>'createdAt')::timestamptz is distinct from (select created_at from app_private.expenses where trip_id=casa)
    then raise exception 'the balances do not say when it was entered'; end if;

  -- Only the spaces both share, each with who they are there.
  if (select string_agg(value->>'name',' ' order by ordinality) from jsonb_array_elements(app_api.person_spaces(pg_temp.h('O'),pg_temp.a('V'))) with ordinality)<>'Casa Viaje'
    or (app_api.person_spaces(pg_temp.h('O'),pg_temp.a('V'))->0->>'other')::uuid<>(select part from pg_temp.who where name='V')
    then raise exception 'wrong shared spaces'; end if;
  failed:=false; begin perform app_api.person_spaces(pg_temp.h('X'),pg_temp.a('V')); exception when insufficient_privilege then failed:=true; end;
  if not failed then raise exception 'a stranger read the shared spaces'; end if;
  perform set_config('app.space_id','',true);
  if jsonb_array_length(app_api.space_dashboard(pg_temp.h('O'),'2026-12-01')->'settled')<>0 then raise exception 'a pending balance is not settled'; end if;

  -- One settlement of the home covers both spaces.
  receipt:=(app_api.cross_space_confirm(pg_temp.h('O'),pg_temp.a('V'),'PEN',gen_random_uuid(),app_api.cross_space_review(pg_temp.h('O'),pg_temp.a('V'),'PEN'),'2026-12-20')->>'id')::uuid;
  foreach n in array array['O','V'] loop
    state:=app_api.cross_space_receipt(pg_temp.h(n),receipt);
    if state->>'amountMinor'<>'7000' or state->>'confirmedBy'<>'O' or
      (select string_agg((value->>'name')||(value->>'amountMinor'),' ' order by ordinality) from jsonb_array_elements(state->'spaces') with ordinality)<>'Casa10000 Viaje-3000'
      then raise exception 'wrong receipt: %',state; end if;
    state:=app_api.space_dashboard(pg_temp.h(n),'2026-12-01');
    if jsonb_array_length(state->'balances')<>0 or jsonb_array_length(state->'settled')<>1 or state->'settled'->0->>'since'<>'2026-12-20'
      or state->'settled'->0->>'id'<>pg_temp.a(case n when 'O' then 'V' else 'O' end)::text then raise exception 'wrong settled people: %',state->'settled'; end if;
  end loop;
  failed:=false; begin perform app_api.cross_space_receipt(pg_temp.h('X'),receipt); exception when insufficient_privilege then failed:=true; end;
  if not failed then raise exception 'a stranger read the receipt'; end if;
  if jsonb_array_length(app_api.space_dashboard(pg_temp.h('X'),'2026-12-01')->'settled')<>0 then raise exception 'a stranger has settled people'; end if;
  perform pg_temp.enter(casa);
  if (app_api.payment_context(pg_temp.h('V'))->'crossSpaceMovements'->0->>'createdAt')::timestamptz is distinct from (select created_at from app_private.cross_space_settlements where id=receipt)
    then raise exception 'the settlement does not say when it was entered'; end if;

  if has_function_privilege('anon','app_api.person_spaces(text,uuid)','EXECUTE') or has_function_privilege('authenticated','app_api.cross_space_receipt(text,uuid)','EXECUTE')
    or has_function_privilege('cusco_bff','app_private.last_payment(uuid,uuid)','EXECUTE') or not has_function_privilege('cusco_bff','app_api.person_spaces(text,uuid)','EXECUTE')
    then raise exception 'wrong grants'; end if;
  set constraints all immediate;
end $$;
rollback;
