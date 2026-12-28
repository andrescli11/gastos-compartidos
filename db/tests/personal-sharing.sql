-- ADR044: expenses of Personal shared with contacts. Run in the disposable database.
begin;
do $$
declare
  ana uuid:=gen_random_uuid(); hugo uuid:=gen_random_uuid(); zoe uuid:=gen_random_uuid(); eva uuid:=gen_random_uuid(); person uuid;
  h jsonb:='{}'; board jsonb; r jsonb; again jsonb; cmd jsonb; key uuid:=gen_random_uuid(); me jsonb:='{}'; luis uuid; unnamed uuid; taxi jsonb; spot uuid; second uuid; home uuid; old text:=repeat('1a',32);
begin
  -- What the fixture saved before the migration.
  perform set_config('app.space_id',(select id::text from app_private.trip where owner_account_id='0a000000-0000-4000-8000-000000000001' and space_kind='personal'),true);
  r:=app_api.list_expenses(old);
  if jsonb_array_length(r)<>2 or r->0->>'description'<>'Cena antigua' or r->1->>'description'<>'Taxi antiguo corregido' or r->1->'items'->0->'participantIds'->>0<>app_api.session_context(old)->>'participantId'
    or not exists(select 1 from app_private.accounts where id=(r->0->>'payerId')::uuid and display_name='Luis Antiguo') then raise exception 'one-off expenses did not move %',r; end if;
  board:=app_api.space_dashboard(old,'2026-12-01');
  if (select count(*) from jsonb_array_elements(board->'spaces') s where (s->>'loose')::boolean)<>2 or jsonb_array_length(board->'expenses')<>2
    or (select jsonb_object_agg(b->>'name',(b->>'PEN')||' '||(b->>'USD')||' '||(b->>'spaceName')) from jsonb_array_elements(board->'balances') b)
      <>'{"Luis Antiguo":"300 -200 Personal","Persona 2":"300 0 Taxi antiguo corregido"}'
    or (select count(*) from app_private.expense_revisions v join app_private.expenses e on e.id=v.expense_id join app_private.access_links l on l.id=v.actor_link_id where l.trip_id=e.trip_id and e.description like '%antigu%')<>3
    then raise exception 'wrong balances after moving %',board; end if;

  foreach person in array array[ana,hugo,zoe,eva] loop
    h:=h||jsonb_build_object(person,md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text));
    insert into app_private.accounts(id,display_name) values(person,case person when ana then 'Ana P' when hugo then 'Hugo P' when zoe then 'Zoé P' else 'Eva P' end);
    perform app_private.make_personal_space(person);
    update app_private.accounts set login_link_id=(select link_id from app_private.space_members where account_id=person) where id=person;
    insert into app_private.sessions(trip_id,link_id,token_hash,link_version,expires_at)
      select l.trip_id,l.id,h->>person::text,l.version,clock_timestamp()+interval '1 hour'
      from app_private.space_members m join app_private.access_links l on l.id=m.link_id where m.account_id=person;
    me:=me||jsonb_build_object(person,(select l.participant_id from app_private.accounts a join app_private.access_links l on l.id=a.login_link_id where a.id=person));
  end loop;
  insert into app_private.contacts(owner_id,person_id,name) values(ana,hugo,'Huguito'),(ana,zoe,'Zoé P'),(hugo,ana,'Ana P'),(zoe,ana,'Repetida'),(zoe,eva,'Repetida');

  -- People by name: a user, somebody new, unnamed ones. A retry adds nobody.
  r:=app_api.personal_people(h->>ana::text,array['huguito','Luis P'],2);
  if r is distinct from app_api.personal_people(h->>ana::text,array['Huguito',' luis p '],2) or jsonb_array_length(r->'people')<>4 or r->'people'->>0<>hugo::text
    then raise exception 'a retry duplicated people %',r; end if;
  luis:=(r->'people'->>1)::uuid; unnamed:=(r->'people'->>2)::uuid;
  if app_api.personal_people(h->>zoe::text,array['repetida'],0)<>'{"ambiguous":"repetida"}' then raise exception 'an ambiguous name was guessed'; end if;
  begin perform app_api.personal_people(h->>ana::text,array[' '],0); raise exception 'blank name accepted'; exception when invalid_parameter_value then null; end;
  begin perform app_api.personal_people(h->>ana::text,'{}',50); raise exception 'too many accepted'; exception when invalid_parameter_value then null; end;
  begin perform app_api.personal_people(repeat('0',64),array['Luis P'],0); raise exception 'anonymous accepted'; exception when invalid_authorization_specification then null; end;

  home:=(select id from app_private.trip where owner_account_id=ana and space_kind='personal');
  perform set_config('app.space_id',home::text,true);
  r:=app_api.session_context(h->>ana::text);
  if not r->'participants' @> jsonb_build_array(jsonb_build_object('id',hugo,'displayName','Huguito'),jsonb_build_object('id',luis,'managed',true),jsonb_build_object('id',unnamed,'managed',true))
    or r->'participants' @> jsonb_build_array(jsonb_build_object('id',hugo,'managed',true)) or r->'participants' @> jsonb_build_array(jsonb_build_object('id',eva))
    then raise exception 'wrong people of Personal %',r; end if;

  -- Only mine: it stays in Personal and nobody else is involved.
  perform app_api.mutate_expense(h->>ana::text,gen_random_uuid(),jsonb_build_object('operation','create','payerId',me->>ana::text,'description','Libro secreto','spentOn','2026-12-26','currency','PEN','amountMinor','700',
    'splits',jsonb_build_array(jsonb_build_object('participantId',me->>ana::text,'amountMinor','700'))));
  cmd:=jsonb_build_object('operation','create','payerId',me->>ana::text,'description','Taxi','spentOn','2026-12-26','currency','PEN','amountMinor','1000',
    'splits',jsonb_build_array(jsonb_build_object('participantId',me->>ana::text,'amountMinor','400'),jsonb_build_object('participantId',hugo,'amountMinor','300'),jsonb_build_object('participantId',luis,'amountMinor','200'),jsonb_build_object('participantId',unnamed,'amountMinor','100')),
    'items',jsonb_build_array(jsonb_build_object('name','Ida','amountMinor','1000','participantIds',jsonb_build_array(me->>ana::text,hugo,luis,unnamed))));
  taxi:=app_api.mutate_expense(h->>ana::text,key,cmd);
  if taxi is distinct from app_api.mutate_expense(h->>ana::text,key,cmd) or (select count(*) from app_private.trip where owner_account_id=ana and loose)<>1
    or taxi->>'payerId'<>me->>ana::text or not taxi->'items'->0->'participantIds' ? hugo::text or current_setting('app.space_id')<>home::text
    then raise exception 'wrong shared expense %',taxi; end if;
  select trip_id into spot from app_private.expenses where id=(taxi->>'id')::uuid;
  if spot=home then raise exception 'the shared expense stayed in Personal'; end if;
  -- The same expense again is noticed.
  if not app_private.import_duplicates(home,'{"amountMinor":"1000","currency":"PEN","spentOn":"2026-12-26"}') ? (taxi->>'id') then raise exception 'duplicate not noticed'; end if;
  -- A later «Persona 2» is somebody else.
  r:=app_api.personal_people(h->>ana::text,'{}',1);
  if r->'people'->>0=unnamed::text or (select display_name from app_private.accounts where id=(r->'people'->>0)::uuid)<>'Persona 2' then raise exception 'an unnamed person was reused'; end if;
  r:=app_api.mutate_expense(h->>ana::text,gen_random_uuid(),jsonb_build_object('operation','create','payerId',me->>ana::text,'description','Cena privada','spentOn','2026-12-27','currency','PEN','amountMinor','50',
    'splits',jsonb_build_array(jsonb_build_object('participantId',zoe,'amountMinor','20'),jsonb_build_object('participantId',unnamed,'amountMinor','30'))));
  if r->'splits' @> jsonb_build_array(jsonb_build_object('participantId',unnamed)) then raise exception 'two unnamed people were mixed'; end if;
  second:=(select trip_id from app_private.expenses where id=(r->>'id')::uuid);

  -- Hugo: that expense, and nothing else of Ana.
  perform set_config('app.space_id',(select id::text from app_private.trip where owner_account_id=hugo and space_kind='personal'),true);
  r:=app_api.list_expenses(h->>hugo::text);
  if jsonb_array_length(r)<>1 or r->0->>'payerId'<>ana::text or not r->0->'splits' @> jsonb_build_array(jsonb_build_object('participantId',me->>hugo::text,'amountMinor','300')) then raise exception 'wrong list for the other person %',r; end if;
  r:=app_api.session_context(h->>hugo::text);
  if not r->'participants' @> jsonb_build_array(jsonb_build_object('id',luis,'displayName','Luis P')) or r->'participants' @> jsonb_build_array(jsonb_build_object('id',luis,'managed',true))
    or r->'participants' @> jsonb_build_array(jsonb_build_object('id',zoe)) then raise exception 'wrong people for the other person %',r; end if;
  board:=app_api.space_dashboard(h->>hugo::text,'2026-12-01');
  if board::text like '%secreto%' or board::text like '%privada%' or board->'expenses'->0->>'shareMinor'<>'300' or board->'expenses'->0->>'spaceId'<>current_setting('app.space_id')
    or board->'balances'->0->>'PEN'<>'-300' or board->'balances'->0->>'spaceName'<>'Personal' or jsonb_array_length(board->'balances')<>1 then raise exception 'wrong home for the other person %',board; end if;
  -- The detail of the month has the same expenses and shares as the home.
  r:=app_api.month_expenses(h->>hugo::text,'2026-12-01');
  if jsonb_array_length(r)<>1 or r->0->>'spaceId'<>current_setting('app.space_id') or (r->0->>'canEdit')::boolean or r->0->'names'->>(r->0->>'payerId')<>'Ana P'
    or not r->0->'splits' @> jsonb_build_array(jsonb_build_object('participantId',r->0->'me','amountMinor','300')) or jsonb_array_length(app_api.month_expenses(h->>hugo::text,'2026-11-01'))<>0 then raise exception 'wrong month for the other person %',r; end if;
  r:=app_api.month_expenses(h->>ana::text,'2026-12-01');
  if jsonb_array_length(r)<>2 or r->0->>'canEdit'<>'true' then raise exception 'wrong month %',r; end if;
  -- Only whoever paid changes it, and he adds nobody.
  begin perform app_api.mutate_expense(h->>hugo::text,gen_random_uuid(),jsonb_build_object('operation','void','id',taxi->'id','expectedVersion',1)); raise exception 'voided by somebody else'; exception when insufficient_privilege then null; end;
  begin perform app_api.mutate_expense(h->>hugo::text,gen_random_uuid(),(cmd-'operation')||jsonb_build_object('operation','update','id',taxi->'id','expectedVersion',1)); raise exception 'edited by somebody else'; exception when insufficient_privilege or invalid_parameter_value then null; end;
  begin perform app_api.mutate_expense(h->>hugo::text,gen_random_uuid(),jsonb_build_object('operation','create','payerId',me->>hugo::text,'description','x','spentOn','2026-12-26','currency','PEN','amountMinor','1','splits',jsonb_build_array(jsonb_build_object('participantId',eva,'amountMinor','1')))); raise exception 'a stranger was charged'; exception when insufficient_privilege then null; end;
  -- Nor can he say that somebody with a login paid.
  begin perform app_api.mutate_expense(h->>hugo::text,gen_random_uuid(),jsonb_build_object('operation','create','payerId',ana,'description','x','spentOn','2026-12-26','currency','PEN','amountMinor','1','splits',jsonb_build_array(jsonb_build_object('participantId',me->>hugo::text,'amountMinor','1')))); raise exception 'paid by somebody else'; exception when insufficient_privilege then null; end;
  foreach person in array array[home,second] loop
    perform set_config('app.space_id',person::text,true);
    begin perform app_api.list_expenses(h->>hugo::text); raise exception 'opened a private ledger'; exception when insufficient_privilege then null; end;
  end loop;
  -- That ledger never holds another expense.
  perform set_config('app.space_id',spot::text,true);
  begin perform app_api.mutate_expense(h->>hugo::text,gen_random_uuid(),jsonb_build_object('operation','create','payerId',app_api.session_context(h->>hugo::text)->>'participantId','description','x','spentOn','2026-12-26','currency','PEN','amountMinor','1',
    'splits',jsonb_build_array(jsonb_build_object('participantId',app_api.session_context(h->>hugo::text)->>'participantId','amountMinor','1')))); raise exception 'second expense accepted'; exception when insufficient_privilege then null; end;
  if (app_api.payment_context(h->>hugo::text)->'actor'->>'role')<>'participant' then raise exception 'cannot see the payments'; end if;

  -- The breakdown says which expenses make each amount.
  r:=app_api.cross_space_review(h->>hugo::text,ana,'PEN');
  if r->'spaces'<>'[{"id":"personal","name":"Personal","amountMinor":"-300","expenses":[{"description":"Taxi","spentOn":"2026-12-26","amountMinor":"-300"}]}]' then raise exception 'wrong breakdown %',r; end if;
  begin perform app_api.cross_space_confirm(h->>hugo::text,ana,'PEN',gen_random_uuid(),r); raise exception 'the debtor confirmed'; exception when insufficient_privilege then null; end;

  -- Taking Hugo out hides it from him; adding Zoé shows it to her.
  perform set_config('app.space_id',home::text,true);
  cmd:=(cmd-'operation'-'items')||jsonb_build_object('operation','update','id',taxi->'id','expectedVersion',1,'splits',jsonb_build_array(jsonb_build_object('participantId',me->>ana::text,'amountMinor','500'),jsonb_build_object('participantId',zoe,'amountMinor','500')));
  taxi:=app_api.mutate_expense(h->>ana::text,gen_random_uuid(),cmd);
  if not taxi->'splits' @> jsonb_build_array(jsonb_build_object('participantId',zoe,'amountMinor','500')) then raise exception 'wrong edition %',taxi; end if;
  if app_private.space_open(spot,hugo) or not app_private.space_open(spot,zoe) or jsonb_array_length(app_api.space_dashboard(h->>hugo::text,'2026-12-01')->'spaces')<>1 then raise exception 'wrong visibility after editing'; end if;
  -- Two expenses with the same person are one amount with both lines.
  r:=app_api.cross_space_review(h->>ana::text,zoe,'PEN');
  if jsonb_array_length(r->'spaces')<>1 or r->'spaces'->0->>'amountMinor'<>'520' or jsonb_array_length(r->'spaces'->0->'expenses')<>2 then raise exception 'wrong joint breakdown %',r; end if;
  select b into again from jsonb_array_elements(app_api.space_dashboard(h->>ana::text,'2026-12-01')->'balances') b where b->>'id'=zoe::text;
  if again->>'PEN'<>'520' or again->>'spaceCount'<>'1' then raise exception 'wrong joint balance %',again; end if;
  perform app_api.cross_space_confirm(h->>ana::text,zoe,'PEN',gen_random_uuid(),r);
  if exists(select 1 from jsonb_array_elements(app_api.space_dashboard(h->>zoe::text,'2026-12-01')->'balances')) then raise exception 'receipt did not settle'; end if;
  -- Whoever paid something there keeps seeing it.
  perform app_api.mutate_expense(h->>ana::text,gen_random_uuid(),jsonb_build_object('operation','void','id',taxi->'id','expectedVersion',2));
  if not app_private.space_open(spot,zoe) or app_private.space_open(spot,hugo) or taxi->>'ledgerId'<>spot::text then raise exception 'wrong visibility after voiding'; end if;

  -- The entry window saves through a draft: two at once, each in its own ledger.
  r:=app_api.mutate_import(h->>ana::text,gen_random_uuid(),jsonb_build_object('operation','create','sourceType','manual','rows',(select jsonb_agg(jsonb_build_object('id',gen_random_uuid(),'sourceRow',n,'sourceSheet','','evidence','','selected',true,'reviewed',true,'keepBoth',false,'warnings','[]'::jsonb,'duplicateExpenseIds','[]'::jsonb,
    'payerId',me->>ana::text,'description','Lote '||n,'spentOn','2026-11-0'||n,'currency','PEN','amountMinor','300','splits',jsonb_build_array(jsonb_build_object('participantId',me->>ana::text,'amountMinor','100'),jsonb_build_object('participantId',hugo,'amountMinor','200')))) from generate_series(1,2) n)));
  r:=app_api.mutate_import(h->>ana::text,gen_random_uuid(),jsonb_build_object('operation','confirm','id',r->'job'->'id','expectedVersion',r->'job'->'version'));
  if r->'job'->>'state'<>'persisted' or (select count(distinct trip_id) from app_private.expenses where description like 'Lote %' and trip_id<>home)<>2 then raise exception 'wrong batch %',r; end if;
  if jsonb_array_length(app_api.list_imports(h->>ana::text,(r->'job'->>'id')::uuid)->'job'->'results')<>2 then raise exception 'draft lost'; end if;

  -- Whoever registers later sees what they took part in.
  r:=app_api.mutate_expense(h->>ana::text,gen_random_uuid(),jsonb_build_object('operation','create','payerId',luis,'description','Pan','spentOn','2026-12-28','currency','PEN','amountMinor','80','splits',jsonb_build_array(jsonb_build_object('participantId',me->>ana::text,'amountMinor','80'))));
  perform app_private.make_personal_space(luis);
  update app_private.accounts set login_link_id=(select m.link_id from app_private.space_members m join app_private.trip t on t.id=m.trip_id where m.account_id=luis and t.space_kind='personal') where id=luis;
  insert into app_private.sessions(trip_id,link_id,token_hash,link_version,expires_at) select l.trip_id,l.id,repeat('a',64),l.version,clock_timestamp()+interval '1 hour' from app_private.accounts a join app_private.access_links l on l.id=a.login_link_id where a.id=luis;
  perform set_config('app.space_id',(select id::text from app_private.trip where owner_account_id=luis and space_kind='personal'),true);
  if app_api.list_expenses(repeat('a',64))->0->>'description'<>'Pan' or jsonb_array_length(app_api.list_expenses(repeat('a',64)))<>1 or app_api.space_dashboard(repeat('a',64),'2026-12-01')->'balances'->0->>'PEN'<>'80' then raise exception 'wrong Personal after registering'; end if;
end $$;
rollback;
