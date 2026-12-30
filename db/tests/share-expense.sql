-- ADR053: sharing an expense of one's own from its form. Run in the disposable database.
begin;
create function pg_temp.raises(p_code text,p_message text,p_call text) returns void language plpgsql as $$
begin
  execute p_call;
  raise exception 'accepted: %',p_call using errcode='XX999';
exception when others then
  if sqlstate<>p_code or sqlerrm<>p_message then raise exception 'expected % % but got % (%) in %',p_code,p_message,sqlstate,sqlerrm,p_call; end if;
end $$;
create function pg_temp.member(space uuid,person uuid) returns uuid language sql as $$ select l.participant_id from app_private.space_members m join app_private.access_links l on l.id=m.link_id where m.trip_id=space and m.account_id=person $$;
create function pg_temp.debts(e uuid) returns jsonb language sql as $$
  select coalesce(jsonb_object_agg(app_private.person_name((v->>'senderId')::uuid)||'>'||app_private.person_name((v->>'receiverId')::uuid),v->>'amountMinor'),'{}')
  from jsonb_array_elements(app_private.settlement_positions_json((select trip_id from app_private.expenses where id=e))->'positions') v where (v->>'expenseId')::uuid=e $$;
create function pg_temp.mutate(h text,space uuid,command jsonb) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  perform set_config('app.space_id',space::text,true);
  r:=app_api.mutate_expense(h,gen_random_uuid(),command);
  perform set_config('app.space_id','',true);
  return r;
end $$;
create function pg_temp.share(h text,space uuid,k uuid,command jsonb) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  perform set_config('app.space_id',space::text,true);
  r:=app_api.expense_share(h,k,command);
  if current_setting('app.space_id')<>space::text then raise exception 'another space left selected'; end if;
  perform set_config('app.space_id','',true);
  return r;
end $$;
do $$
declare
  ana uuid:=gen_random_uuid(); bruno uuid:=gen_random_uuid(); eva uuid:=gen_random_uuid(); diego uuid; loose uuid; person uuid; h jsonb:='{}';
  home uuid; casa uuid; me uuid; mine uuid; e uuid; k uuid; own jsonb; c jsonb; r jsonb; ledger uuid; other uuid; n integer;
