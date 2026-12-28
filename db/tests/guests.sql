-- Delegation for participants without access. Run in the disposable database.
begin;
do $$
declare
  owner uuid:=gen_random_uuid(); friend uuid:=gen_random_uuid(); guest uuid:=gen_random_uuid(); other_guest uuid:=gen_random_uuid();
  owner_link uuid; friend_link uuid; legacy_link uuid;
  owner_hash text:=md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text);
  friend_hash text:=md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text);
  space uuid; o uuid; f uuid; g uuid; h uuid; personal uuid;
  item jsonb; plan jsonb; result jsonb; state jsonb; key uuid:=gen_random_uuid(); event app_private.group_events; pair app_private.bilateral_events;
begin
  insert into app_private.accounts(id,display_name) values(owner,'Dueña'),(friend,'Amigo');
  perform app_private.make_personal_space(owner); perform app_private.make_personal_space(friend);
  select m.link_id into owner_link from app_private.space_members m where m.account_id=owner;
  select m.link_id into friend_link from app_private.space_members m where m.account_id=friend;
  update app_private.accounts set login_link_id=case id when owner then owner_link else friend_link end where id in(owner,friend);
  insert into app_private.sessions(trip_id,link_id,token_hash,link_version,expires_at)
    select trip_id,id,case id when owner_link then owner_hash else friend_hash end,version,clock_timestamp()+interval '1 hour'
    from app_private.access_links where id in(owner_link,friend_link);
  space:=(app_api.space_create(owner_hash,gen_random_uuid(),'Casa')->>'id')::uuid;
  -- Only contacts, or people of a shared space, can be added.
  insert into app_private.contacts(owner_id,person_id,name) select a.id,b.id,b.display_name from app_private.accounts a cross join app_private.accounts b where a.id<>b.id on conflict do nothing;
  perform app_api.space_member_add(owner_hash,space,friend,null);
  perform app_api.space_member_add(owner_hash,space,guest,'Invitada');
  perform app_api.space_member_add(owner_hash,space,other_guest,'Invitado dos');
  select l.participant_id into o from app_private.space_members m join app_private.access_links l on l.id=m.link_id where m.trip_id=space and m.account_id=owner;
  select l.participant_id into f from app_private.space_members m join app_private.access_links l on l.id=m.link_id where m.trip_id=space and m.account_id=friend;
  select l.participant_id into g from app_private.space_members m join app_private.access_links l on l.id=m.link_id where m.trip_id=space and m.account_id=guest;
  select l.participant_id into h from app_private.space_members m join app_private.access_links l on l.id=m.link_id where m.trip_id=space and m.account_id=other_guest;

  perform set_config('app.space_id',space::text,true);
  if (select count(*) from jsonb_array_elements(app_api.session_context(owner_hash)->'participants') p where p->>'managed'='true')<>2
    or exists(select 1 from jsonb_array_elements(app_api.session_context(friend_hash)->'participants') p where p ? 'managed')
    then raise exception 'wrong managed participants'; end if;

  item:=jsonb_build_object('operation','create','payerId',g,'description','Mercado','spentOn','2026-12-10','currency','PEN','amountMinor','9000',
    'splits',jsonb_build_array(jsonb_build_object('participantId',o,'amountMinor','5000'),jsonb_build_object('participantId',f,'amountMinor','3000'),jsonb_build_object('participantId',h,'amountMinor','1000')));
  begin
    perform app_api.mutate_expense(friend_hash,gen_random_uuid(),item);
    raise exception 'member acted for a guest';
  exception when insufficient_privilege then null; end;
  begin
    perform app_api.mutate_expense(owner_hash,gen_random_uuid(),item||jsonb_build_object('payerId',f));
    raise exception 'owner acted for a person with access';
  exception when insufficient_privilege then null; end;
  result:=app_api.mutate_expense(owner_hash,gen_random_uuid(),item);
  if not exists(select 1 from app_private.expenses e join app_private.space_members m on m.link_id=e.created_by
    where e.id=(result->>'id')::uuid and e.payer_id=g and m.account_id=owner)
    then raise exception 'delegated expense is not attributed to the owner'; end if;
  begin
    perform app_api.mutate_expense(friend_hash,gen_random_uuid(),jsonb_build_object('operation','void','id',result->'id','expectedVersion',1));
    raise exception 'member voided a guest expense';
  exception when insufficient_privilege then null; end;
  result:=app_api.mutate_expense(owner_hash,gen_random_uuid(),(item||jsonb_build_object('operation','update','id',result->'id','expectedVersion',1,'description','Mercado semanal')));
  if result->>'version'<>'2' then raise exception 'owner could not edit a guest expense'; end if;

  -- One guest owes another: only the owner can record that receipt or deny it.
  state:=app_api.payment_context(owner_hash);
  item:=jsonb_build_object('operation','settle','participantId',g,'counterpartyId',h,'kind','net','currency','PEN',
    'expectedAmountMinor','1000','expectedLedgerVersion',state->'ledgerVersion');
  begin
    perform app_api.mutate_bilateral_payment(friend_hash,gen_random_uuid(),item);
    raise exception 'member settled between guests';
  exception when insufficient_privilege then null; end;
  begin
    perform app_api.mutate_bilateral_payment(owner_hash,gen_random_uuid(),item||jsonb_build_object('participantId',f,'counterpartyId',g,'expectedAmountMinor','3000'));
    raise exception 'owner settled as a person with access';
  exception when insufficient_privilege then null; end;
  perform app_api.mutate_bilateral_payment(owner_hash,gen_random_uuid(),item);
  select * into strict pair from app_private.bilateral_events where trip_id=space;
  if pair.sender_id<>h or pair.receiver_id<>g or pair.amount_minor<>1000 then raise exception 'wrong guest receipt'; end if;
  state:=app_api.payment_context(owner_hash);
  item:=jsonb_build_object('operation','deny','id',pair.id,'expectedPaymentVersion',1,'expectedLedgerVersion',state->'ledgerVersion');
  begin
    perform app_api.mutate_bilateral_payment(friend_hash,gen_random_uuid(),item);
    raise exception 'member denied a guest receipt';
  exception when insufficient_privilege then null; end;
  perform app_api.mutate_bilateral_payment(owner_hash,gen_random_uuid(),item);

  -- The group ledger takes over once a group transfer exists: same boundary.
  state:=app_api.payment_context(friend_hash);
  perform app_api.mutate_group_payment(friend_hash,gen_random_uuid(),jsonb_build_object('operation','group-settle','senderId',f,'receiverId',g,
    'currency','PEN','amountMinor','3000','expectedLedgerVersion',state->'ledgerVersion'));
  select * into strict event from app_private.group_events where trip_id=space;
  state:=app_api.payment_context(owner_hash);
  item:=jsonb_build_object('operation','settle','participantId',g,'counterpartyId',h,'kind','net','currency','PEN',
    'expectedAmountMinor','1000','expectedLedgerVersion',state->'ledgerVersion');
  begin
    perform app_api.mutate_bilateral_payment(friend_hash,gen_random_uuid(),item);
    raise exception 'member settled between guests in the group ledger';
  exception when insufficient_privilege then null; end;
  perform app_api.mutate_bilateral_payment(owner_hash,gen_random_uuid(),item);
  for event in select * from app_private.group_events where trip_id=space order by created_ledger_version desc loop
    state:=app_api.payment_context(owner_hash);
    item:=jsonb_build_object('operation','group-deny','id',event.id,'expectedPaymentVersion',event.version,'expectedLedgerVersion',state->'ledgerVersion');
    begin
      perform app_api.mutate_group_payment(friend_hash,gen_random_uuid(),item);
      raise exception 'member denied a guest group receipt';
    exception when insufficient_privilege then null; end;
    perform app_api.mutate_group_payment(owner_hash,gen_random_uuid(),item);
  end loop;

  -- The owner owes the guest: the receipt keeps the guest as receiver.
  perform set_config('app.space_id','',true);
  if app_api.space_dashboard(owner_hash,'2026-12-01')#>>'{balances,0,managed}' is distinct from 'true'
    or app_api.space_dashboard(friend_hash,'2026-12-01')#>>'{balances,0,managed}' is distinct from 'false'
    then raise exception 'wrong managed balance'; end if;
  begin
    perform app_api.cross_space_confirm(friend_hash,guest,'PEN',gen_random_uuid(),app_api.cross_space_review(friend_hash,guest,'PEN'));
    raise exception 'debtor confirmed for a guest they do not manage';
  exception when insufficient_privilege then null; end;
  plan:=app_api.cross_space_review(owner_hash,guest,'PEN');
  if plan->>'netMinor'<>'-5000' then raise exception 'wrong delegated plan'; end if;
  result:=app_api.cross_space_confirm(owner_hash,guest,'PEN',key,plan);
  if result is distinct from app_api.cross_space_confirm(owner_hash,guest,'PEN',key,plan) then raise exception 'delegated retry duplicated'; end if;
  if (select count(*) from app_private.cross_space_settlements where payer_id=owner and receiver_id=guest and confirmed_by=owner and amount_minor=5000)<>1
    then raise exception 'wrong delegated receipt'; end if;
  if exists(select 1 from jsonb_array_elements(app_api.space_dashboard(owner_hash,'2026-12-01')->'balances') b where b->>'id'=guest::text)
    then raise exception 'delegated settlement left debt open'; end if;

  -- Receiving a login ends the delegation immediately.
  update app_private.accounts set login_link_id=(select link_id from app_private.space_members where account_id=guest and trip_id=space) where id=guest;
  perform set_config('app.space_id',space::text,true);
  begin
    perform app_api.mutate_expense(owner_hash,gen_random_uuid(),jsonb_build_object('operation','create','payerId',g,'description','Otro','spentOn','2026-12-10','currency','PEN','amountMinor','100',
      'splits',jsonb_build_array(jsonb_build_object('participantId',o,'amountMinor','100'))));
    raise exception 'delegation survived a login';
  exception when insufficient_privilege then null; end;
  if has_function_privilege('cusco_bff','app_private.manages_participant(app_private.access_links,uuid)','EXECUTE')
    then raise exception 'private helper exposed'; end if;
end $$;
rollback;
