-- Settling part of a balance with a person. Run in the disposable database.
begin;
create table pg_temp.who(name text primary key,account uuid,hash text,part uuid);
grant all on pg_temp.who to public;
create function pg_temp.h(p text) returns text language sql as $$ select hash from pg_temp.who where name=p $$;
create function pg_temp.p(p text) returns uuid language sql as $$ select part from pg_temp.who where name=p $$;
create function pg_temp.spend(payer text,debtor text,minor text,day text) returns jsonb language sql as $$
  select app_api.mutate_expense(pg_temp.h(payer),gen_random_uuid(),jsonb_build_object('operation','create','payerId',pg_temp.p(payer),'description',day,'spentOn',day,
    'currency','PEN','amountMinor',minor,'splits',jsonb_build_array(jsonb_build_object('participantId',pg_temp.p(debtor),'amountMinor',minor)))) $$;
create function pg_temp.owed(me text,other text) returns numeric language sql as $$
  select coalesce(sum(case when receiver_id=pg_temp.p(me) then amount else -amount end),0)
  from app_private.space_balance_edges(current_setting('app.space_id')::uuid) where currency='PEN'
    and ((receiver_id=pg_temp.p(me) and sender_id=pg_temp.p(other)) or (sender_id=pg_temp.p(me) and receiver_id=pg_temp.p(other))) $$;
create function pg_temp.left_of(e jsonb) returns numeric language sql as $$
  select (v->>'remainingMinor')::numeric from jsonb_array_elements(app_private.settlement_positions_json(current_setting('app.space_id')::uuid)->'positions') v where v->>'expenseId'=e->>'id' $$;
create function pg_temp.pay(me text,other text,minor text,extra jsonb default '{}',k uuid default gen_random_uuid()) returns jsonb language sql as $$
  select app_api.mutate_bilateral_payment(pg_temp.h(me),k,jsonb_build_object('operation','settle','kind','net','participantId',pg_temp.p(me),
    'counterpartyId',pg_temp.p(other),'currency','PEN','expectedAmountMinor',abs(pg_temp.owed(me,other))::text,'amountMinor',minor,
    'expectedLedgerVersion',app_api.payment_context(pg_temp.h(me))->'ledgerVersion')||extra) $$;
create function pg_temp.refused(me text,other text,minor text,extra jsonb default '{}') returns void language plpgsql as $$
begin
  begin perform pg_temp.pay(me,other,minor,extra);
  exception when sqlstate '22023' or sqlstate '40001' or sqlstate '42501' then return; end;
  raise exception 'accepted % %',minor,extra;
