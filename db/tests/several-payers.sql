-- ADR051: an expense paid by several people. Run in the disposable database.
begin;
create function pg_temp.raises(p_code text,p_message text,p_call text) returns void language plpgsql as $$
begin
  execute p_call;
  raise exception 'accepted: %',p_call using errcode='XX999';
exception when others then
  if sqlstate<>p_code or sqlerrm<>p_message then raise exception 'expected % % but got % (%) in %',p_code,p_message,sqlstate,sqlerrm,p_call; end if;
end $$;
create function pg_temp.act(h text,space uuid,command jsonb) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  perform set_config('app.space_id',space::text,true);
  r:=app_api.mutate_expense(h,gen_random_uuid(),command);
  set constraints all immediate; set constraints all deferred;
  perform set_config('app.space_id','',true);
  return r;
end $$;
create function pg_temp.member(space uuid,person uuid) returns uuid language sql as $$ select l.participant_id from app_private.space_members m join app_private.access_links l on l.id=m.link_id where m.trip_id=space and m.account_id=person $$;
create function pg_temp.parts(variadic v text[]) returns jsonb language sql as $$ select jsonb_agg(jsonb_build_object('participantId',v[i],'amountMinor',v[i+1])) from generate_series(1,array_length(v,1),2) i $$;
-- {"debtor>receiver": amount} of one expense.
create function pg_temp.debts(space uuid,expense jsonb) returns jsonb language sql as $$
  select coalesce(jsonb_object_agg(app_private.person_name((v->>'senderId')::uuid)||'>'||app_private.person_name((v->>'receiverId')::uuid),v->>'amountMinor'),'{}')
  from jsonb_array_elements(app_private.settlement_positions_json(space)->'positions') v where v->'expenseId'=expense->'id' $$;
do $$
declare
  ana uuid:=gen_random_uuid(); bruno uuid:=gen_random_uuid(); carla uuid:=gen_random_uuid(); dina uuid:=gen_random_uuid(); luis uuid:=gen_random_uuid(); person uuid; h jsonb:='{}'; r jsonb; e jsonb; f jsonb; wrong jsonb; moved jsonb;
  viaje uuid; casa uuid; home uuid; a text; b text; c text; d text; l text; base jsonb; net numeric; i integer;
