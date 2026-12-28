-- Items saved with an expense (ADR039). Run in the disposable database.
begin;
do $$
declare
  owner uuid:=gen_random_uuid(); friend uuid:=gen_random_uuid(); person uuid; h jsonb:='{}';
  space uuid; me uuid; other uuid; guest uuid; expense jsonb; command jsonb; list jsonb; wrong jsonb; job jsonb; row_id uuid:=gen_random_uuid();
begin
  foreach person in array array[owner,friend] loop
    h:=h||jsonb_build_object(person,md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text));
    insert into app_private.accounts(id,display_name) values(person,'Persona '||left(person::text,4));
    perform app_private.make_personal_space(person);
    update app_private.accounts set login_link_id=(select link_id from app_private.space_members where account_id=person) where id=person;
    insert into app_private.sessions(trip_id,link_id,token_hash,link_version,expires_at)
      select l.trip_id,l.id,h->>person::text,l.version,clock_timestamp()+interval '1 hour'
      from app_private.space_members m join app_private.access_links l on l.id=m.link_id where m.account_id=person;
  end loop;
  space:=(app_api.space_create(h->>owner::text,gen_random_uuid(),'Cena')->>'id')::uuid;
  -- Only contacts, or people of a shared space, can be added.
  insert into app_private.contacts(owner_id,person_id,name) select a.id,b.id,b.display_name from app_private.accounts a cross join app_private.accounts b where a.id<>b.id on conflict do nothing;
  perform app_api.space_member_add(h->>owner::text,space,friend,null);
  perform app_api.space_member_add(h->>owner::text,space,gen_random_uuid(),'Inés');
  perform set_config('app.space_id',space::text,true);
  me:=(app_api.session_context(h->>owner::text)->>'participantId')::uuid;
  select id into guest from app_private.participants where trip_id=space and display_name='Inés';
  select id into other from app_private.participants where trip_id=space and id not in (me,guest);

  list:=jsonb_build_array(
    jsonb_build_object('name','Lomo','amountMinor','3000','participantIds',jsonb_build_array(me)),
    jsonb_build_object('name','Sopa','amountMinor','1000','participantIds',jsonb_build_array(other)),
    jsonb_build_object('name','Propina o servicio','amountMinor','400','participantIds','[]'::jsonb));
  command:=jsonb_build_object('operation','create','payerId',me,'description','Cena','spentOn','2026-12-26','currency','PEN','amountMinor','4400',
    'splits',jsonb_build_array(jsonb_build_object('participantId',me,'amountMinor','3300'),jsonb_build_object('participantId',other,'amountMinor','1100')));
  expense:=app_api.mutate_expense(h->>owner::text,gen_random_uuid(),command);
  if expense ? 'items' then raise exception 'items invented'; end if;
  expense:=app_api.mutate_expense(h->>owner::text,gen_random_uuid(),command||jsonb_build_object('items',list));
  if expense->'items' is distinct from list then raise exception 'items lost'; end if;
  -- Everyone who reads the expense reads its items; nobody else reads either.
  if (select count(*) from jsonb_array_elements(app_api.list_expenses(h->>friend::text)) e where e->'items'=list)<>1 then raise exception 'items not listed'; end if;
  if (select snapshot->'items' from app_private.expense_revisions where expense_id=(expense->>'id')::uuid) is distinct from list then raise exception 'items without history'; end if;

  foreach wrong in array array[
    '[]'::jsonb,'{}'::jsonb,'"x"'::jsonb,
    list-2,
    jsonb_set(list,'{0,amountMinor}','"3001"'),
    jsonb_set(list,'{0,amountMinor}','3000'),
    jsonb_set(list,'{0,name}','" "'),
    jsonb_set(list,'{0,other}','1'),
    jsonb_set(list,'{0,participantIds}',jsonb_build_array(guest)),
    jsonb_set(list,'{0,participantIds}',jsonb_build_array(me,me)),
    jsonb_set(list,'{0,participantIds}','[1]'),
    -- Somebody pays without having any item.
    jsonb_set(list,'{1,participantIds}',jsonb_build_array(me)),
    -- A discount belongs to everybody.
    jsonb_set(jsonb_set(list,'{0,amountMinor}','"-3000"'),'{1,amountMinor}','"7000"')] loop
    begin
      perform app_api.mutate_expense(h->>owner::text,gen_random_uuid(),command||jsonb_build_object('items',wrong));
      raise exception 'wrong items accepted: %',wrong;
    exception when invalid_parameter_value then null; end;
  end loop;
  begin
    perform app_api.mutate_expense(h->>friend::text,gen_random_uuid(),command||jsonb_build_object('operation','update','id',expense->'id','expectedVersion',1,'items',list));
    raise exception 'somebody else changed the items';
  exception when insufficient_privilege then null; end;

  -- Editing with the items keeps them; without them they are gone, never stale.
  expense:=app_api.mutate_expense(h->>owner::text,gen_random_uuid(),command||jsonb_build_object('operation','update','id',expense->'id','expectedVersion',1,'items',jsonb_set(list,'{0,name}','"Lomo fino"')));
  if expense->'items'->0->>'name'<>'Lomo fino' or (expense->>'version')::integer<>2 then raise exception 'items not corrected'; end if;
  expense:=app_api.mutate_expense(h->>owner::text,gen_random_uuid(),command||jsonb_build_object('operation','update','id',expense->'id','expectedVersion',2,'items',null));
  if expense ? 'items' then raise exception 'stale items'; end if;

  -- The reviewed draft carries them to the expense.
  job:=app_api.mutate_import(h->>owner::text,gen_random_uuid(),jsonb_build_object('operation','create','sourceType','manual','rows',jsonb_build_array(
    (command-'operation')||jsonb_build_object('id',row_id,'spentOn','2026-12-20','items',list,'selected',true,'reviewed',true,'keepBoth',false,'evidence','Preparado en el chat','sourceRow',1,'warnings','[]'::jsonb,'duplicateExpenseIds','[]'::jsonb))))->'job';
  if job->'rows'->0->'items' is distinct from list then raise exception 'draft lost the items %',job; end if;
  job:=app_api.mutate_import(h->>owner::text,gen_random_uuid(),jsonb_build_object('operation','confirm','id',job->'id','expectedVersion',job->'version'))->'job';
  if (select items from app_private.expenses where id=(job->'results'->0->>'expenseId')::uuid) is distinct from list then raise exception 'saved without items %',job; end if;
  begin
    perform app_api.mutate_import(h->>owner::text,gen_random_uuid(),jsonb_build_object('operation','create','sourceType','manual','rows',jsonb_build_array(
      (command-'operation')||jsonb_build_object('id',row_id,'items','x','selected',true,'reviewed',true,'keepBoth',false,'evidence','','sourceRow',1,'warnings','[]'::jsonb,'duplicateExpenseIds','[]'::jsonb))));
    raise exception 'wrong draft items accepted';
  exception when invalid_parameter_value then null; end;
  if has_function_privilege('cusco_bff','app_private.valid_items(jsonb,bigint,jsonb)','execute') then raise exception 'private function exposed'; end if;
end $$;
rollback;