end $$;
do $$
declare n text; i uuid; l uuid; token text; spot uuid; old jsonb; recent jsonb; mine jsonb; state jsonb; command jsonb; k uuid:=gen_random_uuid(); before numeric;
begin
  foreach n in array array['O','V','C'] loop
    i:=gen_random_uuid(); token:=md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text);
    insert into app_private.accounts(id,display_name) values(i,n); perform app_private.make_personal_space(i);
    select link_id into l from app_private.space_members where account_id=i;
    update app_private.accounts set login_link_id=l where id=i;
    insert into app_private.sessions(trip_id,link_id,token_hash,link_version,expires_at)
      select trip_id,id,token,version,clock_timestamp()+interval '1 hour' from app_private.access_links where id=l;
    insert into pg_temp.who values(n,i,token);
  end loop;
  insert into app_private.contacts(owner_id,person_id,name) select a.account,b.account,b.name from pg_temp.who a cross join pg_temp.who b where a.name<>b.name on conflict do nothing;
  spot:=(app_api.space_create(pg_temp.h('O'),gen_random_uuid(),'Casa')->>'id')::uuid;
  perform app_api.space_member_add(pg_temp.h('O'),spot,(select account from pg_temp.who where name='V'),null);
  perform app_api.space_member_add(pg_temp.h('O'),spot,(select account from pg_temp.who where name='C'),null);
  perform set_config('app.space_id',spot::text,true);
  update pg_temp.who set part=(app_api.session_context(hash)->>'participantId')::uuid;

  -- V owes 100 + 60 and is owed 30: 130. Pays 50.
  recent:=pg_temp.spend('O','V','6000','2026-12-20'); old:=pg_temp.spend('O','V','10000','2026-12-10'); mine:=pg_temp.spend('V','O','3000','2026-12-15');
  foreach n in array array['0','-1','13001','1.5','','007'] loop perform pg_temp.refused('O','V',n); end loop;
  perform pg_temp.refused('O','V','5000','{"amountMinor":5000}');
  perform pg_temp.refused('O','V','5000','{"expectedAmountMinor":"12999"}');
  perform pg_temp.refused('O','V','5000','{"expectedAmountMinor":null}');
  perform pg_temp.refused('O','V','5000',jsonb_build_object('kind','expense','expenseId',old->'id'));
  perform pg_temp.refused('C','V','5000',jsonb_build_object('participantId',pg_temp.p('O'),'expectedAmountMinor','13000'));
  if pg_temp.owed('O','V')<>13000 then raise exception 'a refused payment changed the balance'; end if;
  command:=jsonb_build_object('expectedLedgerVersion',app_api.payment_context(pg_temp.h('O'))->'ledgerVersion','expectedAmountMinor','13000','paidOn','2026-12-21');
  state:=pg_temp.pay('O','V','5000',command,k);
  if pg_temp.pay('O','V','5000',command,k)<>state then raise exception 'the retry is not the same'; end if;
  if pg_temp.owed('O','V')<>8000 or pg_temp.owed('V','O')<>-8000 then raise exception 'partial balance is wrong: %',pg_temp.owed('O','V'); end if;
  -- 30 offset and 50 in cash, both from the oldest.
  if pg_temp.left_of(old)<>2000 or pg_temp.left_of(recent)<>6000 or pg_temp.left_of(mine)<>0 then
    raise exception 'partial order is wrong: % % %',pg_temp.left_of(old),pg_temp.left_of(recent),pg_temp.left_of(mine); end if;
  if (select count(*) from app_private.payments where trip_id=spot)<>1 or (select amount_minor from app_private.payments where trip_id=spot)<>5000 then raise exception 'the money is wrong'; end if;
  set constraints all immediate; set constraints all deferred;
  -- The debtor pays another part, then the rest without an amount.
  perform pg_temp.pay('V','O','7999');
  if pg_temp.owed('O','V')<>1 then raise exception 'second part is wrong'; end if;
  perform app_api.mutate_bilateral_payment(pg_temp.h('V'),gen_random_uuid(),jsonb_build_object('operation','settle','kind','net','participantId',pg_temp.p('V'),
    'counterpartyId',pg_temp.p('O'),'currency','PEN','expectedAmountMinor','1','expectedLedgerVersion',app_api.payment_context(pg_temp.h('V'))->'ledgerVersion'));
  if pg_temp.owed('O','V')<>0 then raise exception 'the rest was not settled'; end if;
  -- A denied part comes back alone.
  state:=(select value from jsonb_array_elements(app_api.payment_context(pg_temp.h('O'))->'bilateralEvents') where value->>'amountMinor'='7999');
  perform app_api.mutate_bilateral_payment(pg_temp.h('O'),gen_random_uuid(),jsonb_build_object('operation','deny','id',state->'id','expectedPaymentVersion',state->'version',
    'expectedLedgerVersion',app_api.payment_context(pg_temp.h('O'))->'ledgerVersion'));
  if pg_temp.owed('O','V')<>7999 then raise exception 'the denied part is wrong: %',pg_temp.owed('O','V'); end if;

  -- With an earlier net payment of the group, the other route behaves the same.
  perform pg_temp.spend('O','C','4000','2026-12-22');
  perform app_api.mutate_group_payment(pg_temp.h('C'),gen_random_uuid(),jsonb_build_object('operation','group-settle','senderId',pg_temp.p('C'),
    'receiverId',pg_temp.p('O'),'currency','PEN','amountMinor','1000','expectedLedgerVersion',app_api.payment_context(pg_temp.h('C'))->'ledgerVersion'));
  perform pg_temp.spend('V','O','2000','2026-12-23');
  before:=pg_temp.owed('O','V');
  if before<>5999 or not exists(select 1 from app_private.group_events where trip_id=spot) then raise exception 'group fixture is wrong: %',before; end if;
  perform pg_temp.refused('O','V','6000'); perform pg_temp.refused('O','V','0');
  perform pg_temp.pay('O','V','1500');
  if pg_temp.owed('O','V')<>4499 or pg_temp.owed('O','C')<>3000 then raise exception 'group partial is wrong: % %',pg_temp.owed('O','V'),pg_temp.owed('O','C'); end if;
  if app_private.group_snapshot_json(spot)->'groupCredits'<>'[]'::jsonb then raise exception 'the part left a credit'; end if;
  perform pg_temp.pay('V','O','4499');
  if pg_temp.owed('O','V')<>0 then raise exception 'group rest was not settled'; end if;
  set constraints all immediate;
end $$;
rollback;