begin
  foreach person in array array[ana,bruno,eva] loop
    h:=h||jsonb_build_object(person,md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text));
    insert into app_private.accounts(id,display_name) values(person,case person when ana then 'Ana S' when bruno then 'Bruno S' else 'Eva S' end);
    perform app_private.make_personal_space(person,person);
    update app_private.accounts set login_link_id=person where id=person;
    insert into app_private.pin_credentials(link_id,verifier) values(person,'scrypt1$'||repeat('a',22)||'$'||repeat('b',86));
    perform app_private.open_session(person,h->>person::text);
  end loop;
  insert into app_private.contacts(owner_id,person_id,name) values(ana,bruno,'Bruno S'),(bruno,ana,'Ana S') on conflict do nothing;
  diego:=(app_api.personal_people(h->>ana::text,array['Diego S'],0)#>>'{people,0}')::uuid;
  loose:=(app_api.personal_people(h->>ana::text,'{}',1)#>>'{people,0}')::uuid;
  select id into home from app_private.trip where owner_account_id=ana and space_kind='personal';
  casa:=(app_api.space_create(h->>ana::text,gen_random_uuid(),'Casa S')->>'id')::uuid;
  me:=pg_temp.member(home,ana); mine:=pg_temp.member(casa,ana);
  own:=jsonb_build_object('operation','create','payerId',me,'description','Cena S','spentOn','2026-12-10','currency','PEN','amountMinor','24000','place','La Caleta','bank','{"concept":"POS 123"}'::jsonb,
    'splits',jsonb_build_array(jsonb_build_object('participantId',me,'amountMinor','24000')),
    'items',jsonb_build_array(jsonb_build_object('name','Ceviche','amountMinor','24000','participantIds','[]'::jsonb)));

  -- Personal: by item, with a contact and somebody unnamed. The rest stays.
  e:=(pg_temp.mutate(h->>ana::text,home,own)->>'id')::uuid; k:=gen_random_uuid();
  update app_private.expenses set source='image' where id=e;
  c:=jsonb_build_object('operation','update','id',e,'expectedVersion',1,'to','{"place":"personal"}'::jsonb,'payerId',me,'description','Cena S','spentOn','2026-12-10','currency','PEN','amountMinor','26000',
    'splits',jsonb_build_array(jsonb_build_object('participantId',me,'amountMinor','9000'),jsonb_build_object('participantId',bruno,'amountMinor','9000'),jsonb_build_object('participantId',loose,'amountMinor','8000')),
    'items',jsonb_build_array(jsonb_build_object('name','Ceviche','amountMinor','18000','participantIds',jsonb_build_array(me,bruno)),jsonb_build_object('name','Jarra','amountMinor','8000','participantIds',jsonb_build_array(loose))));
  perform set_config('app.space_id',home::text,true);
  perform pg_temp.raises('42501','space_forbidden',format('select app_api.expense_share(%L,gen_random_uuid(),%L)',h->>bruno::text,c));
  perform pg_temp.raises('40001','expense_version_conflict',format('select app_api.expense_share(%L,gen_random_uuid(),%L)',h->>ana::text,c||'{"expectedVersion":2}'));
  perform pg_temp.raises('55000','share_not_alone',format('select app_api.expense_share(%L,gen_random_uuid(),%L)',h->>ana::text,c||'{"to":{"place":"new","name":"X"}}'));
  perform pg_temp.raises('22023','invalid_share',format('select app_api.expense_share(%L,gen_random_uuid(),%L)',h->>ana::text,c||'{"to":{"place":"here"}}'));
  perform pg_temp.raises('22023','invalid_share',format('select app_api.expense_share(%L,gen_random_uuid(),%L)',h->>ana::text,c-'to'));
  perform pg_temp.raises('22023','invalid_share',format('select app_api.expense_share(%L,gen_random_uuid(),%L)',h->>ana::text,c||jsonb_build_object('splits',jsonb_build_array(jsonb_build_object('participantId',me,'amountMinor','26000')))));
  -- Eva is nobody Ana knows.
  perform pg_temp.raises('42501','person_forbidden',format('select app_api.expense_share(%L,gen_random_uuid(),%L)',h->>ana::text,replace(c::text,bruno::text,eva::text)));
  perform pg_temp.raises('23514','split_total_mismatch',format('select app_api.expense_share(%L,gen_random_uuid(),%L)',h->>ana::text,(c-'items')||'{"amountMinor":"26001"}'));
  if (select state from app_private.expenses where id=e)<>'active' then raise exception 'half saved'; end if;
  perform set_config('app.space_id','',true);
  r:=pg_temp.share(h->>ana::text,home,k,c);
  set constraints all immediate; set constraints all deferred;
  if pg_temp.share(h->>ana::text,home,k,c)<>r then raise exception 'saved twice'; end if;
  perform set_config('app.space_id',home::text,true);
  perform pg_temp.raises('23505','idempotency_conflict',format('select app_api.expense_share(%L,%L,%L)',h->>ana::text,k,c||'{"description":"Otra"}'));
  perform set_config('app.space_id','',true);
  other:=(r#>>'{expense,id}')::uuid;
  if r->>'spaceId'<>home::text or r#>>'{expense,source}'<>'image' or r#>>'{expense,place}'<>'La Caleta' or r#>>'{expense,bank,concept}'<>'POS 123' or r#>>'{expense,payerId}'<>me::text
    or r#>>'{expense,ledgerId}' is null or (select state from app_private.expenses where id=e)<>'voided' or pg_temp.debts(other)<>'{"Bruno S>Ana S":"9000","Persona 2>Ana S":"8000"}' then raise exception 'wrong Personal % %',r,pg_temp.debts(other); end if;
  -- Bruno only sees that expense, without the bank data.
  perform set_config('app.space_id',(select id::text from app_private.trip where owner_account_id=bruno and space_kind='personal'),true);
  r:=app_api.list_expenses(h->>bruno::text);
  perform set_config('app.space_id','',true);
  if jsonb_array_length(r)<>1 or r#>>'{0,id}'<>other::text or r->0 ? 'bank' then raise exception 'Bruno sees %',r; end if;
  -- Shared already: its own form corrects it, and it can be only Ana's again.
  perform set_config('app.space_id',home::text,true);
  perform pg_temp.raises('42501','share_forbidden',format('select app_api.expense_share(%L,gen_random_uuid(),%L)',h->>ana::text,c||jsonb_build_object('id',other)));
  perform set_config('app.space_id','',true);
  r:=pg_temp.mutate(h->>ana::text,home,(own-'items')||jsonb_build_object('operation','update','id',other,'expectedVersion',1));
  if pg_temp.debts(other)<>'{}' then raise exception 'still owed'; end if;
  perform set_config('app.space_id',(select id::text from app_private.trip where owner_account_id=bruno and space_kind='personal'),true);
  if app_api.list_expenses(h->>bruno::text)<>'[]' then raise exception 'Bruno still sees it'; end if;
  perform set_config('app.space_id','',true);

  -- A space where Ana is alone: a new one, only with the expense and its people.
  own:=replace(own::text,me::text,mine::text)::jsonb;
  c:=jsonb_build_object('operation','update','expectedVersion',1,'payerId',mine,'description','Cena S','nameAuto',false,'spentOn','2026-12-10','currency','PEN','amountMinor','24000','place',null,
    'splits',jsonb_build_array(jsonb_build_object('participantId',mine,'amountMinor','8000'),jsonb_build_object('participantId',bruno,'amountMinor','8000'),jsonb_build_object('participantId',diego,'amountMinor','8000')),
    'payers',jsonb_build_array(jsonb_build_object('participantId',mine,'amountMinor','20000'),jsonb_build_object('participantId',diego,'amountMinor','4000')));
  perform pg_temp.mutate(h->>ana::text,casa,own||'{"description":"Otro S"}');
  e:=(pg_temp.mutate(h->>ana::text,casa,own)->>'id')::uuid;
  r:=pg_temp.share(h->>ana::text,casa,gen_random_uuid(),c||jsonb_build_object('id',e,'to','{"place":"new","name":"Cena del puerto"}'::jsonb));
  set constraints all immediate; set constraints all deferred;
  other:=(r->>'spaceId')::uuid; e:=(r#>>'{expense,id}')::uuid;
  if (select name from app_private.trip where id=other)<>'Cena del puerto' or (select count(*) from app_private.space_members where trip_id=other)<>3 or (select count(*) from app_private.expenses where trip_id=other)<>1
    or pg_temp.debts(e)<>'{"Bruno S>Ana S":"8000","Diego S>Ana S":"4000"}' or r->'expense' ? 'place' or r#>>'{expense,bank,concept}'<>'POS 123'
    or (select count(*) from app_private.space_members where trip_id=casa)<>1 or not exists(select 1 from app_private.expense_moves where expense_id=e and from_trip_id=casa) then raise exception 'wrong new space % %',r,pg_temp.debts(e); end if;
  -- To Personal: nobody enters the space.
  e:=(pg_temp.mutate(h->>ana::text,casa,own)->>'id')::uuid;
  r:=pg_temp.share(h->>ana::text,casa,gen_random_uuid(),(c-'payers')||jsonb_build_object('id',e,'to','{"place":"personal"}'::jsonb));
  if r->>'spaceId'<>home::text or r#>>'{expense,payerId}'<>me::text or pg_temp.debts((r#>>'{expense,id}')::uuid)<>'{"Bruno S>Ana S":"8000","Diego S>Ana S":"8000"}' or (select count(*) from app_private.space_members where trip_id=casa)<>1 then raise exception 'wrong Personal from a space %',r; end if;
  -- While people are joining from a link it does not change.
  e:=(pg_temp.mutate(h->>ana::text,casa,own)->>'id')::uuid;
  perform app_api.split_open(h->>ana::text,e,gen_random_uuid(),encode(sha256('s'),'hex'),'equal',null,null);
  perform set_config('app.space_id',casa::text,true);
  perform pg_temp.raises('55000','split_open',format('select app_api.expense_share(%L,gen_random_uuid(),%L)',h->>ana::text,c||jsonb_build_object('id',e,'to','{"place":"add"}'::jsonb)));
  if (select count(*) from app_private.space_members where trip_id=casa)<>1 then raise exception 'half added'; end if;
  -- In the same space: the same expense, and the others stay as they were.
  e:=(app_api.mutate_expense(h->>ana::text,gen_random_uuid(),own)->>'id')::uuid; k:=gen_random_uuid();
  perform pg_temp.raises('42501','person_forbidden',format('select app_api.expense_share(%L,gen_random_uuid(),%L)',h->>ana::text,replace((c||jsonb_build_object('id',e,'to','{"place":"add"}'::jsonb))::text,bruno::text,eva::text)));
  c:=c||jsonb_build_object('id',e,'to','{"place":"add"}'::jsonb);
  r:=pg_temp.share(h->>ana::text,casa,k,c);
  if pg_temp.share(h->>ana::text,casa,k,c)<>r then raise exception 'added twice'; end if;
  set constraints all immediate; set constraints all deferred;
  select count(*) into n from app_private.expenses x where x.trip_id=casa and x.state='active' and exists(select 1 from app_private.expense_splits s where s.expense_id=x.id and s.participant_id<>mine);
  if r#>>'{expense,id}'<>e::text or r#>>'{expense,version}'<>'2' or n<>1 or (select count(*) from app_private.space_members where trip_id=casa)<>3 or pg_temp.debts(e)<>'{"Bruno S>Ana S":"8000","Diego S>Ana S":"4000"}' then raise exception 'wrong same space %',r; end if;
  -- With more people its own form shares it.
  e:=(pg_temp.mutate(h->>ana::text,casa,own)->>'id')::uuid;
  perform set_config('app.space_id',casa::text,true);
  perform pg_temp.raises('55000','share_not_alone',format('select app_api.expense_share(%L,gen_random_uuid(),%L)',h->>ana::text,c||jsonb_build_object('id',e)));
  perform set_config('app.space_id','',true);

  if not has_function_privilege('cusco_bff','app_api.expense_share(text,uuid,jsonb)','execute') or has_function_privilege('public','app_api.expense_share(text,uuid,jsonb)','execute') then raise exception 'wrong permissions'; end if;
end $$;
rollback;
