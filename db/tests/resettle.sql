-- A corrected expense leaves an ordinary balance. Run in the disposable database.
begin;
create table pg_temp.who(name text primary key,account uuid,hash text,part uuid);
create table pg_temp.at(space uuid);
grant all on pg_temp.who,pg_temp.at to public;
create function pg_temp.h(p text) returns text language sql as $$ select hash from pg_temp.who where name=p $$;
create function pg_temp.p(p text) returns uuid language sql as $$ select part from pg_temp.who where name=p $$;
create function pg_temp.a(p text) returns uuid language sql as $$ select account from pg_temp.who where name=p $$;
create function pg_temp.spend(payer text,debtor text,minor text,extra jsonb default '{"operation":"create"}') returns jsonb language sql as $$
  select app_api.mutate_expense(pg_temp.h(payer),gen_random_uuid(),case when extra->>'operation'='void' then extra else
    jsonb_build_object('payerId',pg_temp.p(payer),'description','x','spentOn','2026-12-10','currency','PEN','amountMinor',minor,
      'splits',jsonb_build_array(jsonb_build_object('participantId',pg_temp.p(debtor),'amountMinor',minor)))||extra end) $$;
-- Positive when the first person is owed by the second, as the home shows it.
create function pg_temp.owed(me text,other text) returns numeric language sql as $$
  select coalesce((select (b->>'PEN')::numeric from jsonb_array_elements(app_api.space_dashboard(pg_temp.h(me),'2026-12-01')->'balances') b
    where b->>'id'=pg_temp.a(other)::text),0) $$;
-- The same, only for the space in use.
create function pg_temp.here(me text,other text) returns numeric language sql as $$
  select coalesce(sum(case when receiver_id=pg_temp.p(me) then amount else -amount end),0)
  from app_private.space_balance_edges(current_setting('app.space_id')::uuid) where currency='PEN'
    and ((receiver_id=pg_temp.p(me) and sender_id=pg_temp.p(other)) or (sender_id=pg_temp.p(me) and receiver_id=pg_temp.p(other))) $$;
create function pg_temp.joint(me text,other text) returns void language plpgsql as $$
declare review jsonb:=app_api.cross_space_review(pg_temp.h(me),pg_temp.a(other),'PEN');
begin
  if (review->>'blocked')::boolean then raise exception 'joint settlement blocked: %',review; end if;
  perform app_api.cross_space_confirm(pg_temp.h(me),pg_temp.a(other),'PEN',gen_random_uuid(),review);
  if pg_temp.owed(me,other)<>0 then raise exception 'joint settlement left a balance'; end if;
end $$;
create function pg_temp.local(me text,other text) returns void language plpgsql as $$
begin
  perform app_api.mutate_bilateral_payment(pg_temp.h(me),gen_random_uuid(),jsonb_build_object('operation','settle','kind','net',
    'participantId',pg_temp.p(me),'counterpartyId',pg_temp.p(other),'currency','PEN','expectedAmountMinor',abs(pg_temp.owed(me,other))::text,
    'expectedLedgerVersion',app_api.payment_context(pg_temp.h(me))->'ledgerVersion'));
  if pg_temp.owed(me,other)<>0 then raise exception 'local settlement left a balance'; end if;
