-- Space images: the creator writes, members read. Run in the disposable database.
begin;
do $$
declare
  owner uuid:=gen_random_uuid(); friend uuid:=gen_random_uuid(); stranger uuid:=gen_random_uuid(); person uuid;
  h jsonb:='{}'; space uuid; personal uuid; first uuid; second uuid; attempt text;
  picture bytea:='\xffd8ffe000112233'::bytea;
  legacy constant uuid:='00000000-0000-4000-8000-000000000001';
begin
  foreach person in array array[owner,friend,stranger] loop
    h:=h||jsonb_build_object(person,md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text));
    insert into app_private.accounts(id,display_name) values(person,'Persona');
    perform app_private.make_personal_space(person);
    update app_private.accounts set login_link_id=(select link_id from app_private.space_members where account_id=person) where id=person;
    insert into app_private.sessions(trip_id,link_id,token_hash,link_version,expires_at)
      select l.trip_id,l.id,h->>person::text,l.version,clock_timestamp()+interval '1 hour'
      from app_private.space_members m join app_private.access_links l on l.id=m.link_id where m.account_id=person;
  end loop;
  space:=(app_api.space_create(h->>owner::text,gen_random_uuid(),'Casa')->>'id')::uuid;
  -- Only contacts, or people of a shared space, can be added.
  insert into app_private.contacts(owner_id,person_id,name) select a.id,b.id,b.display_name from app_private.accounts a cross join app_private.accounts b where a.id<>b.id on conflict do nothing;
  perform app_api.space_member_add(h->>owner::text,space,friend,null);
  select id into personal from app_private.trip where owner_account_id=owner and space_kind='personal';
  -- Even a member of someone else's Personal space cannot read its image.
  perform app_private.add_space_member(personal,friend);

  first:=(app_api.space_image_set(h->>owner::text,space,picture)->>'image')::uuid;
  if first is null or (app_api.space_image_set(h->>owner::text,space,picture)->>'image')::uuid<>first
    then raise exception 'a retry changed the version'; end if;
  second:=(app_api.space_image_set(h->>owner::text,space,picture||'\x44'::bytea)->>'image')::uuid;
  if second=first then raise exception 'a new image kept its version'; end if;
  if app_api.space_image(h->>friend::text,space) is distinct from picture||'\x44'::bytea then raise exception 'member cannot read'; end if;
  if not exists(select 1 from jsonb_array_elements(app_api.space_dashboard(h->>friend::text,'2026-12-01')->'spaces') s
    where s->>'id'=space::text and s->>'image'=second::text and s->>'owner'='false') then raise exception 'dashboard misses the image'; end if;
  perform app_api.space_image_set(h->>owner::text,personal,picture);

  foreach attempt in array array[
    format('select app_api.space_image_set(%L,%L,%L::bytea)',h->>friend::text,space,picture),
    format('select app_api.space_image_set(%L,%L,null)',h->>friend::text,space),
    format('select app_api.space_image_set(%L,%L,%L::bytea)',h->>owner::text,legacy,picture),
    format('select app_api.space_image(%L,%L)',h->>stranger::text,space),
    format('select app_api.space_image(%L,%L)',h->>owner::text,legacy),
    format('select app_api.space_image(%L,%L)',h->>friend::text,personal)
  ] loop
    begin execute attempt; raise exception 'allowed: %',left(attempt,40);
    exception when insufficient_privilege then null; end;
  end loop;
  foreach attempt in array array['<svg/>','GIF89a',repeat('x',70000)] loop
    begin perform app_api.space_image_set(h->>owner::text,space,convert_to(attempt,'UTF8')); raise exception 'accepted a file that is not a small JPEG';
    exception when invalid_parameter_value then null; end;
  end loop;
  if (app_api.space_image_set(h->>owner::text,space,null)->>'image') is not null or app_api.space_image(h->>owner::text,space) is not null
    then raise exception 'image not removed'; end if;
  if has_table_privilege('cusco_bff','app_private.space_images','SELECT') then raise exception 'private table exposed'; end if;
end $$;
rollback;
