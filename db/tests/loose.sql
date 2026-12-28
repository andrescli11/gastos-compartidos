-- One-off expenses with people without access. Run in the disposable database.
begin;
do $$
declare
  owner uuid:=gen_random_uuid(); friend uuid:=gen_random_uuid(); person uuid; luis_account uuid;
  h jsonb:='{}'; first jsonb; again jsonb; space uuid; me uuid; luis uuid; marta uuid; board jsonb; review jsonb; target jsonb;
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

  first:=app_api.loose_people(h->>owner::text,'{}');
  space:=(first->>'space')::uuid;
  first:=app_api.loose_people(h->>owner::text,array[' Luis ','Marta','luis']);
  again:=app_api.loose_people(h->>owner::text,array['LUIS','Marta']);
  if first is distinct from again or jsonb_array_length(first->'people')<>2 or (first->>'space')::uuid<>space
    then raise exception 'a retry duplicated people'; end if;
  luis:=(first->'people'->>0)::uuid; marta:=(first->'people'->>1)::uuid;
  if (select count(*) from app_private.trip where owner_account_id=owner and loose)<>1
    or (select count(*) from app_private.participants where trip_id=space)<>3
    or (app_api.loose_people(h->>friend::text,array['Luis'])->>'space')::uuid=space
    then raise exception 'wrong loose ledger'; end if;
  begin
    perform app_api.loose_people(h->>owner::text,array['  ']);
    raise exception 'blank name accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform app_api.loose_people(repeat('0',64),array['Luis']);
    raise exception 'anonymous accepted';
  exception when invalid_authorization_specification then null; end;
  begin
  -- Only contacts, or people of a shared space, can be added.
  insert into app_private.contacts(owner_id,person_id,name) select a.id,b.id,b.display_name from app_private.accounts a cross join app_private.accounts b where a.id<>b.id on conflict do nothing;
    perform app_api.space_member_add(h->>owner::text,space,friend,null);
    raise exception 'a person with access joined';
  exception when insufficient_privilege then null; end;
  if exists(select 1 from jsonb_array_elements(app_api.space_people(h->>owner::text,space)) p
    where p->>'id'=friend::text) then raise exception 'people with access offered'; end if;

  perform set_config('app.space_id',space::text,true);
  me:=(app_api.session_context(h->>owner::text)->>'participantId')::uuid;
  perform app_api.mutate_expense(h->>owner::text,gen_random_uuid(),jsonb_build_object('operation','create','payerId',me,
    'description','Almuerzo','spentOn','2026-12-26','currency','PEN','amountMinor','9000','splits',jsonb_build_array(
      jsonb_build_object('participantId',me,'amountMinor','3000'),jsonb_build_object('participantId',luis,'amountMinor','4000'),
      jsonb_build_object('participantId',marta,'amountMinor','2000'))));
  begin
    perform app_api.session_context(h->>friend::text);
    raise exception 'stranger opened the ledger';
  exception when insufficient_privilege then null; end;
  board:=app_api.space_dashboard(h->>owner::text,'2026-12-01');
  if (select count(*) from jsonb_array_elements(board->'spaces') s where (s->>'loose')::boolean)<>1
    or board->'expenses'->0->>'shareMinor'<>'3000' or jsonb_array_length(board->'balances')<>2
    then raise exception 'wrong dashboard %',board; end if;
  select b into target from jsonb_array_elements(board->'balances') b where b->>'name'='Luis';
  if target->>'PEN'<>'4000' then raise exception 'wrong debt'; end if;
  luis_account:=(target->>'id')::uuid;
  review:=app_api.cross_space_review(h->>owner::text,luis_account,'PEN');
  perform app_api.cross_space_confirm(h->>owner::text,luis_account,'PEN',gen_random_uuid(),review);
  if exists(select 1 from jsonb_array_elements(app_api.space_dashboard(h->>owner::text,'2026-12-01')->'balances') b
    where b->>'name'='Luis') then raise exception 'receipt did not settle'; end if;

  -- Unnamed people: reused while they owe nothing, never while they do.
  first:=app_api.loose_unnamed(h->>owner::text,2);
  if first is distinct from app_api.loose_unnamed(h->>owner::text,2) or jsonb_array_length(first->'people')<>2
    or (select string_agg(display_name,',' order by display_name) from app_private.participants p
      where first->'people' ? p.id::text)<>'Persona 2,Persona 3' then raise exception 'wrong unnamed people %',first; end if;
  perform app_api.mutate_expense(h->>owner::text,gen_random_uuid(),jsonb_build_object('operation','create','payerId',me,
    'description','Cena','spentOn','2026-12-26','currency','PEN','amountMinor','200','splits',jsonb_build_array(
      jsonb_build_object('participantId',me,'amountMinor','100'),
      jsonb_build_object('participantId',first->'people'->>0,'amountMinor','100'))));
  again:=app_api.loose_unnamed(h->>owner::text,2);
  if again->'people'->>0<>first->'people'->>1 or first->'people' ? (again->'people'->>1)
    then raise exception 'somebody who owes was offered again'; end if;
  select b into target from jsonb_array_elements(app_api.space_dashboard(h->>owner::text,'2026-12-01')->'balances') b
    where b->>'name'='Persona 2';
  if target->>'spaceName' is distinct from 'Cena' then raise exception 'the balance does not say its expense'; end if;
  review:=app_api.cross_space_review(h->>owner::text,(target->>'id')::uuid,'PEN');
  perform app_api.cross_space_confirm(h->>owner::text,(target->>'id')::uuid,'PEN',gen_random_uuid(),review);
  if app_api.loose_unnamed(h->>owner::text,2) is distinct from first then raise exception 'a settled person was not reused'; end if;
  begin
    perform app_api.loose_unnamed(h->>owner::text,50);
    raise exception 'too many accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform app_api.loose_unnamed(repeat('0',64),1);
    raise exception 'anonymous accepted';
  exception when invalid_authorization_specification then null; end;

  -- If Marta receives access later, the owner's expenses stay private.
  perform app_private.make_personal_space((select account_id from app_private.space_members m join app_private.access_links l
    on l.id=m.link_id where l.participant_id=marta));
  select account_id into person from app_private.space_members m join app_private.access_links l on l.id=m.link_id where l.participant_id=marta;
  update app_private.accounts set login_link_id=(select m.link_id from app_private.space_members m join app_private.trip t on t.id=m.trip_id
    where m.account_id=person and t.space_kind='personal') where id=person;
  insert into app_private.sessions(trip_id,link_id,token_hash,link_version,expires_at)
    select l.trip_id,l.id,repeat('a',64),l.version,clock_timestamp()+interval '1 hour'
    from app_private.accounts a join app_private.access_links l on l.id=a.login_link_id where a.id=person;
  begin
    perform app_api.session_context(repeat('a',64));
    raise exception 'a guest with access opened the ledger';
  exception when insufficient_privilege then null; end;
  if jsonb_array_length(app_api.space_dashboard(repeat('a',64),'2026-12-01')->'spaces')<>1
    then raise exception 'a guest with access saw the ledger'; end if;
  begin
    perform app_api.space_image(repeat('a',64),space);
    raise exception 'a guest with access read the image';
  exception when insufficient_privilege then null; end;
end $$;
rollback;