end $$;
do $$
declare n text; i uuid; l uuid; token text; spot uuid; e jsonb; f jsonb; state jsonb;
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
  spot:=(app_api.space_create(pg_temp.h('O'),gen_random_uuid(),'Casa')->>'id')::uuid;
  -- Only contacts, or people of a shared space, can be added.
  insert into app_private.contacts(owner_id,person_id,name) select a.id,b.id,b.display_name from app_private.accounts a cross join app_private.accounts b where a.id<>b.id on conflict do nothing;
  perform app_api.space_member_add(pg_temp.h('O'),spot,pg_temp.a('V'),null);
  perform app_api.space_member_add(pg_temp.h('O'),spot,pg_temp.a('C'),null);
  perform set_config('app.space_id',spot::text,true);
  update pg_temp.who set part=(app_api.session_context(hash)->>'participantId')::uuid;

  -- Reduced: the difference is owed back, blocks nobody, and settles again.
  e:=pg_temp.spend('O','V','10000'); perform pg_temp.joint('O','V');
  e:=pg_temp.spend('O','V','9000',jsonb_build_object('operation','update','id',e->'id','expectedVersion',e->'version'));
  if pg_temp.owed('V','O')<>1000 or pg_temp.owed('O','V')<>-1000 then raise exception 'correction balance is wrong'; end if;
  state:=app_api.payment_context(pg_temp.h('C'));
  if jsonb_array_length(state->'reconciliationRequired')<>1 or not(state->'reconciliationRequired'->0 ? 'creditId') or state->'groupCredits'<>'[]'::jsonb
    then raise exception 'correction still blocks the space'; end if;
  f:=pg_temp.spend('C','V','500');
  perform app_api.mutate_group_payment(pg_temp.h('C'),gen_random_uuid(),jsonb_build_object('operation','group-settle','senderId',pg_temp.p('O'),
    'receiverId',pg_temp.p('C'),'currency','PEN','amountMinor','500','expectedLedgerVersion',app_api.payment_context(pg_temp.h('C'))->'ledgerVersion'));
  if pg_temp.owed('C','V')+pg_temp.owed('C','O')<>0 then raise exception 'third party could not settle'; end if;
  perform pg_temp.joint('V','O');
  -- Reverted afterwards: the refund stands and the original debt reopens. Part of
  -- it runs through C, who was paid directly by O; everyone's net stays exact.
  e:=pg_temp.spend('O','V','10000',jsonb_build_object('operation','update','id',e->'id','expectedVersion',e->'version'));
  if pg_temp.owed('O','V')+pg_temp.owed('O','C')<>1000 or pg_temp.owed('C','O')+pg_temp.owed('C','V')<>0
    then raise exception 'reopened balance is wrong'; end if;
  perform pg_temp.joint('O','V');

  -- Same rule inside a space without any group event yet.
  spot:=(app_api.space_create(pg_temp.h('O'),gen_random_uuid(),'Otro')->>'id')::uuid;
  perform app_api.space_member_add(pg_temp.h('O'),spot,pg_temp.a('V'),null);
  perform set_config('app.space_id',spot::text,true);
  update pg_temp.who set part=(app_api.session_context(hash)->>'participantId')::uuid where name<>'C';
  e:=pg_temp.spend('O','V','10000'); perform pg_temp.joint('O','V');
  e:=pg_temp.spend('O','V','9000',jsonb_build_object('operation','update','id',e->'id','expectedVersion',e->'version'));
  perform pg_temp.local('V','O');
  -- Voided: the whole amount is owed back, offset against a newer expense.
  perform pg_temp.spend('O','V',null,jsonb_build_object('operation','void','id',e->'id','expectedVersion',e->'version'));
  if pg_temp.owed('V','O')<>9000 then raise exception 'void balance is wrong: %',pg_temp.owed('V','O'); end if;
  perform pg_temp.spend('O','V','4000');
  if pg_temp.owed('V','O')<>5000 then raise exception 'void balance was not offset'; end if;
  perform pg_temp.joint('V','O');

  -- Payments inside a single space follow the same rule, cash and offsets alike.
  spot:=(app_api.space_create(pg_temp.h('O'),gen_random_uuid(),'Local')->>'id')::uuid;
  perform app_api.space_member_add(pg_temp.h('O'),spot,pg_temp.a('V'),null);
  perform app_api.space_member_add(pg_temp.h('O'),spot,pg_temp.a('C'),null);
  perform set_config('app.space_id',spot::text,true);
  update pg_temp.who set part=(app_api.session_context(hash)->>'participantId')::uuid;
  e:=pg_temp.spend('O','V','10000'); f:=pg_temp.spend('V','O','4000'); perform pg_temp.local('O','V');
  e:=pg_temp.spend('O','V','9000',jsonb_build_object('operation','update','id',e->'id','expectedVersion',e->'version'));
  if pg_temp.owed('V','O')<>1000 then raise exception 'cash correction is wrong: %',pg_temp.owed('V','O'); end if;
  if (app_api.cross_space_review(pg_temp.h('V'),pg_temp.a('O'),'PEN')->>'blocked')::boolean then raise exception 'local correction still blocks'; end if;
  perform pg_temp.local('V','O');
  perform pg_temp.spend('V','O',null,jsonb_build_object('operation','void','id',f->'id','expectedVersion',f->'version'));
  if pg_temp.owed('O','V')<>4000 then raise exception 'offset correction is wrong: %',pg_temp.owed('O','V'); end if;
  -- The previous settlement can still be denied, and everything stays exact.
  state:=app_api.payment_context(pg_temp.h('O'));
  perform app_api.mutate_bilateral_payment(pg_temp.h('O'),gen_random_uuid(),jsonb_build_object('operation','deny',
    'id',state->'bilateralEvents'->0->'id','expectedPaymentVersion',state->'bilateralEvents'->0->'version','expectedLedgerVersion',state->'ledgerVersion'));
  if pg_temp.owed('O','V')<>10000 then raise exception 'denied settlement is wrong: %',pg_temp.owed('O','V'); end if;
  perform pg_temp.joint('O','V');

  -- Voiding an expense between O and V must not redirect what C is owed or owes,
  -- even when an older group payment could have absorbed the new balance.
  spot:=(app_api.space_create(pg_temp.h('O'),gen_random_uuid(),'Terceros')->>'id')::uuid;
  perform app_api.space_member_add(pg_temp.h('O'),spot,pg_temp.a('V'),null);
  perform app_api.space_member_add(pg_temp.h('O'),spot,pg_temp.a('C'),null);
  perform set_config('app.space_id',spot::text,true);
  update pg_temp.who set part=(app_api.session_context(hash)->>'participantId')::uuid;
  e:=pg_temp.spend('O','V','10000'); perform pg_temp.local('O','V');
  f:=pg_temp.spend('O','V','7000'); perform pg_temp.joint('O','V');
  perform pg_temp.spend('C','V','5000'); perform pg_temp.spend('O','C','5000');
  perform app_api.mutate_group_payment(pg_temp.h('V'),gen_random_uuid(),jsonb_build_object('operation','group-settle','senderId',pg_temp.p('V'),
    'receiverId',pg_temp.p('O'),'currency','PEN','amountMinor','1000','expectedLedgerVersion',app_api.payment_context(pg_temp.h('V'))->'ledgerVersion'));
  if pg_temp.here('C','V')<>4000 or pg_temp.here('O','C')<>4000 then raise exception 'unexpected chain'; end if;
  perform pg_temp.spend('O','V',null,jsonb_build_object('operation','void','id',e->'id','expectedVersion',e->'version'));
  perform pg_temp.spend('O','V',null,jsonb_build_object('operation','void','id',f->'id','expectedVersion',f->'version'));
  if pg_temp.here('C','V')<>4000 or pg_temp.here('O','C')<>4000 or pg_temp.here('V','O')<>17000 then
    raise exception 'a correction redirected the debts of a third person: % % %',pg_temp.here('C','V'),pg_temp.here('O','C'),pg_temp.here('V','O'); end if;
  -- A new group payment does review those balances and may use them.
  perform app_api.mutate_group_payment(pg_temp.h('O'),gen_random_uuid(),jsonb_build_object('operation','group-settle','senderId',pg_temp.p('O'),
    'receiverId',pg_temp.p('V'),'currency','PEN','amountMinor','13000','expectedLedgerVersion',app_api.payment_context(pg_temp.h('O'))->'ledgerVersion'));
  if pg_temp.here('V','O')<>0 or pg_temp.here('C','V')<>0 or pg_temp.here('O','C')<>0 then
    raise exception 'new group payment ignored the balance: % % %',pg_temp.here('V','O'),pg_temp.here('C','V'),pg_temp.here('O','C'); end if;
end $$;
rollback;
