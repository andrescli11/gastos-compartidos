-- ADR046: paying another person's part. Run in the disposable database.
begin;
do $$
declare
  v text:='scrypt1$'||repeat('a',22)||'$'||repeat('b',86); person uuid; h jsonb:='{}'; me jsonb:='{}'; r jsonb; again jsonb; board jsonb; parts jsonb;
  ana uuid:=gen_random_uuid(); bruno uuid:=gen_random_uuid(); carla uuid:=gen_random_uuid(); dina uuid:=gen_random_uuid(); eva uuid:=gen_random_uuid();
  space uuid; cena uuid; taxi uuid; own uuid; key uuid:=gen_random_uuid(); n bigint; loose_expense uuid;
begin
  foreach person in array array[ana,bruno,carla,dina,eva] loop
    h:=h||jsonb_build_object(person,md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text));
    insert into app_private.accounts(id,display_name) values(person,case person when ana then 'Ana T' when bruno then 'Bruno T' when carla then 'Carla T' when dina then 'Dina T' else 'Eva T' end);
    perform app_private.make_personal_space(person,person);
    update app_private.accounts set login_link_id=person where id=person;
    insert into app_private.pin_credentials(link_id,verifier) values(person,v);
    perform app_private.open_session(person,h->>person::text);
  end loop;
  insert into app_private.contacts(owner_id,person_id,name) values(ana,bruno,'Bruno T'),(ana,carla,'Carla T'),(ana,dina,'Dina T'),(bruno,ana,'Ana T'),(bruno,carla,'Carla T');
  space:=(app_api.space_create_with(h->>ana::text,gen_random_uuid(),'Viaje',array[bruno,carla,dina],'pair')->>'id')::uuid;
  select jsonb_object_agg(m.account_id,l.participant_id) into me from app_private.space_members m join app_private.access_links l on l.id=m.link_id where m.trip_id=space;
  perform set_config('app.space_id',space::text,true);
  perform app_api.mutate_expense(h->>ana::text,gen_random_uuid(),jsonb_build_object('operation','create','payerId',me->>ana::text,'description','Hotel','spentOn','2026-12-10','currency','PEN','amountMinor','60000',
    'splits',jsonb_build_array(jsonb_build_object('participantId',me->>ana::text,'amountMinor','20000'),jsonb_build_object('participantId',me->>bruno::text,'amountMinor','20000'),jsonb_build_object('participantId',me->>carla::text,'amountMinor','20000'))));
  cena:=(app_api.mutate_expense(h->>bruno::text,gen_random_uuid(),jsonb_build_object('operation','create','payerId',me->>bruno::text,'description','Cena','spentOn','2026-12-11','currency','PEN','amountMinor','50000',
    'splits',jsonb_build_array(jsonb_build_object('participantId',me->>ana::text,'amountMinor','15000'),jsonb_build_object('participantId',me->>bruno::text,'amountMinor','5000'),jsonb_build_object('participantId',me->>carla::text,'amountMinor','17690'),jsonb_build_object('participantId',me->>dina::text,'amountMinor','12310'))))->>'id')::uuid;
  perform set_config('app.space_id','',true);

  -- What can be paid for others, and the exact effect before accepting it.
  r:=app_api.cover_options(h->>ana::text,bruno,'PEN');
  if jsonb_array_length(r)<>2 or not r @> jsonb_build_array(jsonb_build_object('expense',cena,'version',1,'person',me->>carla::text,'name','Carla T','amountMinor','17690')) then raise exception 'wrong options %',r; end if;
  if app_api.cover_options(h->>ana::text,bruno,'USD')<>'[]' or app_api.cover_options(h->>ana::text,eva,'PEN')<>'[]' then raise exception 'unrelated options'; end if;
  parts:=jsonb_build_array(jsonb_build_object('expense',cena,'person',me->>carla::text,'version',1));
  r:=app_api.cover_preview(h->>ana::text,parts,false,false);
  if r->>'amountMinor'<>'17690' or not r->'people' @> jsonb_build_array(jsonb_build_object('name','Bruno T','beforeMinor','5000','afterMinor','-12690'),jsonb_build_object('name','Carla T','beforeMinor','20000','afterMinor','37690')) then raise exception 'wrong preview %',r; end if;
  if (select version from app_private.expenses where id=cena)<>1 or exists(select 1 from app_private.expense_covers where trip_id=space) or app_api.cross_space_review(h->>ana::text,bruno,'PEN')->>'netMinor'<>'5000' then raise exception 'the preview changed something'; end if;
  r:=app_api.cover_preview(h->>ana::text,parts,true,false);
  if not r->'people' @> jsonb_build_array(jsonb_build_object('name','Bruno T','afterMinor','-12690'),jsonb_build_object('name','Carla T','beforeMinor','20000','afterMinor','20000')) then raise exception 'wrong invitation preview %',r; end if;

  -- Nobody decides for others, nor for a stale, foreign or meaningless part.
  begin perform app_api.cover_preview(h->>eva::text,parts,false,false); raise exception 'a stranger saw it'; exception when insufficient_privilege then null; end;
  begin perform app_api.cover_preview(repeat('0',64),parts,false,false); raise exception 'anonymous accepted'; exception when invalid_authorization_specification then null; end;
  begin perform app_api.cover_preview(h->>bruno::text,parts,false,false); raise exception 'the payer paid himself'; exception when invalid_parameter_value then null; end;
  begin perform app_api.cover_preview(h->>carla::text,parts,false,false); raise exception 'paid for herself'; exception when invalid_parameter_value then null; end;
  begin perform app_api.cover_preview(h->>ana::text,parts||parts,false,false); raise exception 'the same part twice'; exception when invalid_parameter_value then null; end;
  begin perform app_api.cover_preview(h->>ana::text,'[]',false,false); raise exception 'nothing accepted'; exception when invalid_parameter_value then null; end;
  begin perform app_api.cover_preview(h->>ana::text,jsonb_build_array(jsonb_build_object('expense',cena,'person',me->>carla::text,'version',2)),false,false); raise exception 'stale version'; exception when serialization_failure then null; end;
  begin perform app_api.cover_preview(h->>ana::text,parts,null,false); raise exception 'no choice'; exception when invalid_parameter_value then null; end;

  -- Lent: once, even if the request is repeated.
  r:=app_api.cover_confirm(h->>ana::text,key,parts,false,false);
  if r is distinct from app_api.cover_confirm(h->>ana::text,key,parts,false,false) or r->>'amountMinor'<>'17690' or r ? 'people' then raise exception 'wrong result %',r; end if;
  begin perform app_api.cover_confirm(h->>ana::text,key,parts,true,false); raise exception 'the key was reused'; exception when unique_violation then null; end;
  if (select count(*) from app_private.audit_events where entity_id=cena and action='expense.cover')<>1 or (select count(*) from app_private.expense_revisions where expense_id=cena)<>2 then raise exception 'not recorded once'; end if;
  r:=app_api.cross_space_review(h->>ana::text,bruno,'PEN');
  if r->>'netMinor'<>'-12690' or not r#>'{spaces,0,expenses}' @> '[{"description":"Cena","amountMinor":"-15000","own":true},{"description":"Cena","amountMinor":"-17690","partOf":"Carla T"},{"description":"Hotel","amountMinor":"20000"}]' or jsonb_array_length(r#>'{spaces,0,expenses}')<>3 then raise exception 'wrong lines with the payer %',r; end if;
  r:=app_api.cross_space_review(h->>ana::text,carla,'PEN');
  if r->>'netMinor'<>'37690' or not r#>'{spaces,0,expenses}' @> '[{"description":"Cena","amountMinor":"17690","own":true,"paidTo":"Bruno T"}]' then raise exception 'wrong lines with the covered person %',r; end if;
  if app_api.cross_space_review(h->>carla::text,bruno,'PEN')->>'netMinor'<>'0' or app_api.cross_space_review(h->>dina::text,bruno,'PEN')->>'netMinor'<>'-12310' then raise exception 'wrong balances of the others'; end if;
  perform set_config('app.space_id',space::text,true);
  r:=(select x from jsonb_array_elements(app_api.list_expenses(h->>dina::text)) x where x->>'id'=cena::text);
  if r->'covers'<>jsonb_build_array(jsonb_build_object('participantId',me->>carla::text,'byId',me->>ana::text,'gift',false)) or r->'settled'<>'[]' then raise exception 'the others do not see it %',r; end if;
  perform set_config('app.space_id','',true);
  -- One step only, and one person per part.
  begin perform app_api.cover_confirm(h->>dina::text,gen_random_uuid(),jsonb_build_array(jsonb_build_object('expense',cena,'person',me->>ana::text,'version',2)),false,false); raise exception 'a chain'; exception when invalid_parameter_value then null; end;
  begin perform app_api.cover_confirm(h->>carla::text,gen_random_uuid(),jsonb_build_array(jsonb_build_object('expense',cena,'person',me->>dina::text,'version',2)),false,false); raise exception 'a chain'; exception when invalid_parameter_value then null; end;
  begin perform app_api.cover_confirm(h->>dina::text,gen_random_uuid(),jsonb_build_array(jsonb_build_object('expense',cena,'person',me->>carla::text,'version',2)),false,false); raise exception 'paid twice'; exception when invalid_parameter_value then null; end;
  if app_api.cover_options(h->>ana::text,bruno,'PEN') @> jsonb_build_array(jsonb_build_object('person',me->>carla::text)) or app_api.cover_options(h->>carla::text,bruno,'PEN')<>'[]' then raise exception 'offered what is not possible'; end if;

  -- The payer corrects the expense: it follows the new part.
  perform set_config('app.space_id',space::text,true);
  perform app_api.mutate_expense(h->>bruno::text,gen_random_uuid(),jsonb_build_object('operation','update','id',cena,'expectedVersion',2,'payerId',me->>bruno::text,'description','Cena','spentOn','2026-12-11','currency','PEN','amountMinor','50000',
    'splits',jsonb_build_array(jsonb_build_object('participantId',me->>ana::text,'amountMinor','15000'),jsonb_build_object('participantId',me->>bruno::text,'amountMinor','5000'),jsonb_build_object('participantId',me->>carla::text,'amountMinor','18000'),jsonb_build_object('participantId',me->>dina::text,'amountMinor','12000'))));
  perform set_config('app.space_id','',true);
  if app_api.cross_space_review(h->>ana::text,carla,'PEN')->>'netMinor'<>'38000' then raise exception 'the correction was not followed'; end if;
  parts:=jsonb_build_array(jsonb_build_object('expense',cena,'person',me->>carla::text,'version',3));
  -- Only whoever pays undoes it, and everything returns.
  begin perform app_api.cover_confirm(h->>carla::text,gen_random_uuid(),parts,null,true); raise exception 'undone by another'; exception when insufficient_privilege then null; end;
  r:=app_api.cover_preview(h->>ana::text,parts,null,true);
  if not r->'people' @> jsonb_build_array(jsonb_build_object('name','Bruno T','beforeMinor','-13000','afterMinor','5000'),jsonb_build_object('name','Carla T','beforeMinor','38000','afterMinor','20000')) then raise exception 'wrong undo preview %',r; end if;
  perform app_api.cover_confirm(h->>ana::text,gen_random_uuid(),parts,null,true);
  if app_api.cross_space_review(h->>ana::text,bruno,'PEN')->>'netMinor'<>'5000' or app_api.cross_space_review(h->>carla::text,bruno,'PEN')->>'netMinor'<>'-18000' then raise exception 'not undone'; end if;

  -- Invited: it becomes an expense of whoever invites.
  parts:=jsonb_build_array(jsonb_build_object('expense',cena,'person',me->>carla::text,'version',4),jsonb_build_object('expense',cena,'person',me->>dina::text,'version',4));
  if app_api.cover_confirm(h->>ana::text,gen_random_uuid(),parts,true,false)->>'amountMinor'<>'30000' then raise exception 'several at once'; end if;
  if app_private.expense_share(cena,(me->>ana::text)::uuid)<>45000 or app_private.expense_share(cena,(me->>carla::text)::uuid)<>0 then raise exception 'wrong spending'; end if;
  if app_api.cross_space_review(h->>ana::text,carla,'PEN')->>'netMinor'<>'20000' or app_api.cross_space_review(h->>ana::text,bruno,'PEN')->>'netMinor'<>'-25000' then raise exception 'wrong invitation'; end if;
  board:=app_api.space_dashboard(h->>ana::text,'2026-12-01');
  if not board->'expenses' @> jsonb_build_array(jsonb_build_object('id',cena,'shareMinor','45000'),jsonb_build_object('description','Hotel','shareMinor','20000')) then raise exception 'the month does not include the invitation %',board; end if;
  if not exists(select 1 from jsonb_array_elements(app_api.month_expenses(h->>ana::text,'2026-12-01')) x where x->>'id'=cena::text and jsonb_array_length(x->'covers')=2) then raise exception 'month detail'; end if;

  -- After settling with the payer it can no longer be undone.
  r:=app_api.cross_space_review(h->>ana::text,bruno,'PEN');
  perform app_api.cross_space_confirm(h->>bruno::text,ana,'PEN',gen_random_uuid(),app_api.cross_space_review(h->>bruno::text,ana,'PEN'));
  if app_api.cross_space_review(h->>ana::text,bruno,'PEN')->>'netMinor'<>'0' then raise exception 'not settled'; end if;
  begin perform app_api.cover_confirm(h->>ana::text,gen_random_uuid(),jsonb_build_array(jsonb_build_object('expense',cena,'person',me->>carla::text,'version',6)),null,true); raise exception 'undone after settling'; exception when object_not_in_prerequisite_state then null; end;
  perform set_config('app.space_id',space::text,true);
  r:=(select x from jsonb_array_elements(app_api.list_expenses(h->>ana::text)) x where x->>'id'=cena::text);
  if not r->'settled' @> jsonb_build_array(me->>carla::text,me->>dina::text) then raise exception 'settled parts not marked %',r; end if;
  -- A part paid directly cannot be taken over, and others of that expense can.
  taxi:=(app_api.mutate_expense(h->>bruno::text,gen_random_uuid(),jsonb_build_object('operation','create','payerId',me->>bruno::text,'description','Taxi','spentOn','2026-12-12','currency','PEN','amountMinor','3000',
    'splits',jsonb_build_array(jsonb_build_object('participantId',me->>carla::text,'amountMinor','1000'),jsonb_build_object('participantId',me->>dina::text,'amountMinor','2000'))))->>'id')::uuid;
  perform set_config('app.space_id','',true);
  r:=app_api.cross_space_review(h->>carla::text,bruno,'PEN');
  perform app_api.cross_space_confirm(h->>bruno::text,carla,'PEN',gen_random_uuid(),app_api.cross_space_review(h->>bruno::text,carla,'PEN'));
  begin perform app_api.cover_confirm(h->>ana::text,gen_random_uuid(),jsonb_build_array(jsonb_build_object('expense',taxi,'person',me->>carla::text,'version',1)),false,false); raise exception 'a paid part was taken'; exception when object_not_in_prerequisite_state then null; end;
  perform app_api.cover_confirm(h->>ana::text,gen_random_uuid(),jsonb_build_array(jsonb_build_object('expense',taxi,'person',me->>dina::text,'version',1)),false,false);
  if app_api.cross_space_review(h->>ana::text,bruno,'PEN')->>'netMinor'<>'-2000' or app_api.cross_space_review(h->>carla::text,bruno,'PEN')->>'netMinor'<>'0' then raise exception 'the paid part moved'; end if;
  -- The covered person pays whoever paid for them.
  r:=app_api.cross_space_review(h->>dina::text,ana,'PEN');
  if r->>'netMinor'<>'-2000' or not r#>'{spaces,0,expenses}' @> '[{"own":true,"paidTo":"Bruno T"}]' then raise exception 'wrong for the covered person %',r; end if;
  perform app_api.cross_space_confirm(h->>ana::text,dina,'PEN',gen_random_uuid(),app_api.cross_space_review(h->>ana::text,dina,'PEN'));
  begin perform app_api.cover_confirm(h->>ana::text,gen_random_uuid(),jsonb_build_array(jsonb_build_object('expense',taxi,'person',me->>dina::text,'version',2)),null,true); raise exception 'undone after being repaid'; exception when object_not_in_prerequisite_state then null; end;

  -- Their own part paid first: what remains is the part of the other person.
  perform set_config('app.space_id',space::text,true);
  own:=(app_api.mutate_expense(h->>bruno::text,gen_random_uuid(),jsonb_build_object('operation','create','payerId',me->>bruno::text,'description','Bus','spentOn','2026-12-14','currency','PEN','amountMinor','1500',
    'splits',jsonb_build_array(jsonb_build_object('participantId',me->>ana::text,'amountMinor','700'),jsonb_build_object('participantId',me->>carla::text,'amountMinor','800'))))->>'id')::uuid;
  perform set_config('app.space_id','',true);
  perform app_api.cross_space_confirm(h->>bruno::text,ana,'PEN',gen_random_uuid(),app_api.cross_space_review(h->>bruno::text,ana,'PEN'));
  perform app_api.cover_confirm(h->>ana::text,gen_random_uuid(),jsonb_build_array(jsonb_build_object('expense',own,'person',me->>carla::text,'version',1)),false,false);
  r:=app_api.cross_space_review(h->>ana::text,bruno,'PEN');
  if r->>'netMinor'<>'-800' or jsonb_array_length(r#>'{spaces,0,expenses}')<>1 or r#>>'{spaces,0,expenses,0,partOf}'<>'Carla T' then raise exception 'wrong remaining line %',r; end if;
  perform app_api.cover_confirm(h->>ana::text,gen_random_uuid(),jsonb_build_array(jsonb_build_object('expense',own,'person',me->>carla::text,'version',2)),null,true);

  -- Netted space: not offered there.
  perform app_api.space_balance_type(h->>ana::text,space,'group');
  begin perform app_api.cover_preview(h->>ana::text,jsonb_build_array(jsonb_build_object('expense',taxi,'person',me->>carla::text,'version',2)),false,false); raise exception 'offered in a netted space'; exception when invalid_parameter_value then null; end;

  -- Personal: people are known by account; whoever pays keeps seeing the expense.
  select id into own from app_private.trip where owner_account_id=bruno and space_kind='personal';
  perform set_config('app.space_id',own::text,true);
  r:=app_api.mutate_expense(h->>bruno::text,gen_random_uuid(),jsonb_build_object('operation','create','payerId',(select participant_id from app_private.access_links where id=bruno),'description','Museo','spentOn','2026-12-13','currency','USD','amountMinor','3000',
    'splits',jsonb_build_array(jsonb_build_object('participantId',(select participant_id from app_private.access_links where id=bruno),'amountMinor','1000'),jsonb_build_object('participantId',ana,'amountMinor','1000'),jsonb_build_object('participantId',carla,'amountMinor','1000'))));
  loose_expense:=(r->>'id')::uuid;
  perform set_config('app.space_id',(select id::text from app_private.trip where owner_account_id=ana and space_kind='personal'),true);
  r:=(select x from jsonb_array_elements(app_api.list_expenses(h->>ana::text)) x where x->>'id'=loose_expense::text);
  perform set_config('app.space_id','',true);
  if r->'settled'<>'[]' then raise exception 'Personal has no settled parts %',r; end if;
  perform app_api.cover_confirm(h->>ana::text,gen_random_uuid(),jsonb_build_array(jsonb_build_object('expense',loose_expense,'person',carla,'version',1)),false,false);
  perform set_config('app.space_id',(select id::text from app_private.trip where owner_account_id=ana and space_kind='personal'),true);
  r:=(select x from jsonb_array_elements(app_api.list_expenses(h->>ana::text)) x where x->>'id'=loose_expense::text);
  if r->'covers' is distinct from jsonb_build_array(jsonb_build_object('participantId',carla,'byId',(select participant_id from app_private.access_links where id=ana),'gift',false)) then raise exception 'Personal shows raw people %',r; end if;
  perform set_config('app.space_id','',true);
  if app_api.cross_space_review(h->>ana::text,bruno,'USD')->>'netMinor'<>'-2000' or app_api.cross_space_review(h->>carla::text,ana,'USD')->>'netMinor'<>'-1000' then raise exception 'wrong Personal balances'; end if;
  -- Dropping the coverer from the split keeps the cover and their access; dropping the covered person ends it.
  perform set_config('app.space_id',own::text,true);
  perform app_api.mutate_expense(h->>bruno::text,gen_random_uuid(),jsonb_build_object('operation','update','id',loose_expense,'expectedVersion',2,'payerId',(select participant_id from app_private.access_links where id=bruno),'description','Museo','spentOn','2026-12-13','currency','USD','amountMinor','3000',
    'splits',jsonb_build_array(jsonb_build_object('participantId',(select participant_id from app_private.access_links where id=bruno),'amountMinor','2000'),jsonb_build_object('participantId',carla,'amountMinor','1000'))));
  perform set_config('app.space_id','',true);
  if app_api.cross_space_review(h->>ana::text,bruno,'USD')->>'netMinor'<>'-1000' then raise exception 'the coverer lost the debt'; end if;
  perform set_config('app.space_id',own::text,true);
  perform app_api.mutate_expense(h->>bruno::text,gen_random_uuid(),jsonb_build_object('operation','update','id',loose_expense,'expectedVersion',3,'payerId',(select participant_id from app_private.access_links where id=bruno),'description','Museo','spentOn','2026-12-13','currency','USD','amountMinor','3000',
    'splits',jsonb_build_array(jsonb_build_object('participantId',(select participant_id from app_private.access_links where id=bruno),'amountMinor','2000'),jsonb_build_object('participantId',ana,'amountMinor','1000'))));
  perform set_config('app.space_id','',true);
  if exists(select 1 from app_private.expense_covers where expense_id=loose_expense) then raise exception 'a cover without a part'; end if;
end $$;
do $$ begin
  if has_table_privilege('cusco_bff','app_private.expense_covers','select') or has_function_privilege('cusco_bff','app_private.apply_covers(uuid,jsonb,boolean,boolean)','execute')
    or not has_function_privilege('cusco_bff','app_api.cover_confirm(text,uuid,jsonb,boolean,boolean)','execute') then raise exception 'wrong grants'; end if;
end $$;
rollback;
