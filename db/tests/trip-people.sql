-- Adiós Yacolino with a creator. Run in the disposable database.
begin;
do $$
declare
  legacy constant uuid:='00000000-0000-4000-8000-000000000001'; verifier text:='scrypt1$'||repeat('a',22)||'$'||repeat('b',86);
  admin_link uuid; admin_account uuid; admin_hash text:=md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text);
  creator uuid:=gen_random_uuid(); friend uuid:=gen_random_uuid(); guest uuid:=gen_random_uuid();
  creator_hash text:=md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text); item jsonb; before bigint;
begin
  insert into app_private.access_links(trip_id,role,token_hash) values(legacy,'admin',md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text)) returning id into admin_link;
  insert into app_private.accounts(display_name,login_link_id) values('Admin de prueba',admin_link) returning id into admin_account;
  insert into app_private.space_members values(admin_account,legacy,admin_link);
  insert into app_private.sessions(trip_id,link_id,token_hash,link_version,expires_at) values(legacy,admin_link,admin_hash,1,clock_timestamp()+interval '1 hour');
  perform app_api.account_create(admin_hash,creator,'Creadora de prueba',verifier);
  perform app_api.account_create(admin_hash,friend,'Zoé de prueba',verifier);
  insert into app_private.sessions(trip_id,link_id,token_hash,link_version,expires_at)
    select trip_id,id,creator_hash,version,clock_timestamp()+interval '1 hour' from app_private.access_links where id=creator;
  perform app_private.add_space_member(legacy,creator);
  begin perform app_api.space_people(creator_hash,legacy); raise exception 'a member managed the trip';
  exception when insufficient_privilege then null; end;

  update app_private.trip set owner_account_id=creator where id=legacy;
  select count(*) into before from app_private.expense_splits where trip_id=legacy;
  perform app_api.space_member_add(creator_hash,legacy,friend,null);
  perform app_api.space_member_add(creator_hash,legacy,friend,null);
  perform app_api.space_member_add(creator_hash,legacy,guest,'Íñigo de prueba');
  if (select count(*) from app_private.expense_splits where trip_id=legacy)<>before then raise exception 'past expenses changed'; end if;
  item:=app_api.space_people(creator_hash,legacy);
  if (select count(*) from jsonb_array_elements(item) p where (p->>'member')::boolean and p->>'name' in ('Creadora de prueba','Zoé de prueba','Íñigo de prueba'))<>3
    then raise exception 'people missing: %',item; end if;
  if item @> jsonb_build_array(jsonb_build_object('id',admin_account)) then raise exception 'the administrator is not a participant'; end if;

  item:=app_api.list_pin_users(admin_hash);
  if (select count(*) from jsonb_array_elements(item) p where p->>'displayName'='Zoé de prueba')<>1
    or (select count(*) from jsonb_array_elements(item) p where p->>'displayName'='Creadora de prueba')<>1
    then raise exception 'repeated in the PIN list: %',item; end if;
  -- Whoever has no access can still receive a PIN there.
  if (select count(*) from jsonb_array_elements(item) p where p->>'displayName'='Íñigo de prueba' and not (p->>'hasPin')::boolean)<>1
    then raise exception 'guest missing in the PIN list'; end if;
end $$;
rollback;
