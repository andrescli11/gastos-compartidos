-- ADR050: place, bank data and suggested name. Run in the disposable database.
begin;
create function pg_temp.raises(p_code text,p_call text) returns void language plpgsql as $$
begin
  execute p_call;
  raise exception 'accepted: %',p_call using errcode='XX999';
exception when others then
  if sqlstate<>p_code then raise exception 'expected % but got % (%) in %',p_code,sqlstate,sqlerrm,p_call; end if;
end $$;
create function pg_temp.act(h text,space uuid,command jsonb) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  perform set_config('app.space_id',space::text,true);
  r:=app_api.mutate_expense(h,gen_random_uuid(),command);
  perform set_config('app.space_id','',true);
  return r;
end $$;
create function pg_temp.seen(h text,space uuid,expense jsonb) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  perform set_config('app.space_id',space::text,true);
  select e into r from jsonb_array_elements(app_api.list_expenses(h)) e where e->'id'=expense->'id';
  perform set_config('app.space_id','',true);
  return r;
end $$;
create function pg_temp.month(h text,expense jsonb) returns jsonb language sql as $$ select e from jsonb_array_elements(app_api.month_expenses(h,'2026-12-01')) e where e->'id'=expense->'id' $$;
create function pg_temp.member(space uuid,person uuid) returns uuid language sql as $$ select l.participant_id from app_private.space_members m join app_private.access_links l on l.id=m.link_id where m.trip_id=space and m.account_id=person $$;
do $$
declare
  ana uuid:=gen_random_uuid(); bruno uuid:=gen_random_uuid(); carla uuid:=gen_random_uuid(); luis uuid:=gen_random_uuid(); person uuid; h jsonb:='{}'; r jsonb; e jsonb; job jsonb;
  viaje uuid; casa uuid; home uuid; a uuid; b uuid; l uuid; base jsonb; wrong jsonb; row_id uuid:=gen_random_uuid(); moved jsonb;
  bank jsonb:='{"concept":"IZI*LACALETA 0012","recipient":"Rosa M.","note":"almuerzo","time":"13:05","method":"Yape","operation":"0012345"}';
