-- Run after the new migrations in the disposable database.
begin;
do $$
declare
  legacy constant uuid:='00000000-0000-4000-8000-000000000001';
  admin_account uuid; admin_link uuid; admin_hash text:=md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text);
  alice uuid:=gen_random_uuid(); bob uuid:=gen_random_uuid(); outsider uuid:=gen_random_uuid();
  alice_hash text:=md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text); bob_hash text:=md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text); outsider_hash text:=md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text);
  alice_space uuid; bob_space uuid; home uuid; trip uuid; pending uuid; retry_key uuid:=gen_random_uuid();
  alice_home uuid; bob_home uuid; alice_trip uuid; bob_trip uuid;
  result jsonb; plan jsonb; expense_id uuid; incoming_verifier text:='scrypt1$'||repeat('A',22)||'$'||repeat('A',86);
begin
  insert into app_private.access_links(trip_id,role,token_hash) values(legacy,'admin',md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text)) returning id into admin_link;
  insert into app_private.accounts(display_name,login_link_id) values('Admin de prueba',admin_link) returning id into admin_account;
  insert into app_private.space_members values(admin_account,legacy,admin_link);
  insert into app_private.sessions(trip_id,link_id,token_hash,link_version,expires_at)
    values(legacy,admin_link,admin_hash,1,clock_timestamp()+interval '1 hour');

  perform app_api.account_create(admin_hash,alice,'Alice',incoming_verifier);
  perform app_api.account_create(admin_hash,alice,'Alice',incoming_verifier);
  perform app_api.account_create(admin_hash,bob,'Bob',incoming_verifier);
  perform app_api.account_create(admin_hash,outsider,'Externo',incoming_verifier);
  perform app_api.exchange_pin(alice,1,1,incoming_verifier,alice_hash);
  perform app_api.exchange_pin(bob,1,1,incoming_verifier,bob_hash);
  perform app_api.exchange_pin(outsider,1,1,incoming_verifier,outsider_hash);

  select id into strict alice_space from app_private.trip where owner_account_id=alice and space_kind='personal';
  select id into strict bob_space from app_private.trip where owner_account_id=bob and space_kind='personal';
  home:=(app_api.space_create(alice_hash,gen_random_uuid(),'Casa')->>'id')::uuid;
  trip:=(app_api.space_create(bob_hash,gen_random_uuid(),'Viaje juntos')->>'id')::uuid;
  -- Only contacts, or people of a shared space, can be added.
  insert into app_private.contacts(owner_id,person_id,name) select a.id,b.id,b.display_name from app_private.accounts a cross join app_private.accounts b where a.id<>b.id on conflict do nothing;
  perform app_api.space_member_add(alice_hash,home,bob,null);
  perform app_api.space_member_add(bob_hash,trip,alice,null);
  begin
    perform app_api.space_member_add(outsider_hash,home,outsider,null);
    raise exception 'outsider enrolled';
  exception when insufficient_privilege then null; end;
  begin
    perform set_config('app.space_id',alice_space::text,true);
    perform app_api.session_context(bob_hash);
    raise exception 'personal space exposed';
  exception when insufficient_privilege then null; end;
  begin
    perform set_config('app.space_id',bob_space::text,true);
    perform app_api.session_context(admin_hash);
    raise exception 'personal space exposed to platform administrator';
  exception when insufficient_privilege then null; end;
  begin
    perform set_config('app.space_id',home::text,true);
    perform app_api.session_context(outsider_hash);
    raise exception 'shared space exposed';
  exception when insufficient_privilege then null; end;

  perform set_config('app.space_id',home::text,true);
  alice_home:=(app_api.session_context(alice_hash)->>'participantId')::uuid;
  bob_home:=(app_api.session_context(bob_hash)->>'participantId')::uuid;
  perform app_api.mutate_expense(alice_hash,gen_random_uuid(),jsonb_build_object('operation','create',
    'payerId',alice_home,'description','Cena','spentOn','2026-12-12','currency','PEN','amountMinor','8000',
    'splits',jsonb_build_array(jsonb_build_object('participantId',bob_home,'amountMinor','8000'))));
  perform set_config('app.space_id',trip::text,true);
  alice_trip:=(app_api.session_context(alice_hash)->>'participantId')::uuid;
  bob_trip:=(app_api.session_context(bob_hash)->>'participantId')::uuid;
  perform app_api.mutate_expense(bob_hash,gen_random_uuid(),jsonb_build_object('operation','create',
    'payerId',bob_trip,'description','Taxi','spentOn','2026-12-14','currency','PEN','amountMinor','2000',
    'splits',jsonb_build_array(jsonb_build_object('participantId',alice_trip,'amountMinor','2000'))));
  perform app_api.mutate_expense(bob_hash,gen_random_uuid(),jsonb_build_object('operation','create',
    'payerId',bob_trip,'description','Entrada','spentOn','2026-12-14','currency','USD','amountMinor','1500',
    'splits',jsonb_build_array(jsonb_build_object('participantId',alice_trip,'amountMinor','1500'))));
  perform set_config('app.space_id',alice_space::text,true);
  expense_id:=(app_api.session_context(alice_hash)->>'participantId')::uuid;
  perform app_api.mutate_expense(alice_hash,gen_random_uuid(),jsonb_build_object('operation','create',
    'payerId',expense_id,'description','Libro privado','spentOn','2026-12-20','currency','PEN','amountMinor','4000',
    'splits',jsonb_build_array(jsonb_build_object('participantId',expense_id,'amountMinor','4000'))));
  perform set_config('app.space_id','',true);
  result:=app_api.space_dashboard(alice_hash,'2026-12-01');
  if jsonb_array_length(result->'spaces')<>3
    or jsonb_array_length(result->'expenses')<>3
    or result#>>'{balances,0,PEN}' is distinct from '6000'
    or result#>>'{balances,0,USD}' is distinct from '-1500'
    then raise exception 'wrong home snapshot'; end if;
  result:=app_api.space_dashboard(outsider_hash,'2026-12-01');
  if jsonb_array_length(result->'spaces')<>1 or jsonb_array_length(result->'expenses')<>0
    then raise exception 'dashboard leaked another account'; end if;
  plan:=app_api.cross_space_review(alice_hash,bob,'PEN');
  if plan->>'netMinor'<>'6000' or jsonb_array_length(plan->'spaces')<>2 then raise exception 'wrong settlement plan'; end if;
  begin
    perform app_api.cross_space_confirm(bob_hash,alice,'PEN',gen_random_uuid(),app_api.cross_space_review(bob_hash,alice,'PEN'));
    raise exception 'sender confirmed own transfer';
  exception when insufficient_privilege then null; end;
  begin
    perform app_api.cross_space_confirm(alice_hash,bob,'PEN',gen_random_uuid(),jsonb_set(plan,'{netMinor}','"7000"'));
    raise exception 'accepted a different amount';
  exception when serialization_failure then null; end;
  result:=app_api.cross_space_confirm(alice_hash,bob,'PEN',retry_key,plan);
  if result is distinct from app_api.cross_space_confirm(alice_hash,bob,'PEN',retry_key,plan)
    then raise exception 'retry generated another receipt'; end if;
  begin
    perform app_api.cross_space_confirm(alice_hash,bob,'PEN',retry_key,plan,'2026-12-05');
    raise exception 'the retry changed the date';
  exception when unique_violation then null; end;
  if (select count(*) from app_private.cross_space_effects where receipt_id=(result->>'id')::uuid)<>2
    then raise exception 'incorrect expense allocations'; end if;
  if app_api.space_dashboard(alice_hash,'2026-12-01')#>>'{balances,0,PEN}' is distinct from '0'
    or app_api.space_dashboard(alice_hash,'2026-12-01')#>>'{balances,0,USD}' is distinct from '-1500'
    then raise exception 'settlement changed the wrong currency or left PEN open'; end if;
  if exists(select 1 from app_private.payments where trip_id in(home,trip)) then
    raise exception 'cross-space application invented a cash payment'; end if;
  if has_table_privilege('cusco_bff','app_private.accounts','SELECT')
    or has_function_privilege('anon','app_api.space_dashboard(text,date)','EXECUTE')
    or has_function_privilege('authenticated','app_api.cross_space_confirm(text,uuid,text,uuid,jsonb)','EXECUTE')
    or has_function_privilege('anon','app_api.cross_space_confirm(text,uuid,text,uuid,jsonb,date)','EXECUTE')
    then raise exception 'unsafe permissions'; end if;
  -- Actual confirmed money remains visible even if an older payment has no expense
  -- position. It settles like any other balance and cannot be discharged twice.
  insert into app_private.payments(trip_id,sender_id,receiver_id,amount_minor,currency,state,version,
    created_by,confirmed_by,confirmed_at)
  select trip,bob_trip,alice_trip,300,'USD','confirmed',2,m.link_id,m.link_id,clock_timestamp()
    from app_private.space_members m where m.trip_id=trip and m.account_id=alice;
  plan:=app_api.cross_space_review(alice_hash,bob,'USD');
  if plan->>'netMinor' is distinct from '-1800' or plan->>'blocked' is distinct from 'false'
    or app_api.space_dashboard(alice_hash,'2026-12-01')#>>'{balances,0,USD}' is distinct from '-1800'
    then raise exception 'legacy overpayment lost from the ledger'; end if;
  -- A payment still pending keeps blocking its pair until it is resolved.
  insert into app_private.payments(trip_id,sender_id,receiver_id,amount_minor,currency,created_by)
  select trip,bob_trip,alice_trip,50,'USD',m.link_id from app_private.space_members m where m.trip_id=trip and m.account_id=alice
    returning id into pending;
  if app_api.cross_space_review(alice_hash,bob,'USD')->>'blocked' is distinct from 'true'
    then raise exception 'pending payment no longer blocks'; end if;
  delete from app_private.payments where id=pending;
  plan:=app_api.cross_space_review(bob_hash,alice,'USD');
  begin
    perform app_api.cross_space_confirm(bob_hash,alice,'USD',gen_random_uuid(),plan,'1999-12-31');
    raise exception 'accepted an impossible date';
  exception when invalid_parameter_value then null; end;
  result:=app_api.cross_space_confirm(bob_hash,alice,'USD',retry_key,plan,'2026-12-05');
  if result is distinct from app_api.cross_space_confirm(bob_hash,alice,'USD',retry_key,plan,'2026-12-05') then raise exception 'the retry with a date is not the same'; end if;
  if (select array_agg(distinct m->>'currency'||' '||(m->>'appliedOn') order by m->>'currency'||' '||(m->>'appliedOn')) from app_private.trip t
      cross join lateral jsonb_array_elements(app_private.payment_ledger_json(t.id,false)->'crossSpaceMovements') m where t.id in(home,trip))
    is distinct from array['PEN '||(clock_timestamp() at time zone 'America/Lima')::date,'USD 2026-12-05'] then raise exception 'the date received is not shown'; end if;
  plan:=app_api.cross_space_review(alice_hash,bob,'USD');
  if plan->>'netMinor' is distinct from '0' or plan->'spaces' is distinct from '[]'::jsonb
    then raise exception 'legacy overpayment discharged twice'; end if;
  perform app_api.manage_pin(admin_hash,gen_random_uuid(),alice,1,'disable',null);
  begin
    perform app_api.space_dashboard(alice_hash,'2026-12-01');
    raise exception 'disabled PIN left a valid session';
  exception when invalid_authorization_specification then null; end;
end $$;
rollback;