begin
  -- The matching: always balanced, few debts, and the same in any order.
  for i in 1..200 loop
    with n as materialized (select gen_random_uuid() as id,floor(random()*1000)-500 as v from generate_series(1,2+i%7)), fixed as materialized (
      select id,case when row_number() over(order by id)=1 then v-sum(v) over() else v end as v from n), m as materialized (select * from app_private.match_debts((select jsonb_object_agg(id,v::text) from fixed)))
    select jsonb_build_object('off',(select count(*) from fixed x where x.v<>coalesce((select sum(amount) from m where receiver=x.id),0)-coalesce((select sum(amount) from m where sender=x.id),0)),
      'many',(select count(*) from m)>greatest(0,(select count(*)-1 from fixed where v<>0)),'bad',(select count(*) from m where amount<=0 or sender=receiver)) into r;
    if r<>'{"off":0,"many":false,"bad":0}' then raise exception 'wrong matching %',r; end if;
  end loop;

  foreach person in array array[ana,bruno,carla,dina] loop
    h:=h||jsonb_build_object(person,md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text));
    insert into app_private.accounts(id,display_name) values(person,case person when ana then 'Ana P' when bruno then 'Bruno P' when carla then 'Carla P' else 'Dina P' end);
    perform app_private.make_personal_space(person,person);
    update app_private.accounts set login_link_id=person where id=person;
    insert into app_private.pin_credentials(link_id,verifier) values(person,'scrypt1$'||repeat('a',22)||'$'||repeat('b',86));
    perform app_private.open_session(person,h->>person::text);
  end loop;
  insert into app_private.accounts(id,display_name,created_by) values(luis,'Luis P',ana);
  insert into app_private.contacts(owner_id,person_id,name) select o,p,'x' from unnest(array[ana,bruno,carla,dina]) o,unnest(array[ana,bruno,carla,dina]) p where o<>p on conflict do nothing;
  insert into app_private.contacts(owner_id,person_id,name) values(ana,luis,'x') on conflict do nothing;
  select id into home from app_private.trip where owner_account_id=ana and space_kind='personal';
  viaje:=(app_api.space_create_with(h->>ana::text,gen_random_uuid(),'Viaje P',array[bruno,carla,dina,luis],'pair')->>'id')::uuid;
  casa:=(app_api.space_create_with(h->>ana::text,gen_random_uuid(),'Casa P',array[bruno,carla,dina],'pair')->>'id')::uuid;
  a:=pg_temp.member(viaje,ana); b:=pg_temp.member(viaje,bruno); c:=pg_temp.member(viaje,carla); d:=pg_temp.member(viaje,dina); l:=pg_temp.member(viaje,luis);
  base:=jsonb_build_object('operation','create','payerId',a,'description','Cena','spentOn','2026-12-10','currency','PEN','amountMinor','24000',
    'splits',pg_temp.parts(a,'7000',b,'8000',c,'7000',d,'2000'),'payers',pg_temp.parts(a,'14000',b,'10000'));

  -- What each one put minus their share, with the fewest debts.
  e:=pg_temp.act(h->>ana::text,viaje,base);
  if e->'payers' is distinct from (select jsonb_agg(v order by v->>'participantId') from jsonb_array_elements(base->'payers') v) then raise exception 'payers not returned %',e; end if;
  if pg_temp.debts(viaje,e)<>'{"Carla P>Ana P":"7000","Dina P>Bruno P":"2000"}' then raise exception 'wrong debts %',pg_temp.debts(viaje,e); end if;
  -- Somebody who put less than their share still owes the rest.
  f:=pg_temp.act(h->>ana::text,viaje,base||jsonb_build_object('amountMinor','12000','splits',pg_temp.parts(a,'4000',b,'4000',c,'4000'),'payers',pg_temp.parts(a,'11000',b,'1000')));
  if pg_temp.debts(viaje,f)<>'{"Carla P>Ana P":"4000","Bruno P>Ana P":"3000"}' then raise exception 'wrong partial payer %',pg_temp.debts(viaje,f); end if;
  -- One part owed to two people.
  f:=pg_temp.act(h->>ana::text,viaje,base||jsonb_build_object('amountMinor','9000','splits',pg_temp.parts(c,'9000'),'payers',pg_temp.parts(a,'6000',b,'3000')));
  if pg_temp.debts(viaje,f)<>'{"Carla P>Ana P":"6000","Carla P>Bruno P":"3000"}' then raise exception 'wrong two receivers %',pg_temp.debts(viaje,f); end if;
  -- With one payer nothing changes, and there is no trace of the others.
  f:=pg_temp.act(h->>ana::text,viaje,base-'payers');
  if f ? 'payers' or pg_temp.debts(viaje,f)<>'{"Bruno P>Ana P":"8000","Carla P>Ana P":"7000","Dina P>Ana P":"2000"}' then raise exception 'single payer changed %',pg_temp.debts(viaje,f); end if;

  foreach wrong in array array[pg_temp.parts(a,'24000'),pg_temp.parts(a,'14000',b,'9000'),pg_temp.parts(a,'14000',a,'10000'),pg_temp.parts(b,'14000',c,'10000'),pg_temp.parts(a,'24000',b,'0'),
      pg_temp.parts(a,'14000',gen_random_uuid()::text,'10000'),'[]','{}','"x"']::jsonb[] loop
    perform pg_temp.raises('22023','invalid_payers',format('select pg_temp.act(%L,%L,%L)',h->>ana::text,viaje,base||jsonb_build_object('payers',wrong)));
  end loop;
  -- Nobody records what only others paid.
  perform pg_temp.raises('42501','expense_forbidden',format('select pg_temp.act(%L,%L,%L)',h->>carla::text,viaje,base));

  -- Only whoever recorded it edits it, not the other payers.
  perform pg_temp.raises('42501','expense_forbidden',format('select pg_temp.act(%L,%L,%L)',h->>bruno::text,viaje,base||jsonb_build_object('operation','update','id',e->'id','expectedVersion',1)));
  perform pg_temp.raises('42501','expense_forbidden',format('select pg_temp.act(%L,%L,%L)',h->>bruno::text,viaje,jsonb_build_object('operation','void','id',e->'id','expectedVersion',1)));
  if app_private.can_move(bruno,(select x from app_private.expenses x where id=(e->>'id')::uuid)) then raise exception 'another payer may move it'; end if;
  -- An older page keeps them, unless the total no longer fits.
  e:=pg_temp.act(h->>ana::text,viaje,base-'payers'||jsonb_build_object('operation','update','id',e->'id','expectedVersion',1,'description','Cena larga'));
  if jsonb_array_length(e->'payers')<>2 then raise exception 'payers lost %',e; end if;
  perform pg_temp.raises('22023','payers_required',format('select pg_temp.act(%L,%L,%L)',h->>ana::text,viaje,base-'payers'||jsonb_build_object('operation','update','id',e->'id','expectedVersion',2,'amountMinor','25000','splits',pg_temp.parts(a,'25000'))));
  e:=pg_temp.act(h->>ana::text,viaje,base||jsonb_build_object('operation','update','id',e->'id','expectedVersion',2,'payers',null));
  if e ? 'payers' or pg_temp.debts(viaje,e)->>'Bruno P>Ana P'<>'8000' then raise exception 'not back to one %',e; end if;
  e:=pg_temp.act(h->>ana::text,viaje,base||jsonb_build_object('operation','update','id',e->'id','expectedVersion',3));
  if (select count(*) from app_private.expense_revisions v where v.expense_id=(e->>'id')::uuid and v.snapshot ? 'payers')<>3 then raise exception 'history without payers'; end if;

  -- Paying for somebody moves all that person owes, to each receiver.
  f:=pg_temp.act(h->>ana::text,viaje,base||jsonb_build_object('amountMinor','9000','splits',pg_temp.parts(c,'9000'),'payers',pg_temp.parts(a,'6000',b,'3000'),'description','Bote'));
  perform pg_temp.raises('22023','invalid_cover',format('select app_api.cover_confirm(%L,gen_random_uuid(),%L,false,false)',h->>bruno::text,jsonb_build_array(jsonb_build_object('expense',f->'id','person',c,'version',1))));
  r:=app_api.cover_confirm(h->>dina::text,gen_random_uuid(),jsonb_build_array(jsonb_build_object('expense',f->'id','person',c,'version',1)),false,false);
  if pg_temp.debts(viaje,f)<>'{"Dina P>Ana P":"6000","Dina P>Bruno P":"3000","Carla P>Dina P":"9000"}' then raise exception 'wrong covered part %',pg_temp.debts(viaje,f); end if;
  perform app_api.cover_confirm(h->>dina::text,gen_random_uuid(),jsonb_build_array(jsonb_build_object('expense',f->'id','person',c,'version',2)),null,true);
  if pg_temp.debts(viaje,f)<>'{"Carla P>Ana P":"6000","Carla P>Bruno P":"3000"}' then raise exception 'not undone %',pg_temp.debts(viaje,f); end if;
  perform app_api.cover_confirm(h->>dina::text,gen_random_uuid(),jsonb_build_array(jsonb_build_object('expense',f->'id','person',c,'version',3)),true,false);
  if pg_temp.debts(viaje,f)<>'{"Dina P>Ana P":"6000","Dina P>Bruno P":"3000"}' then raise exception 'wrong invitation %',pg_temp.debts(viaje,f); end if;

  -- Moving keeps them, and needs all of them there.
  r:=app_api.move_options(h->>ana::text,array[(e->>'id')::uuid]);
  moved:=app_api.move_confirm(h->>ana::text,gen_random_uuid(),jsonb_build_array(jsonb_build_object('expense',e->'id','version',e->'version')),casa,'{}');
  r:=app_private.expense_json((moved#>>'{expenses,0}')::uuid);
  if jsonb_array_length(r->'payers')<>2 or pg_temp.debts(casa,r)<>'{"Carla P>Ana P":"7000","Dina P>Bruno P":"2000"}' then raise exception 'lost on moving %',r; end if;
  -- Settling between two people settles their part only.
  net:=(app_api.cross_space_review(h->>bruno::text,dina,'PEN')->>'netMinor')::numeric;
  if net<>5000 then raise exception 'wrong balance between them %',net; end if;
  perform app_api.cross_space_confirm(h->>bruno::text,dina,'PEN',gen_random_uuid(),app_api.cross_space_review(h->>bruno::text,dina,'PEN'));
  if app_api.cross_space_review(h->>dina::text,bruno,'PEN')->>'netMinor'<>'0' or app_api.cross_space_review(h->>ana::text,carla,'PEN')->>'netMinor'='0' then raise exception 'wrong settlement'; end if;
  perform pg_temp.raises('55000','move_settled',format('select app_api.move_confirm(%L,gen_random_uuid(),%L,%L,%L)',h->>ana::text,jsonb_build_array(jsonb_build_object('expense',r->'id','version',r->'version')),viaje,'{}'));

  -- Personal: whoever only put money sees that expense and nothing else.
  a:=pg_temp.member(home,ana);
  f:=pg_temp.act(h->>ana::text,home,base||jsonb_build_object('payerId',a,'amountMinor','9000','splits',pg_temp.parts(a,'4000',carla::text,'5000'),'payers',pg_temp.parts(a,'6000',bruno::text,'3000')));
  if not f->'payers' @> pg_temp.parts(bruno::text,'3000') or not f->'payers' @> pg_temp.parts(a,'6000') then raise exception 'wrong people in Personal %',f; end if;
  if pg_temp.debts((f->>'ledgerId')::uuid,f)<>'{"Carla P>Ana P":"2000","Carla P>Bruno P":"3000"}' then raise exception 'wrong Personal debts %',pg_temp.debts((f->>'ledgerId')::uuid,f); end if;
  if not app_private.space_open((f->>'ledgerId')::uuid,bruno) or app_private.space_open((f->>'ledgerId')::uuid,dina) then raise exception 'wrong access to the expense'; end if;
  select x into r from jsonb_array_elements(app_api.month_expenses(h->>ana::text,'2026-12-01')) x where x->'id'=f->'id';
  if not r->'names' @> jsonb_build_object(pg_temp.member((f->>'ledgerId')::uuid,bruno),'Bruno P') then raise exception 'unnamed payer %',r; end if;

  -- From the draft.
  perform set_config('app.space_id',viaje::text,true); a:=pg_temp.member(viaje,ana);
  r:=base-'operation'||jsonb_build_object('id',gen_random_uuid(),'spentOn','2026-12-28','selected',true,'reviewed',true,'keepBoth',false,'evidence','x','sourceRow',1,'warnings','[]'::jsonb,'duplicateExpenseIds','[]'::jsonb);
  r:=app_api.mutate_import(h->>ana::text,gen_random_uuid(),jsonb_build_object('operation','create','sourceType','manual','rows',jsonb_build_array(r)))->'job';
  r:=app_api.mutate_import(h->>ana::text,gen_random_uuid(),jsonb_build_object('operation','confirm','id',r->'id','expectedVersion',r->'version'))->'job';
  if r#>>'{results,0,status}'<>'persisted' or (select count(*) from app_private.expense_payers where expense_id=(r#>>'{results,0,expenseId}')::uuid)<>2 then raise exception 'draft lost the payers %',r; end if;

  -- Consolidated: soles and dollars add up to the cent.
  perform set_config('app.space_id','',true);
  viaje:=(app_api.space_create_with(h->>ana::text,gen_random_uuid(),'Cambio P',array[bruno,carla],'pair')->>'id')::uuid;
  update app_private.trip set settlement_mode='consolidated',rate_numerator=37333,rate_denominator=10000 where id=viaje;
  a:=pg_temp.member(viaje,ana); b:=pg_temp.member(viaje,bruno); c:=pg_temp.member(viaje,carla);
  base:=base||jsonb_build_object('payerId',a);
  f:=pg_temp.act(h->>ana::text,viaje,base||jsonb_build_object('currency','USD','amountMinor','1001','splits',pg_temp.parts(a,'333',b,'334',c,'334'),'payers',pg_temp.parts(a,'500',b,'501')));
  if (select sum(value::numeric) from jsonb_each_text(pg_temp.debts(viaje,f))) not between 1246 and 1248 or pg_temp.debts(viaje,f)::text like '%.%' then raise exception 'wrong conversion %',pg_temp.debts(viaje,f); end if;
end $$;
-- A direct write that breaks the total is rejected at the end.
do $$ begin
  begin
    update app_private.expense_payers set amount_minor=amount_minor+1 where ctid=(select ctid from app_private.expense_payers limit 1);
    set constraints all immediate;
    raise exception 'unbalanced payers accepted';
  exception when check_violation then null; end;
  if has_table_privilege('cusco_bff','app_private.expense_payers','select') or has_function_privilege('cusco_bff','app_private.payers_of(uuid)','execute') then raise exception 'wrong permissions'; end if;
end $$;
rollback;