begin
  foreach person in array array[ana,bruno,carla] loop
    h:=h||jsonb_build_object(person,md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text));
    insert into app_private.accounts(id,display_name) values(person,case person when ana then 'Ana D' when bruno then 'Bruno D' else 'Carla D' end);
    perform app_private.make_personal_space(person,person);
    update app_private.accounts set login_link_id=person where id=person;
    insert into app_private.pin_credentials(link_id,verifier) values(person,'scrypt1$'||repeat('a',22)||'$'||repeat('b',86));
    perform app_private.open_session(person,h->>person::text);
  end loop;
  insert into app_private.accounts(id,display_name,created_by) values(luis,'Luis D',ana);
  insert into app_private.contacts(owner_id,person_id,name) select o,p,'x' from unnest(array[ana,bruno]) o,unnest(array[ana,bruno,carla,luis]) p where o<>p and (o=ana or p<>luis) on conflict do nothing;
  select id into home from app_private.trip where owner_account_id=ana and space_kind='personal';
  viaje:=(app_api.space_create_with(h->>ana::text,gen_random_uuid(),'Viaje D',array[bruno,carla,luis],'pair')->>'id')::uuid;
  casa:=(app_api.space_create_with(h->>ana::text,gen_random_uuid(),'Casa D',array[bruno,luis],'pair')->>'id')::uuid;
  a:=pg_temp.member(viaje,ana); b:=pg_temp.member(viaje,bruno); l:=pg_temp.member(viaje,luis);
  base:=jsonb_build_object('payerId',a,'description','Almuerzo en La Caleta','spentOn','2026-12-10','currency','PEN','amountMinor','2000',
    'splits',jsonb_build_array(jsonb_build_object('participantId',a,'amountMinor','1000'),jsonb_build_object('participantId',b,'amountMinor','1000')));

  -- Without the new data an expense is as before.
  e:=pg_temp.act(h->>ana::text,viaje,base||'{"operation":"create"}');
  if e ?| array['place','nameAuto','bank'] then raise exception 'data invented %',e; end if;
  foreach wrong in array array['{"place":" "}','{"place":7}',jsonb_build_object('place',repeat('x',121)),'{"nameAuto":"yes"}','{"nameAuto":null}','{"bank":{}}','{"bank":[]}','{"bank":{"other":"x"}}',
      '{"bank":{"concept":" "}}','{"bank":{"time":"25:00"}}','{"bank":{"concept":"4111 1111 1111 1234"}}','{"bank":{"concept":7}}']::jsonb[] loop
    perform pg_temp.raises('22023',format('select pg_temp.act(%L,%L,%L)',h->>ana::text,viaje,base||'{"operation":"create"}'||wrong));
  end loop;

  -- Everybody sees the place; only whoever paid or recorded it, the bank data.
  e:=pg_temp.act(h->>ana::text,viaje,base||jsonb_build_object('operation','create','place','La Caleta','nameAuto',true,'bank',bank));
  if e->'bank' is distinct from bank or e->>'place'<>'La Caleta' or e->'nameAuto'<>'true' then raise exception 'not returned %',e; end if;
  if pg_temp.seen(h->>ana::text,viaje,e)->'bank' is distinct from bank or pg_temp.month(h->>ana::text,e)->'bank' is distinct from bank then raise exception 'own data hidden'; end if;
  r:=pg_temp.seen(h->>bruno::text,viaje,e);
  if r->>'place'<>'La Caleta' or r ? 'bank' or r::text like '%0012345%' then raise exception 'leaked in the list %',r; end if;
  r:=pg_temp.month(h->>bruno::text,e);
  if r is null or r ? 'bank' then raise exception 'leaked in the month %',r; end if;
  if app_private.payment_ledger_json(viaje,true)::text like '%0012345%' or app_api.move_options(h->>ana::text,array[(e->>'id')::uuid])::text like '%0012345%' then raise exception 'leaked elsewhere'; end if;
  if (select snapshot->'bank' from app_private.expense_revisions where expense_id=(e->>'id')::uuid) is distinct from bank then raise exception 'no history'; end if;

  -- An older page leaves out what it does not know: it stays.
  e:=pg_temp.act(h->>ana::text,viaje,base||jsonb_build_object('operation','update','id',e->'id','expectedVersion',1));
  if e->'bank' is distinct from bank or e->>'place'<>'La Caleta' or not e ? 'nameAuto' then raise exception 'lost %',e; end if;
  e:=pg_temp.act(h->>ana::text,viaje,base||jsonb_build_object('operation','update','id',e->'id','expectedVersion',2,'description','Aniversario','place',null,'bank',bank||'{"concept":"IZI*LA CALETA"}'));
  if e ?| array['place','nameAuto'] or e#>>'{bank,concept}'<>'IZI*LA CALETA' then raise exception 'not corrected %',e; end if;

  -- Bruno's expense of the space: Ana, who created it, may not edit it, and does not read it.
  r:=pg_temp.act(h->>bruno::text,viaje,base||jsonb_build_object('operation','create','payerId',b,'bank',bank));
  if pg_temp.seen(h->>ana::text,viaje,r) ? 'bank' then raise exception 'leaked to the creator'; end if;
  -- Ana records for Luis, who has no access.
  r:=pg_temp.act(h->>ana::text,viaje,base||jsonb_build_object('operation','create','payerId',l,'bank',bank));
  if pg_temp.seen(h->>ana::text,viaje,r)->'bank' is distinct from bank then raise exception 'hidden from who recorded it'; end if;

  -- An admin edits somebody else's expense without reading or replacing it.
  update app_private.access_links set role='admin',participant_id=null where id=(select link_id from app_private.space_members where trip_id=viaje and account_id=carla);
  if pg_temp.seen(h->>carla::text,viaje,e) ? 'bank' then raise exception 'leaked to the admin'; end if;
  perform pg_temp.raises('42501',format('select pg_temp.act(%L,%L,%L)',h->>carla::text,viaje,base||jsonb_build_object('operation','update','id',e->'id','expectedVersion',3,'bank',null)));
  r:=pg_temp.act(h->>carla::text,viaje,base||jsonb_build_object('operation','update','id',e->'id','expectedVersion',3));
  if r ? 'bank' or not pg_temp.seen(h->>ana::text,viaje,e) ? 'bank' then raise exception 'wrong after the admin %',r; end if;
  -- Another payer does not inherit them.
  r:=pg_temp.act(h->>carla::text,viaje,base||jsonb_build_object('operation','update','id',e->'id','expectedVersion',4,'payerId',b));
  if pg_temp.seen(h->>bruno::text,viaje,e) ? 'bank' or (select x.bank from app_private.expenses x where id=(e->>'id')::uuid) is not null then raise exception 'inherited by the new payer'; end if;

  -- Moving carries everything, and whoever moves it reads nothing new.
  e:=pg_temp.act(h->>ana::text,casa,replace(base::text,b::text,pg_temp.member(casa,bruno)::text)::jsonb||jsonb_build_object('operation','create','payerId',pg_temp.member(casa,ana),
    'splits',jsonb_build_array(jsonb_build_object('participantId',pg_temp.member(casa,ana),'amountMinor','2000')),'place','La Caleta','nameAuto',true,'bank',bank));
  moved:=app_api.move_confirm(h->>ana::text,gen_random_uuid(),jsonb_build_array(jsonb_build_object('expense',e->'id','version',1)),viaje,'{}');
  r:=pg_temp.seen(h->>ana::text,viaje,jsonb_build_object('id',moved#>'{expenses,0}'));
  if r->'bank' is distinct from bank or r->>'place'<>'La Caleta' or r->'nameAuto'<>'true' then raise exception 'lost on moving %',r; end if;
  if (select snapshot->'bank' from app_private.expense_revisions where expense_id=(r->>'id')::uuid) is distinct from bank then raise exception 'moved without history'; end if;
  perform app_private.add_space_member(casa,carla);
  update app_private.access_links set role='admin',participant_id=null where id=(select link_id from app_private.space_members where trip_id=casa and account_id=carla);
  moved:=app_api.move_confirm(h->>carla::text,gen_random_uuid(),jsonb_build_array(jsonb_build_object('expense',r->'id','version',1)),casa,'{}');
  r:=jsonb_build_object('id',moved#>'{expenses,0}');
  if pg_temp.seen(h->>carla::text,casa,r) ? 'bank' or not pg_temp.seen(h->>ana::text,casa,r) ? 'bank' then raise exception 'moving opened the bank data'; end if;

  -- What each account knows is its own.
  r:=app_api.expense_hints(h->>ana::text);
  if not r @> '[{"place":"La Caleta","concept":"IZI*LACALETA 0012","recipient":"Rosa M.","name":null}]' then raise exception 'nothing learned %',r; end if;
  if app_api.expense_hints(h->>carla::text)<>'[]' or jsonb_array_length(app_api.expense_hints(h->>bruno::text))<>1 then raise exception 'learned from others'; end if;
  perform pg_temp.raises('28000',format('select app_api.expense_hints(%L)',repeat('0',64)));

  -- The draft carries them, finds the same operation and forgets the bank data once saved.
  perform set_config('app.space_id',home::text,true);
  a:=pg_temp.member(home,ana);
  base:=jsonb_build_object('id',row_id,'payerId',a,'description','Yape a Rosa M.','spentOn','2026-12-20','currency','PEN','amountMinor','700','splits',jsonb_build_array(jsonb_build_object('participantId',a,'amountMinor','700')),
    'selected',true,'reviewed',true,'keepBoth',false,'evidence','Preparado en el chat','sourceRow',1,'warnings','[]'::jsonb,'duplicateExpenseIds','[]'::jsonb,'place','Bodega','nameAuto',true,'bank',bank);
  job:=app_api.mutate_import(h->>ana::text,gen_random_uuid(),jsonb_build_object('operation','create','sourceType','manual','rows',jsonb_build_array(base)))->'job';
  if job#>'{rows,0,bank}' is distinct from bank then raise exception 'draft lost the data %',job; end if;
  job:=app_api.mutate_import(h->>ana::text,gen_random_uuid(),jsonb_build_object('operation','confirm','id',job->'id','expectedVersion',job->'version'))->'job';
  if job#>>'{results,0,status}'<>'persisted' or job#>'{rows,0}' ? 'bank' then raise exception 'wrong saved draft %',job; end if;
  if not exists(select 1 from app_private.expenses x where x.id=(job#>>'{results,0,expenseId}')::uuid and x.bank->>'operation'='0012345' and x.place='Bodega' and x.name_auto) then raise exception 'saved without the data'; end if;
  r:=app_api.mutate_import(h->>ana::text,gen_random_uuid(),jsonb_build_object('operation','create','sourceType','manual','rows',jsonb_build_array(base||'{"spentOn":"2026-12-21"}')))->'job';
  if r#>'{rows,0,duplicateExpenseIds}' is distinct from jsonb_build_array(job#>'{results,0,expenseId}') then raise exception 'same operation not noticed %',r; end if;
  r:=app_api.mutate_import(h->>ana::text,gen_random_uuid(),jsonb_build_object('operation','create','sourceType','manual','rows',jsonb_build_array(base||'{"spentOn":"2026-12-21","bank":{"operation":"9"}}')))->'job';
  if r#>'{rows,0,duplicateExpenseIds}'<>'[]' then raise exception 'other operation taken for the same'; end if;
  foreach wrong in array array['{"place":""}','{"nameAuto":1}','{"bank":{"time":"x"}}']::jsonb[] loop
    perform pg_temp.raises('22023',format('select app_api.mutate_import(%L,gen_random_uuid(),%L)',h->>ana::text,jsonb_build_object('operation','create','sourceType','manual','rows',jsonb_build_array(base||wrong))));
  end loop;
  perform set_config('app.space_id','',true);
  -- An admin of the space reads the draft of another without its bank data.
  perform set_config('app.space_id',viaje::text,true);
  b:=pg_temp.member(viaje,bruno);
  job:=app_api.mutate_import(h->>bruno::text,gen_random_uuid(),jsonb_build_object('operation','create','sourceType','manual','rows',jsonb_build_array(base||jsonb_build_object('payerId',b,'splits',jsonb_build_array(jsonb_build_object('participantId',b,'amountMinor','700'))))))->'job';
  if app_api.list_imports(h->>carla::text,(job->>'id')::uuid)#>'{job,rows,0}' ? 'bank' or not app_api.list_imports(h->>bruno::text,(job->>'id')::uuid)#>'{job,rows,0}' ? 'bank' then raise exception 'draft leaked'; end if;
end $$;
do $$ begin
  if has_function_privilege('cusco_bff','app_private.bank_note(uuid,uuid)','execute') or not has_function_privilege('cusco_bff','app_api.expense_hints(text)','execute') then raise exception 'wrong permissions'; end if;
end $$;
rollback;
