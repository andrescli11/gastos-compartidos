-- Netted spaces leave the balances by person. Run in the disposable database.
begin;
do $$
declare v text:='scrypt1$'||repeat('a',22)||'$'||repeat('b',86); ana uuid:=gen_random_uuid(); beto uuid:=gen_random_uuid(); caro uuid:=gen_random_uuid(); g uuid:=gen_random_uuid();
  a text:=md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text); b text:=md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text); space uuid; other uuid; r jsonb; person uuid; spot uuid; expense uuid; key uuid:=gen_random_uuid();
begin
  foreach person in array array[ana,beto,caro] loop
    insert into app_private.accounts(id,display_name) values(person,'Persona de prueba '||left(person::text,4));
    perform app_private.make_personal_space(person,person);
    update app_private.accounts set login_link_id=person where id=person;
    insert into app_private.pin_credentials(link_id,verifier) values(person,v);
    perform app_private.open_session(person,case person when ana then a when beto then b else md5(caro::text)||md5(caro::text) end);
  end loop;
  insert into app_private.contacts(owner_id,person_id,name) values(ana,beto,'Beto'),(ana,caro,'Caro');
  space:=(app_api.space_create_with(a,key,'Viaje',array[beto,caro],'group')->>'id')::uuid;
  if (app_api.space_create_with(a,key,'Viaje',array[beto,caro],'group')->>'id')::uuid<>space then raise exception 'created twice'; end if;
  -- Nothing to net between two people.
  begin perform app_api.space_create_with(a,gen_random_uuid(),'De dos',array[beto],'group'); raise exception 'netted between two'; exception when invalid_parameter_value then null; end;
  if exists(select 1 from app_private.trip where name='De dos') then raise exception 'half created'; end if;
  other:=(app_api.space_create_with(a,gen_random_uuid(),'Casa',array[beto],'pair')->>'id')::uuid;
  foreach spot in array array[space,other] loop
    insert into app_private.expenses(trip_id,payer_id,description,spent_on,currency,amount_minor,created_by,updated_by)
      select spot,l.participant_id,'Cena','2026-12-02','PEN',1000,l.id,l.id from app_private.space_members m join app_private.access_links l on l.id=m.link_id where m.trip_id=spot and m.account_id=ana returning id into expense;
    insert into app_private.expense_splits(trip_id,expense_id,participant_id,amount_minor)
      select spot,expense,l.participant_id,500 from app_private.space_members m join app_private.access_links l on l.id=m.link_id where m.trip_id=spot and m.account_id<>caro;
  end loop;
  r:=app_api.space_dashboard(a,'2026-12-01');
  if r#>>'{balances,0,PEN}'<>'500' or jsonb_array_length(r->'balances')<>1 or r#>>'{balances,0,spaceName}'<>'Casa' then raise exception 'the netted space is still by person: %',r->'balances'; end if;
  if not r->'spaces' @> jsonb_build_array(jsonb_build_object('id',space,'balanceType','group'),jsonb_build_object('id',other,'balanceType','pair')) then raise exception 'type not shown: %',r->'spaces'; end if;
  r:=app_api.cross_space_review(a,beto,'PEN');
  if r->>'netMinor'<>'500' or r->'spaces' @> jsonb_build_array(jsonb_build_object('id',space)) then raise exception 'the netted space can be settled by person: %',r; end if;
  begin perform app_api.space_balance_type(b,space,'pair'); raise exception 'a participant chose the type'; exception when insufficient_privilege then null; end;
  begin perform app_api.space_balance_type(a,space,'otro'); raise exception 'invalid type'; exception when invalid_parameter_value then null; end;
  begin perform app_api.space_balance_type(a,(select trip_id from app_private.access_links where id=ana),'group'); raise exception 'Personal has no balances'; exception when insufficient_privilege then null; end;
  begin perform app_api.space_balance_type(a,other,'group'); raise exception 'netted between two'; exception when invalid_parameter_value then null; end;
  perform app_api.space_members_add(a,other,array[caro]);
  perform app_api.space_balance_type(a,other,'group'); perform app_api.space_balance_type(a,other,'pair');
  perform app_api.space_balance_type(a,space,'pair');
  if app_api.space_dashboard(a,'2026-12-01')#>>'{balances,0,PEN}'<>'1000' then raise exception 'changing the type lost a debt'; end if;
end $$;
rollback;
