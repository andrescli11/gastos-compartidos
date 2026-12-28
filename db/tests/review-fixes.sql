-- Regressions from the independent review. Run in the disposable database.
begin;
do $$
declare
  legacy constant uuid:='00000000-0000-4000-8000-000000000001';
  verifier text:='scrypt1$'||repeat('A',22)||'$'||repeat('A',86);
  admin_hash text:=md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text);
  late_hash text:=md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text);
  second_hash text:=md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text);
  o_hash text:=md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text);
  v_hash text:=md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text);
  admin_link uuid; person uuid; late_account uuid:=gen_random_uuid(); late_link uuid; second_link uuid;
  o uuid:=gen_random_uuid(); v uuid:=gen_random_uuid(); space uuid; op uuid; vp uuid;
  state jsonb; payment uuid; item jsonb;
begin
  insert into app_private.access_links(trip_id,role,token_hash) values(legacy,'admin',md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text)) returning id into admin_link;
  insert into app_private.sessions(trip_id,link_id,token_hash,link_version,expires_at) values(legacy,admin_link,admin_hash,1,clock_timestamp()+interval '1 hour');

  -- A migrated participant without a login: enabling a PIN opens the same account.
  insert into app_private.participants(trip_id,display_name) values(legacy,'Sin enlace') returning id into person;
  insert into app_private.access_links(trip_id,participant_id,role,token_hash) values(legacy,person,'participant',md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text)) returning id into late_link;
  insert into app_private.accounts(id,display_name) values(late_account,'Sin enlace');
  insert into app_private.space_members values(late_account,legacy,late_link);
  perform app_api.manage_pin(admin_hash,gen_random_uuid(),late_link,0,'set',verifier);
  perform app_api.exchange_pin(late_link,1,(select version from app_private.access_links where id=late_link),verifier,late_hash);
  if jsonb_array_length(app_api.space_dashboard(late_hash,'2026-12-01')->'spaces')<>2 then raise exception 'adopted login lacks its spaces'; end if;
  -- A second valid login of the same person opens it too, and creates nothing.
  insert into app_private.access_links(trip_id,participant_id,role,token_hash) values(legacy,person,'participant',md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text)) returning id into second_link;
  perform app_api.manage_pin(admin_hash,gen_random_uuid(),second_link,0,'set',verifier);
  perform app_api.exchange_pin(second_link,1,(select version from app_private.access_links where id=second_link),verifier,second_hash);
  if app_api.space_dashboard(second_hash,'2026-12-01')->'spaces' is distinct from app_api.space_dashboard(late_hash,'2026-12-01')->'spaces'
    then raise exception 'second login opened another account'; end if;

  perform app_api.account_create(admin_hash,o,'O',verifier); perform app_api.account_create(admin_hash,v,'V',verifier);
  perform app_api.exchange_pin(o,1,1,verifier,o_hash); perform app_api.exchange_pin(v,1,1,verifier,v_hash);
  begin
    perform app_api.session_context(o_hash);
    raise exception 'Personal space used without an explicit scope';
  exception when insufficient_privilege then null; end;

  -- A general payment after a joint settlement is attributed to the open expense.
  space:=(app_api.space_create(o_hash,gen_random_uuid(),'Casa')->>'id')::uuid;
  -- Only contacts, or people of a shared space, can be added.
  insert into app_private.contacts(owner_id,person_id,name) select a.id,b.id,b.display_name from app_private.accounts a cross join app_private.accounts b where a.id<>b.id on conflict do nothing;
  perform app_api.space_member_add(o_hash,space,v,null);
  perform set_config('app.space_id',space::text,true);
  op:=(app_api.session_context(o_hash)->>'participantId')::uuid; vp:=(app_api.session_context(v_hash)->>'participantId')::uuid;
  item:=jsonb_build_object('operation','create','payerId',op,'description','Uno','spentOn','2026-12-10','currency','PEN','amountMinor','10000',
    'splits',jsonb_build_array(jsonb_build_object('participantId',vp,'amountMinor','10000')));
  perform app_api.mutate_expense(o_hash,gen_random_uuid(),item);
  perform app_api.cross_space_confirm(o_hash,v,'PEN',gen_random_uuid(),app_api.cross_space_review(o_hash,v,'PEN'));
  perform app_api.mutate_expense(o_hash,gen_random_uuid(),item||'{"description":"Dos"}');
  state:=app_api.payment_context(v_hash);
  perform app_api.mutate_payment(v_hash,gen_random_uuid(),jsonb_build_object('operation','register','senderId',vp,'receiverId',op,
    'amountMinor','10000','currency','PEN','expectedLedgerVersion',state->'ledgerVersion'));
  select id into strict payment from app_private.payments where trip_id=space;
  state:=app_api.payment_context(o_hash);
  perform app_api.mutate_payment(o_hash,gen_random_uuid(),jsonb_build_object('operation','confirm','id',payment,'expectedPaymentVersion',1,
    'expectedLedgerVersion',state->'ledgerVersion','reviewedLedgerVersion',state->'ledgerVersion'));
  state:=app_api.payment_context(o_hash);
  if jsonb_array_length(state->'reconciliationRequired')<>0
    or exists(select 1 from jsonb_array_elements(state->'positions') p where (p->>'remainingMinor')::numeric<>0)
    then raise exception 'general payment recaptured a settled expense'; end if;
  if has_function_privilege('cusco_bff','app_private.adopt_pin_login(uuid)','EXECUTE') then raise exception 'private helper exposed'; end if;
end $$;
rollback;
