-- Creator, organizers and participants, on Adiós Yacolino. Run in the disposable database.
begin;
do $$
declare
  legacy constant uuid:='00000000-0000-4000-8000-000000000001'; verifier text:='scrypt1$'||repeat('a',22)||'$'||repeat('b',86);
  admin_link uuid; admin_account uuid; admin_hash text:=md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text);
  creator uuid:=gen_random_uuid(); friend uuid:=gen_random_uuid(); guest uuid:=gen_random_uuid(); own_guest uuid:=gen_random_uuid(); other uuid:=gen_random_uuid();
  friend_hash text:=md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text); attempt text; space uuid; friend_actor app_private.access_links; creator_actor app_private.access_links;
  creator_hash text:=md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text); item jsonb; before bigint;
begin
  insert into app_private.access_links(trip_id,role,token_hash) values(legacy,'admin',md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text)) returning id into admin_link;
  insert into app_private.accounts(display_name,login_link_id) values('Admin de prueba',admin_link) returning id into admin_account;
  insert into app_private.space_members values(admin_account,legacy,admin_link);
  insert into app_private.sessions(trip_id,link_id,token_hash,link_version,expires_at) values(legacy,admin_link,admin_hash,1,clock_timestamp()+interval '1 hour');
  perform app_api.account_create(admin_hash,creator,'Creadora de prueba',verifier);
  perform app_api.account_create(admin_hash,friend,'Zoé de prueba',verifier);
  perform app_api.account_create(admin_hash,other,'Hugo de prueba',verifier);
  insert into app_private.sessions(trip_id,link_id,token_hash,link_version,expires_at)
    select trip_id,id,friend_hash,version,clock_timestamp()+interval '1 hour' from app_private.access_links where id=friend;
  insert into app_private.sessions(trip_id,link_id,token_hash,link_version,expires_at)
    select trip_id,id,creator_hash,version,clock_timestamp()+interval '1 hour' from app_private.access_links where id=creator;
  perform app_private.add_space_member(legacy,creator);
  -- Only contacts, or people of a shared space, can be added.
  insert into app_private.contacts(owner_id,person_id,name) select a.id,b.id,b.display_name from app_private.accounts a cross join app_private.accounts b where a.id<>b.id on conflict do nothing;
  begin perform app_api.space_member_add(creator_hash,legacy,friend,null); raise exception 'a member managed the trip';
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

  -- A participant reads the members, without the other accounts, and changes nothing.
  item:=app_api.space_people(friend_hash,legacy);
  if exists(select 1 from jsonb_array_elements(item) p where not (p->>'member')::boolean)
    or not exists(select 1 from jsonb_array_elements(item) p where p->>'id'=creator::text and p->>'role'='creator')
    or not exists(select 1 from jsonb_array_elements(item) p where p->>'id'=friend::text and p->>'role'='participant')
    then raise exception 'wrong list for a participant: %',item; end if;
  foreach attempt in array array[
    format('select app_api.space_member_add(%L,%L,%L,null)',friend_hash,legacy,other),
    format('select app_api.space_image_set(%L,%L,null)',friend_hash,legacy),
    format('select app_api.space_organizer(%L,%L,%L,true)',friend_hash,legacy,friend),
    format('select app_api.space_organizer(%L,%L,%L,true)',creator_hash,legacy,guest),
    format('select app_api.space_organizer(%L,%L,%L,true)',creator_hash,legacy,creator),
    format('select app_api.space_organizer(%L,%L,%L,true)',creator_hash,legacy,other),
    format('select app_api.space_organizer(%L,%L,%L,true)',creator_hash,legacy,admin_account),
    format('select app_api.space_organizer(%L,(select id from app_private.trip where owner_account_id=%L and space_kind=''personal''),%L,true)',creator_hash,creator,friend)
  ] loop
    begin execute attempt; raise exception 'allowed: %',substr(attempt,1,34);
    exception when insufficient_privilege then null; end;
  end loop;

  perform app_api.space_organizer(creator_hash,legacy,friend,true);
  perform app_api.space_organizer(creator_hash,legacy,friend,true);
  if not exists(select 1 from jsonb_array_elements(app_api.space_dashboard(friend_hash,'2026-12-01')->'spaces') s where s->>'id'=legacy::text and s->>'role'='organizer')
    then raise exception 'the organizer does not see the role'; end if;
  perform app_api.space_image_set(friend_hash,legacy,null);
  perform app_api.space_member_add(friend_hash,legacy,other,null);
  perform app_api.space_member_add(friend_hash,legacy,own_guest,'Inés de prueba');
  begin perform app_api.space_organizer(friend_hash,legacy,other,true); raise exception 'an organizer named another';
  exception when insufficient_privilege then null; end;

  -- Each organizer acts for their own guests; the creator for all of them.
  select l.* into friend_actor from app_private.space_members m join app_private.access_links l on l.id=m.link_id where m.trip_id=legacy and m.account_id=friend;
  select l.* into creator_actor from app_private.space_members m join app_private.access_links l on l.id=m.link_id where m.trip_id=legacy and m.account_id=creator;
  if (select jsonb_object_agg(p.display_name,jsonb_build_array(app_private.manages_participant(friend_actor,p.id),app_private.manages_participant(creator_actor,p.id)))
      from app_private.participants p where p.trip_id=legacy and p.display_name like '% de prueba')<>
    '{"Creadora de prueba":[false,false],"Zoé de prueba":[false,false],"Hugo de prueba":[false,false],"Íñigo de prueba":[false,true],"Inés de prueba":[true,true]}'::jsonb
    then raise exception 'wrong delegation'; end if;
  if not app_private.manages_everywhere(friend,own_guest) or app_private.manages_everywhere(friend,guest) or not app_private.manages_everywhere(creator,own_guest)
    then raise exception 'wrong delegation across spaces'; end if;
  -- The same guest in a space of the organizer's own is out of the creator's reach.
  space:=(app_api.space_create(friend_hash,gen_random_uuid(),'Aparte')->>'id')::uuid;
  perform app_api.space_member_add(friend_hash,space,own_guest,null);
  perform app_api.space_member_add(friend_hash,space,creator,null);
  if app_private.manages_everywhere(creator,own_guest) or not app_private.manages_everywhere(friend,own_guest)
    then raise exception 'delegation leaked to another space'; end if;

  perform app_api.space_organizer(creator_hash,legacy,friend,false);
  if app_private.manages_participant(friend_actor,(select id from app_private.participants where trip_id=legacy and display_name='Inés de prueba'))
    then raise exception 'delegation outlived the role'; end if;
  begin perform app_api.space_member_add(friend_hash,legacy,gen_random_uuid(),'Otra'); raise exception 'the role outlived its removal';
  exception when insufficient_privilege then null; end;
  -- Losing the membership loses everything.
  perform app_api.space_organizer(creator_hash,legacy,friend,true);
  update app_private.access_links set revoked_at=clock_timestamp() where id=friend_actor.id;
  begin perform app_api.space_people(friend_hash,legacy); raise exception 'a revoked member read the list';
  exception when insufficient_privilege then null; end;
end $$;
rollback;
